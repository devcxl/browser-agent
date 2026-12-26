/**
 * 后台 Agent 运行宿主（#447）。
 *
 * - 每个会话最多一个有效执行者；重复/并发 start 复用同一 run，不启动第二次请求。
 * - 界面连接只订阅运行并发起用户操作；连接断开不等于停止，运行继续执行。
 * - 运行记录只持久化低敏字段到 storage.session，供 Service Worker 重启后识别
 *   “执行者丢失”（中断 / 结果未知）；无法接回时不伪造仍在运行。
 * - 控制器（可发送/停止/审批的操作端）跟随最早的有效连接；控制器断开后由
 *   仍连接的视图接管，过期端提交被拒绝（跨视图主动交接留给 #448）。
 */

import type { ConfirmDecision, ConfirmRequest, TokenUsage, UIMessage } from '@/shared/types/ui';
import type { DataGrantRequest, DataGrantScope } from '@/shared/types/agent';
import type { HandoverOutcome, HandoverRequest } from '@/shared/types/handover';
import type { AgentPlan } from '@/shared/types/plan';
import { isApprovedPlan } from '@/shared/plan-policy';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type { ToolSideEffect } from '@/shared/types/tool';
import type { IJsonRpcClient } from '@/shared/types';
import type {
  TabClassificationApplyResult,
  TabClassificationCommandResult,
  TabClassificationPreview,
} from '@/shared/types/tab-classification';
import {
  applyTabClassificationPlan,
  deriveTabClassificationStatus,
} from './tab-classification-apply';
import {
  AGENT_RUN_PROTOCOL,
  AGENT_RUN_RECORD_VERSION,
  classifyLostRunOutcome,
  isActiveRunState,
  isAgentRunClientCommand,
  normalizeAgentRunRecord,
  type AgentRunClientCommand,
  type AgentRunControlResponse,
  type AgentRunHostMessage,
  type AgentRunRecord,
  type AgentRunSnapshot,
  type AgentRunStartPayload,
  type AgentRunStartResponse,
  type AgentRunStateSnapshot,
} from '@/shared/agent-run';
import type { StoredMessage } from '@/shared/types/conversation';
import {
  createPageTaskPauseInfo,
  type ContinuationDecision,
  type ContinuationResumeTarget,
  type PageTaskPauseInfo,
  type RunContinuityCheckpoint,
} from '@/shared/run-continuity';
import type { AgentRunContinuationInput } from '@/shared/types/agent';
import {
  AgentRunEngine,
  type AgentCallbacks,
  type AgentEngineState,
} from '@/agent/agent-run-engine';

export interface AgentRunRecordArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

/** 运行草稿片段存储（生产为 ConversationManager，测试可注入内存实现）。 */
export interface AgentRunMessageStore {
  saveRunMessage(conversationId: string, message: StoredMessage): Promise<void>;
  markRunMessages(
    conversationId: string,
    runId: string,
    runStatus: 'interrupted' | 'resultUnknown',
  ): Promise<void>;
  deleteRunMessages(conversationId: string, runId: string): Promise<void>;
  /** 读取某条消息上持久化的整理预览（运行已结束时用于应用/取消） */
  loadTabClassification?(
    conversationId: string,
    messageId: string,
  ): Promise<TabClassificationPreview | null>;
  /** 持久化整理预览状态与应用结果 */
  saveTabClassification?(
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<void>;
}

/** 宿主实际使用的最小引擎接口（便于用替身验证单执行者与重连协议）。 */
export interface AgentRunEngineLike {
  run(
    conversationId: string,
    userMessage: string,
    providerConfig: AgentRunStartPayload['providerConfig'],
    model: string,
    reasoningEffort?: AgentRunStartPayload['reasoningEffort'],
    modelConfig?: AgentRunStartPayload['modelConfig'],
    approvedPlan?: AgentPlan,
    onPlanConsumed?: () => void,
    selectedTabs?: AgentRunStartPayload['selectedTabs'],
    pageTarget?: PageTargetBinding,
    continuation?: AgentRunContinuationInput,
  ): Promise<void>;
  abort(): void;
  resolveConfirm(decision: ConfirmDecision): void;
  resolveDataGrant(scope: DataGrantScope): void;
  resolveHandover(outcome: HandoverOutcome): void;
  setApprovedPlan(plan: AgentPlan | null): void;
  focusHandoverTab(request: HandoverRequest): Promise<boolean>;
  openSource(source: import('@/shared/types/citation').CitationSource): Promise<boolean>;
  closeWorkspaceTabs(conversationId: string): Promise<unknown>;
  collapseWorkspaceGroup(conversationId: string): Promise<unknown>;
  restoreWorkspace(
    conversationId: string,
    stored?: AgentWorkspaceRecord | null,
  ): Promise<AgentWorkspaceRecord | null>;
}

export interface AgentRunEngineHooks {
  getCallbacks: () => AgentCallbacks;
  onState: (state: AgentEngineState) => void;
  onRunProgress: (progress: {
    pendingSideEffect?: ToolSideEffect;
    continuity?: RunContinuityCheckpoint;
    pause?: PageTaskPauseInfo;
  }) => void;
  getDeps?: () => Promise<import('@/agent/agent-run-engine').AgentDeps>;
}

/** 恢复只读续跑所需的 Provider/目标信息（由后台从当前配置解析，不持久化凭据）。 */
export interface AgentRunContinuationCandidate {
  providerConfig: AgentRunStartPayload['providerConfig'];
  model: string;
  reasoningEffort?: AgentRunStartPayload['reasoningEffort'];
  modelConfig?: AgentRunStartPayload['modelConfig'];
  pageTarget: PageTargetBinding;
}

/**
 * 续跑核验适配器：由后台结合实时标签、当前权限配置与持久化记录完成核验，
 * 宿主只负责流程与单一执行者约束，不自行猜测条件。
 */
export interface AgentRunContinuationHooks {
  verify: (args: {
    record: AgentRunRecord;
    mode: 'auto' | 'manual';
  }) => Promise<ContinuationDecision>;
  resolveProvider: (args: {
    record: AgentRunRecord;
    target: ContinuationResumeTarget;
  }) => Promise<AgentRunContinuationCandidate | null>;
}

export interface AgentRunHostPort {
  onMessage: { addListener: (fn: (message: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  postMessage: (message: unknown) => void;
}

export interface AgentRunHostSender {
  tab?: { id?: number; windowId?: number };
  url?: string;
}

export interface AgentRunHostOptions {
  storage?: AgentRunRecordArea | null;
  messageStore?: AgentRunMessageStore;
  createEngine?: (hooks: AgentRunEngineHooks) => AgentRunEngineLike;
  getDeps?: AgentRunEngineHooks['getDeps'];
  now?: () => number;
  issueId?: () => string;
  /** 为启动运行创建后台本地目标会话（按运行起点可信窗口） */
  createTargetSession?: (windowId?: number) => unknown;
  /** 运行结束时把已批准计划标记为已消费（写入既有消息记录） */
  onPlanConsumed?: (conversationId: string, plan: AgentPlan) => Promise<void>;
  /** 本任务通过 tab_open 新开标签；由前台新标签跟随控制器按来源/前台/展示条件迁移 */
  onOpenedTab?: (info: {
    runId: string;
    conversationId: string;
    tabId: number;
    windowId?: number;
    url?: string;
    title?: string;
    active: boolean;
    sourceTabId?: number;
    sourceEmbedded: boolean;
    /** 事件发生时当前操作端代次；迁移前需复核仍匹配 */
    controlEpoch?: number;
  }) => void;
  /** 跨站只读续跑核验与 Provider 恢复（#449）；未提供时只标记中断/结果未知 */
  continuation?: AgentRunContinuationHooks;
  /** 整理预览批量应用使用的后台 RPC 通道（复用 tabGroups RPC） */
  rpc?: IJsonRpcClient;
  /** 整理预览应用策略：只读模式拒绝、YOLO 跳过确认直接应用 */
  getTabClassificationPolicy?: () => Promise<{ readOnly: boolean; yolo: boolean }>;
}

const KEY_PREFIX = 'ba:agent-run:';

export function getAgentRunRecordStorage(): AgentRunRecordArea | null {
  try {
    const storage = browser.storage as unknown as {
      session?: AgentRunRecordArea;
      local?: AgentRunRecordArea;
    };
    // 优先 browser 会话存储；不支持 storage.session 的运行时回退到 local
    //（键带独立前缀、内容仅为低敏运行标识），避免执行者丢失后完全无法识别。
    return storage.session ?? storage.local ?? null;
  } catch {
    return null;
  }
}

function recordKey(conversationId: string): string {
  return `${KEY_PREFIX}${conversationId}`;
}

interface ClientConnection {
  id: string;
  port: AgentRunHostPort;
  sender: AgentRunHostSender;
  conversationId: string | null;
}

interface ActiveRun {
  runId: string;
  conversationId: string;
  startedAt: number;
  controllerId: string | null;
  /** 操作端代次：控制器每次变更（接管/断线转移/主动切换目标）递增 */
  controlEpoch: number;
  record: AgentRunRecord;
  callbacks: AgentCallbacks;
  messages: Map<string, UIMessage>;
  confirmRequest: ConfirmRequest | null;
  dataGrantRequest: DataGrantRequest | null;
  handoverRequest: HandoverRequest | null;
  /** 待确认请求身份序号：同一次运行内单调递增，R1 迟到回调无法命中 R2 */
  pendingRequestSeq: number;
  /** 本次运行的计划权威状态（按 plan.id），含用户修订与批准结果 */
  plans: Map<string, AgentPlan>;
  /** 已接受 abort 后标记：初始化完成前不再真正调用引擎 */
  abortRequested: boolean;
  /** 运行结束标记已批准计划消费的异步链；收尾前等待并广播权威状态 */
  planConsumeChain?: Promise<void> | null;
  tokenUsage: TokenUsage | null;
  workspace: AgentWorkspaceRecord | null;
  state: AgentRunStateSnapshot;
  pendingSideEffect?: ToolSideEffect;
  pageTargetSession?: unknown;
  draftPending: Map<string, StoredMessage>;
  draftWorker: Promise<void> | null;
  persistChain: Promise<void>;
  finished: boolean;
  pause?: PageTaskPauseInfo;
  /** 重启恢复出的运行正在核验/续跑，避免并发连接重复启动 */
  recovery?: Promise<void>;
  /** 已触发过 YOLO 自动应用的整理预览 ID，避免重复应用 */
  autoApplyPreviews: Set<string>;
}

function planBaseSignature(plan: AgentPlan): string {
  return JSON.stringify([
    plan.goal,
    plan.sites,
    plan.allowedTools,
    plan.steps,
    plan.expectedChanges,
    plan.risks ?? [],
    plan.readOnly === true,
  ]);
}

function toStoredDraft(runId: string, msg: UIMessage): StoredMessage {
  return {
    id: msg.id,
    role: 'assistant',
    content: msg.content ?? '',
    reasoningContent: msg.reasoningContent,
    timestamp: msg.timestamp,
    runId,
    runStatus: 'streaming',
  };
}

type ExclusiveTabClassificationApplyOutcome =
  | { status: 'applied'; preview: TabClassificationPreview }
  | { status: 'settled'; preview: TabClassificationPreview }
  | { status: 'busy' }
  | { status: 'no-rpc' };

export class AgentRunHost {
  private readonly clients = new Map<string, ClientConnection>();
  /** 按会话串行化恢复/手动继续（读取-核验-解析-启动-写回整个临界区） */
  private readonly conversationLocks = new Map<string, Promise<void>>();
  private active: ActiveRun | null = null;
  private readonly memoryRecords = new Map<string, AgentRunRecord>();
  /** 正在执行批量应用的整理预览（conversationId:messageId），防止重复应用 */
  private readonly applyingTabClassifications = new Set<string>();
  private readonly engine: AgentRunEngineLike;
  private readonly storage: AgentRunRecordArea | null;
  private readonly now: () => number;
  private readonly issueId: () => string;
  private disposed = false;

  constructor(private readonly options: AgentRunHostOptions = {}) {
    this.storage = options.storage === undefined ? getAgentRunRecordStorage() : options.storage;
    this.now = options.now ?? Date.now;
    this.issueId = options.issueId ?? (() => crypto.randomUUID());
    const engineFactory =
      options.createEngine ?? ((hooks: AgentRunEngineHooks) => new AgentRunEngine(hooks));
    this.engine = engineFactory({
      getCallbacks: () => this.active?.callbacks ?? {},
      onState: (state) => this.handleEngineState(state),
      onRunProgress: (progress) => this.handleRunProgress(progress),
      getDeps: options.getDeps,
    });
  }

  getActiveTargetSession(): unknown {
    return this.active?.pageTargetSession;
  }

  getActiveRunId(): string | null {
    return this.active?.runId ?? null;
  }

  /**
   * 前台新标签跟随在最终迁移前复核的依据：事件发生时的控制端代次与来源。
   * 控制器可能已接管/断线转移，因此每次读取当前活动连接而非启动时快照。
   */
  getActiveRunControl(runId: string): {
    controlEpoch: number;
    sourceTabId?: number;
    sourceEmbedded: boolean;
  } | null {
    const active = this.active;
    if (!active || active.finished || active.runId !== runId) return null;
    const controller = active.controllerId ? this.clients.get(active.controllerId) : undefined;
    const sourceTabId = controller?.sender.tab?.id;
    return {
      controlEpoch: active.controlEpoch,
      ...(typeof sourceTabId === 'number' && Number.isFinite(sourceTabId) ? { sourceTabId } : {}),
      sourceEmbedded: isEmbeddedSenderUrl(controller?.sender.url),
    };
  }

  /**
   * 分屏交接时由后台原子把运行控制权交给指定聊天标签连接（#450）。
   * 校验仍在同一会话运行、目标连接已附着且 sender tab 匹配；失败不改变原控制端。
   */
  transferControlToTab(params: { conversationId: string; tabId: number; windowId?: number }): {
    granted: boolean;
    reason?: string;
    runId?: string;
    controlEpoch?: number;
  } {
    const active = this.active;
    if (!active || active.finished) return { granted: true, reason: 'no-active-run' };
    if (active.conversationId !== params.conversationId) {
      return { granted: true, reason: 'conversation-mismatch' };
    }
    const client = [...this.clients.values()].find(
      (item) =>
        item.conversationId === active.conversationId &&
        item.sender.tab?.id === params.tabId &&
        (params.windowId === undefined || item.sender.tab?.windowId === params.windowId) &&
        !isEmbeddedSenderUrl(item.sender.url),
    );
    if (!client) return { granted: false, reason: 'client-missing' };
    if (active.controllerId === client.id) {
      return {
        granted: true,
        runId: active.runId,
        controlEpoch: active.controlEpoch,
      };
    }
    active.controllerId = client.id;
    active.controlEpoch += 1;
    this.broadcastControl(active);
    return {
      granted: true,
      runId: active.runId,
      controlEpoch: active.controlEpoch,
    };
  }

  /** 端口接入：只处理扩展自身页面连接（调用方已完成 sender 校验）。 */
  connectPort(port: AgentRunHostPort, sender: AgentRunHostSender = {}): string {
    const clientId = this.issueId();
    const client: ClientConnection = { id: clientId, port, sender, conversationId: null };
    this.clients.set(clientId, client);
    this.send(port, { protocol: AGENT_RUN_PROTOCOL, type: 'hello', clientId });

    port.onMessage.addListener((raw) => {
      if (!isAgentRunClientCommand(raw)) return;
      void this.handleCommand(client, raw).catch((err) => {
        this.respond(client.port, raw.requestId, false, undefined, errorMessage(err));
      });
    });

    port.onDisconnect.addListener(() => {
      this.clients.delete(clientId);
      this.handleDisconnect(clientId);
    });

    return clientId;
  }

  dispose(): void {
    this.disposed = true;
    this.clients.clear();
    try {
      if (this.active) this.engine.abort();
    } catch {
      // ignore cleanup errors
    }
    this.active = null;
  }

  // ── 记录持久化 ──────────────────────────────────────

  private async readRecord(conversationId: string): Promise<AgentRunRecord | null> {
    const area = this.storage;
    if (area) {
      try {
        const key = recordKey(conversationId);
        const stored = await area.get(key);
        const normalized = normalizeAgentRunRecord(stored[key]);
        if (normalized && normalized.conversationId === conversationId) return normalized;
        return null;
      } catch {
        // 读取失败退化到内存记录
      }
    }
    return this.memoryRecords.get(conversationId) ?? null;
  }

  private async writeRecord(record: AgentRunRecord): Promise<void> {
    this.memoryRecords.set(record.conversationId, record);
    const area = this.storage;
    if (!area) return;
    try {
      await area.set({ [recordKey(record.conversationId)]: record });
    } catch {
      // 持久化失败时仍保留内存副本
    }
  }

  private async removeRecord(conversationId: string): Promise<void> {
    this.memoryRecords.delete(conversationId);
    const area = this.storage;
    if (!area) return;
    try {
      await area.remove(recordKey(conversationId));
    } catch {
      // 清理失败不影响主流程
    }
  }

  private persistActiveRecord(active: ActiveRun): void {
    active.persistChain = active.persistChain
      .then(() => this.writeRecord({ ...active.record }))
      .catch(() => undefined);
  }

  // ── 引擎回调与状态 ──────────────────────────────────

  private handleEngineState(next: AgentEngineState): void {
    const active = this.active;
    if (!active || active.finished) return;
    const pause = next.pause ?? null;
    if (pause) active.pause = pause;
    active.state = {
      status: next.status,
      runState: next.runState,
      error: next.error,
      lastRunOutcome: next.lastRunOutcome,
      runningConversationId: next.runningConversationId,
      runPageTarget: next.runPageTarget,
      pause,
    };
    active.record = {
      ...active.record,
      status: next.runState,
      ...(active.pendingSideEffect ? { pendingSideEffect: active.pendingSideEffect } : {}),
      ...(pause ? { pause } : {}),
      updatedAt: this.now(),
    };
    if (!active.pendingSideEffect) delete active.record.pendingSideEffect;
    if (!pause) delete active.record.pause;
    this.persistActiveRecord(active);
    this.broadcast({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'state',
      conversationId: active.conversationId,
      runId: active.runId,
      state: active.state,
    });
  }

  private handleRunProgress(progress: {
    pendingSideEffect?: ToolSideEffect;
    continuity?: RunContinuityCheckpoint;
    pause?: PageTaskPauseInfo;
  }): void {
    const active = this.active;
    if (!active || active.finished) return;
    if (Object.prototype.hasOwnProperty.call(progress, 'pendingSideEffect')) {
      active.pendingSideEffect = progress.pendingSideEffect;
      if (progress.pendingSideEffect) active.record.pendingSideEffect = progress.pendingSideEffect;
      else delete active.record.pendingSideEffect;
    }
    if (progress.continuity) {
      active.record.continuity = { ...progress.continuity };
    }
    if (progress.pause) {
      active.pause = progress.pause;
      active.state.pause = progress.pause;
      active.record.pause = progress.pause;
    }
    active.record = { ...active.record, updatedAt: this.now() };
    this.persistActiveRecord(active);
  }

  private nextPendingRequestId(active: ActiveRun): string {
    active.pendingRequestSeq += 1;
    return `pending-${active.pendingRequestSeq}`;
  }

  private createCallbacks(active: ActiveRun): AgentCallbacks {
    return {
      onMessage: (msg, conversationId) => {
        if (conversationId !== active.conversationId) return;
        // 计划消息里的状态以宿主权威副本为准，避免旧流式消息把已批准计划覆盖回 proposed。
        const authoritative = msg.plan ? active.plans.get(msg.plan.id) : undefined;
        const effectivePlan = msg.plan ? (authoritative ?? msg.plan) : undefined;
        if (effectivePlan) active.plans.set(effectivePlan.id, effectivePlan);
        const stored = effectivePlan && msg.plan ? { ...msg, plan: effectivePlan } : msg;
        active.messages.set(stored.id, stored);
        if (stored.role === 'assistant') this.queueDraft(active, stored);
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'message',
          conversationId: active.conversationId,
          runId: active.runId,
          message: stored,
        });
        if (stored.tabClassification?.status === 'proposed') {
          this.maybeAutoApplyTabClassification(active, stored);
        }
      },
      onConfirm: (request) => {
        if (active.finished) return;
        if (!request) {
          active.confirmRequest = null;
          this.broadcast({
            protocol: AGENT_RUN_PROTOCOL,
            type: 'confirm',
            conversationId: active.conversationId,
            runId: active.runId,
            request: null,
            pendingRequestId: null,
          });
          return;
        }
        const pendingRequestId = this.nextPendingRequestId(active);
        const next = { ...request, pendingRequestId };
        active.confirmRequest = next;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'confirm',
          conversationId: active.conversationId,
          runId: active.runId,
          request: next,
          pendingRequestId,
        });
      },
      onDataGrant: (request) => {
        if (active.finished) return;
        if (!request) {
          active.dataGrantRequest = null;
          this.broadcast({
            protocol: AGENT_RUN_PROTOCOL,
            type: 'dataGrant',
            conversationId: active.conversationId,
            runId: active.runId,
            request: null,
            pendingRequestId: null,
          });
          return;
        }
        const pendingRequestId = this.nextPendingRequestId(active);
        const next = { ...request, pendingRequestId };
        active.dataGrantRequest = next;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'dataGrant',
          conversationId: active.conversationId,
          runId: active.runId,
          request: next,
          pendingRequestId,
        });
      },
      onHandover: (request) => {
        if (active.finished) return;
        if (!request) {
          active.handoverRequest = null;
          this.broadcast({
            protocol: AGENT_RUN_PROTOCOL,
            type: 'handover',
            conversationId: active.conversationId,
            runId: active.runId,
            request: null,
            pendingRequestId: null,
          });
          return;
        }
        const pendingRequestId = this.nextPendingRequestId(active);
        const next = { ...request, pendingRequestId };
        active.handoverRequest = next;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'handover',
          conversationId: active.conversationId,
          runId: active.runId,
          request: next,
          pendingRequestId,
        });
      },
      onTokenUsage: (usage) => {
        active.tokenUsage = usage;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'tokenUsage',
          conversationId: active.conversationId,
          runId: active.runId,
          usage,
        });
      },
      onWorkspace: (workspace, conversationId) => {
        if (conversationId !== active.conversationId) return;
        active.workspace = workspace;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'workspace',
          conversationId: active.conversationId,
          runId: active.runId,
          workspace,
        });
      },
      onConversationTitle: (conversationId, title) => {
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'title',
          conversationId,
          title,
        });
      },
      onOpenedTab: (info) => {
        if (active.finished) return;
        // 来源取自当前操作端对应的实时连接（接管/断线转移后会变化）；来源不明时
        // 不提供 sourceTabId 且 sourceEmbedded=false，由跟随控制器保守取消。
        const controller = active.controllerId ? this.clients.get(active.controllerId) : undefined;
        const sourceTabId = controller?.sender.tab?.id;
        this.options.onOpenedTab?.({
          runId: active.runId,
          conversationId: active.conversationId,
          ...info,
          ...(typeof sourceTabId === 'number' && Number.isFinite(sourceTabId)
            ? { sourceTabId }
            : {}),
          sourceEmbedded: isEmbeddedSenderUrl(controller?.sender.url),
          controlEpoch: active.controlEpoch,
        });
      },
    };
  }

  // ── 命令处理 ────────────────────────────────────────

  private async handleCommand(client: ClientConnection, cmd: AgentRunClientCommand): Promise<void> {
    if (this.disposed) return;
    switch (cmd.type) {
      case 'attach':
        await this.handleAttach(client, cmd.requestId, cmd.conversationId ?? null);
        return;
      case 'start':
        this.handleStart(client, cmd.requestId, cmd.payload);
        return;
      case 'abort': {
        // 没有任何活动运行：停止是幂等的；但存在活动运行时，错误会话/旧 runId 必须明确拒绝，
        // 不能把旧端迟到的停止误报成功或命中当前新运行。
        if (!this.active) return this.respond(client.port, cmd.requestId, true);
        const active = this.requireActiveForConversation(cmd.conversationId, cmd.runId);
        if (!active) {
          return this.respond(client.port, cmd.requestId, false, undefined, '运行不存在或已变更');
        }
        if (!this.requireController(client, active)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '当前界面不是操作端');
        }
        active.abortRequested = true;
        this.engine.abort();
        this.clearPendingRequests(active);
        this.respond(client.port, cmd.requestId, true);
        return;
      }
      case 'takeControl':
        this.handleTakeControl(client, cmd);
        return;
      case 'resolveConfirm': {
        const active = this.requireActiveForConversation(cmd.conversationId, cmd.runId);
        if (!active)
          return this.respond(client.port, cmd.requestId, false, undefined, '运行不存在');
        if (!this.requireController(client, active)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '当前界面不是操作端');
        }
        const decision = cmd.decision;
        const allowed: ConfirmDecision[] = [
          'approve',
          'deny',
          'allow-once',
          'allow-always',
          'block',
        ];
        if (!allowed.includes(decision)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '无效的审批决定');
        }
        if (
          !active.confirmRequest ||
          !cmd.pendingRequestId ||
          active.confirmRequest.pendingRequestId !== cmd.pendingRequestId
        ) {
          return this.respond(client.port, cmd.requestId, false, undefined, '请求已处理或已失效');
        }
        active.confirmRequest = null;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'confirm',
          conversationId: active.conversationId,
          runId: active.runId,
          request: null,
          pendingRequestId: null,
        });
        this.engine.resolveConfirm(decision);
        this.respond(client.port, cmd.requestId, true);
        return;
      }
      case 'resolveDataGrant': {
        const active = this.requireActiveForConversation(cmd.conversationId, cmd.runId);
        if (!active)
          return this.respond(client.port, cmd.requestId, false, undefined, '运行不存在');
        if (!this.requireController(client, active)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '当前界面不是操作端');
        }
        const allowed: DataGrantScope[] = ['once', 'session', 'deny'];
        if (!allowed.includes(cmd.scope)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '无效的数据授权决定');
        }
        if (
          !active.dataGrantRequest ||
          !cmd.pendingRequestId ||
          active.dataGrantRequest.pendingRequestId !== cmd.pendingRequestId
        ) {
          return this.respond(client.port, cmd.requestId, false, undefined, '请求已处理或已失效');
        }
        active.dataGrantRequest = null;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'dataGrant',
          conversationId: active.conversationId,
          runId: active.runId,
          request: null,
          pendingRequestId: null,
        });
        this.engine.resolveDataGrant(cmd.scope);
        this.respond(client.port, cmd.requestId, true);
        return;
      }
      case 'resolveHandover': {
        const active = this.requireActiveForConversation(cmd.conversationId, cmd.runId);
        if (!active)
          return this.respond(client.port, cmd.requestId, false, undefined, '运行不存在');
        if (!this.requireController(client, active)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '当前界面不是操作端');
        }
        const allowed: HandoverOutcome[] = ['completed', 'cancelled'];
        if (!allowed.includes(cmd.outcome)) {
          return this.respond(client.port, cmd.requestId, false, undefined, '无效的接管决定');
        }
        if (
          !active.handoverRequest ||
          !cmd.pendingRequestId ||
          active.handoverRequest.pendingRequestId !== cmd.pendingRequestId
        ) {
          return this.respond(client.port, cmd.requestId, false, undefined, '请求已处理或已失效');
        }
        active.handoverRequest = null;
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'handover',
          conversationId: active.conversationId,
          runId: active.runId,
          request: null,
          pendingRequestId: null,
        });
        this.engine.resolveHandover(cmd.outcome);
        this.respond(client.port, cmd.requestId, true);
        return;
      }
      case 'setApprovedPlan': {
        const current = this.active;
        if (current) {
          // 只要存在活动运行，计划同步必须命中该会话的当前运行且来自操作端；
          // 会话/运行不匹配或已结束时一律拒绝，绝不写入其它会话的运行引擎。
          const active = this.requireActiveForConversation(cmd.conversationId, cmd.runId);
          if (!active) {
            return this.respond(client.port, cmd.requestId, false, undefined, '运行不存在或已变更');
          }
          if (!this.requireController(client, active)) {
            return this.respond(client.port, cmd.requestId, false, undefined, '当前界面不是操作端');
          }
          const plan = cmd.plan ?? null;
          if (plan) {
            const existing = active.plans.get(plan.id);
            if (existing && (existing.status === 'approved' || existing.status === 'rejected')) {
              return this.respond(client.port, cmd.requestId, false, undefined, '计划已结算');
            }
            if (
              existing &&
              plan.status === 'approved' &&
              planBaseSignature(existing) !== planBaseSignature(plan)
            ) {
              // 旧副本（例如修订前的 proposed）迟到的批准：拒绝，避免绕过最新修订。
              return this.respond(client.port, cmd.requestId, false, undefined, '计划已变更');
            }
            active.plans.set(plan.id, plan);
            for (const [messageId, message] of [...active.messages.entries()]) {
              if (message.plan?.id !== plan.id) continue;
              const updated = { ...message, plan };
              active.messages.set(messageId, updated);
              this.broadcast({
                protocol: AGENT_RUN_PROTOCOL,
                type: 'message',
                conversationId: active.conversationId,
                runId: active.runId,
                message: updated,
              });
            }
          }
          this.engine.setApprovedPlan(isApprovedPlan(plan) ? plan : null);
          this.respond(client.port, cmd.requestId, true);
          return;
        }
        // 没有活动运行时保持旧的同步语义；不会命中任何其它会话运行。
        this.engine.setApprovedPlan(cmd.plan ?? null);
        this.respond(client.port, cmd.requestId, true);
        return;
      }
      case 'focusHandoverTab': {
        const result = await this.engine.focusHandoverTab(cmd.request);
        this.respond(client.port, cmd.requestId, true, result);
        return;
      }
      case 'openSource': {
        const result = await this.engine.openSource(cmd.source);
        this.respond(client.port, cmd.requestId, true, result);
        return;
      }
      case 'closeWorkspaceTabs': {
        const result = await this.engine.closeWorkspaceTabs(cmd.conversationId);
        this.respond(client.port, cmd.requestId, true, result);
        return;
      }
      case 'collapseWorkspaceGroup': {
        const result = await this.engine.collapseWorkspaceGroup(cmd.conversationId);
        this.respond(client.port, cmd.requestId, true, result);
        return;
      }
      case 'restoreWorkspace': {
        const result = await this.engine.restoreWorkspace(cmd.conversationId, cmd.stored);
        this.respond(client.port, cmd.requestId, true, result);
        return;
      }
      case 'resumeTask': {
        await this.handleResumeTask(client, cmd.requestId, cmd.conversationId, cmd.runId);
        return;
      }
      case 'applyTabClassification':
        await this.handleTabClassificationCommand(client, cmd, 'apply');
        return;
      case 'dismissTabClassification':
        await this.handleTabClassificationCommand(client, cmd, 'dismiss');
        return;
    }
  }

  // ── 整理预览批量应用（#548） ──────────────────────────

  private async getTabClassificationPolicy(): Promise<{ readOnly: boolean; yolo: boolean }> {
    try {
      const policy = await this.options.getTabClassificationPolicy?.();
      return policy ?? { readOnly: false, yolo: false };
    } catch (err) {
      // 策略读取失败时 fail-closed：只读模式是整理预览应用唯一的强制点，不能因异常被绕过
      console.warn('[AgentRunHost] 读取整理预览应用策略失败，按只读模式处理', err);
      return { readOnly: true, yolo: false };
    }
  }

  private async resolveTabClassificationPreview(
    active: ActiveRun | null,
    conversationId: string,
    messageId: string,
  ): Promise<TabClassificationPreview | null> {
    if (active && active.conversationId === conversationId) {
      const message = active.messages.get(messageId);
      if (message?.tabClassification) return message.tabClassification;
    }
    try {
      return (
        (await this.options.messageStore?.loadTabClassification?.(conversationId, messageId)) ??
        null
      );
    } catch (err) {
      console.warn('[AgentRunHost] 读取整理预览失败', err);
      return null;
    }
  }

  private async persistTabClassification(
    active: ActiveRun | null,
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<void> {
    try {
      await this.options.messageStore?.saveTabClassification?.(conversationId, messageId, preview);
    } catch (err) {
      console.warn('[AgentRunHost] 保存整理预览状态失败', err);
    }
    if (!active || active.conversationId !== conversationId) return;
    const existing = active.messages.get(messageId);
    if (!existing) return;
    const updated: UIMessage = { ...existing, tabClassification: preview };
    active.messages.set(messageId, updated);
    this.broadcast({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'message',
      conversationId: active.conversationId,
      runId: active.runId,
      message: updated,
    });
  }

  private async executeTabClassificationApply(
    active: ActiveRun | null,
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<TabClassificationPreview | null> {
    const rpc = this.options.rpc;
    if (!rpc) return null;
    let result: TabClassificationApplyResult;
    try {
      result = await applyTabClassificationPlan(rpc, preview.plan);
    } catch (err) {
      const message = errorMessage(err);
      const groups = preview.plan.groups.map((group) => ({
        category: group.category,
        color: group.color,
        status: 'failed' as const,
        reused: false,
        appliedTabIds: [],
        skippedTabs: [],
        error: message,
      }));
      result = {
        windowId: preview.plan.windowId,
        groups,
        appliedGroupCount: 0,
        skippedGroupCount: 0,
        failedGroupCount: groups.length,
      };
    }
    const status = deriveTabClassificationStatus(result);
    const next: TabClassificationPreview = {
      ...preview,
      status,
      result,
      updatedAt: this.now(),
    };
    delete next.reason;
    await this.persistTabClassification(active, conversationId, messageId, next);
    return next;
  }

  private async runExclusiveTabClassificationApply(
    active: ActiveRun | null,
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<ExclusiveTabClassificationApplyOutcome> {
    const key = `${conversationId}:${messageId}`;
    if (this.applyingTabClassifications.has(key)) return { status: 'busy' };
    this.applyingTabClassifications.add(key);
    try {
      // 拿到锁后重新读取状态：等待期间可能已被并发的应用/取消结算，避免用过期快照重复应用
      const latest = await this.resolveTabClassificationPreview(active, conversationId, messageId);
      if (latest && latest.status !== 'proposed') {
        return { status: 'settled', preview: latest };
      }
      const applied = await this.executeTabClassificationApply(
        active,
        conversationId,
        messageId,
        latest ?? preview,
      );
      return applied ? { status: 'applied', preview: applied } : { status: 'no-rpc' };
    } finally {
      this.applyingTabClassifications.delete(key);
    }
  }

  private maybeAutoApplyTabClassification(active: ActiveRun, message: UIMessage): void {
    const preview = message.tabClassification;
    if (!preview || preview.status !== 'proposed') return;
    if (active.autoApplyPreviews.has(preview.id)) return;
    active.autoApplyPreviews.add(preview.id);
    void (async () => {
      const policy = await this.getTabClassificationPolicy();
      // 只读模式优先于 YOLO：不自动应用，卡片保持待确认并禁用应用
      if (policy.readOnly || !policy.yolo) return;
      const current = active.messages.get(message.id)?.tabClassification;
      if (!current || current.status !== 'proposed') return;
      await this.runExclusiveTabClassificationApply(
        active,
        active.conversationId,
        message.id,
        current,
      );
    })().catch((err) => {
      console.warn('[AgentRunHost] YOLO 自动应用整理预览失败', err);
    });
  }

  private async handleTabClassificationCommand(
    client: ClientConnection,
    cmd: Extract<
      AgentRunClientCommand,
      { type: 'applyTabClassification' | 'dismissTabClassification' }
    >,
    action: 'apply' | 'dismiss',
  ): Promise<void> {
    const { conversationId, messageId } = cmd;
    const liveActive =
      this.active && !this.active.finished && this.active.conversationId === conversationId
        ? this.active
        : null;
    if (liveActive) {
      if (cmd.runId !== undefined && cmd.runId !== liveActive.runId) {
        return this.respond(client.port, cmd.requestId, false, undefined, '运行不存在或已变更');
      }
      if (!this.requireController(client, liveActive)) {
        return this.respond(client.port, cmd.requestId, false, undefined, '当前界面不是操作端');
      }
    }
    const preview = await this.resolveTabClassificationPreview(
      liveActive,
      conversationId,
      messageId,
    );
    if (!preview) {
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        reason: 'not-found',
      } satisfies TabClassificationCommandResult);
    }
    if (preview.status !== 'proposed') {
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        reason: 'already-settled',
        preview,
      } satisfies TabClassificationCommandResult);
    }
    if (action === 'dismiss') {
      const next: TabClassificationPreview = {
        ...preview,
        status: 'dismissed',
        updatedAt: this.now(),
      };
      await this.persistTabClassification(liveActive, conversationId, messageId, next);
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        dismissed: true,
        preview: next,
      } satisfies TabClassificationCommandResult);
    }
    const policy = await this.getTabClassificationPolicy();
    if (policy.readOnly) {
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        reason: 'read-only',
        preview,
      } satisfies TabClassificationCommandResult);
    }
    const outcome = await this.runExclusiveTabClassificationApply(
      liveActive,
      conversationId,
      messageId,
      preview,
    );
    if (outcome.status === 'busy') {
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        reason: 'already-settled',
        preview,
      } satisfies TabClassificationCommandResult);
    }
    if (outcome.status === 'settled') {
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        reason: 'already-settled',
        preview: outcome.preview,
      } satisfies TabClassificationCommandResult);
    }
    if (outcome.status === 'no-rpc') {
      return this.respond(client.port, cmd.requestId, true, {
        applied: false,
        reason: 'no-rpc',
        preview,
      } satisfies TabClassificationCommandResult);
    }
    this.respond(client.port, cmd.requestId, true, {
      applied: true,
      preview: outcome.preview,
    } satisfies TabClassificationCommandResult);
  }

  private handleStart(
    client: ClientConnection,
    requestId: string,
    payload: AgentRunStartPayload,
  ): void {
    if (!isValidStartPayload(payload)) {
      this.respond(client.port, requestId, true, {
        started: false,
        reason: 'invalid',
      } satisfies AgentRunStartResponse);
      return;
    }
    const existing = this.active;
    if (existing) {
      if (existing.conversationId === payload.conversationId) {
        client.conversationId = payload.conversationId;
        if (!existing.controllerId) {
          existing.controllerId = client.id;
          existing.controlEpoch += 1;
          this.broadcastControl(existing);
        }
        if (existing.controllerId !== client.id) {
          this.respond(client.port, requestId, true, {
            started: false,
            reason: 'another-run',
          } satisfies AgentRunStartResponse);
          return;
        }
        this.respond(client.port, requestId, true, {
          started: true,
          runId: existing.runId,
          existing: true,
        } satisfies AgentRunStartResponse);
        return;
      }
      this.respond(client.port, requestId, true, {
        started: false,
        reason: 'another-run',
      } satisfies AgentRunStartResponse);
      return;
    }

    client.conversationId = payload.conversationId;
    const startedAt = this.now();
    const runId = this.issueId();
    const state: AgentRunStateSnapshot = {
      status: 'running',
      runState: 'running',
      error: null,
      lastRunOutcome: null,
      runningConversationId: payload.conversationId,
      runPageTarget: payload.pageTarget ?? null,
    };
    const record: AgentRunRecord = {
      version: AGENT_RUN_RECORD_VERSION,
      runId,
      conversationId: payload.conversationId,
      status: 'running',
      startedAt,
      updatedAt: startedAt,
    };
    const active: ActiveRun = {
      runId,
      conversationId: payload.conversationId,
      startedAt,
      controllerId: client.id,
      controlEpoch: 1,
      record,
      callbacks: {},
      messages: new Map(),
      confirmRequest: null,
      dataGrantRequest: null,
      handoverRequest: null,
      pendingRequestSeq: 0,
      plans: new Map(),
      abortRequested: false,
      tokenUsage: null,
      workspace: null,
      state,
      draftPending: new Map(),
      draftWorker: null,
      persistChain: Promise.resolve(),
      finished: false,
      autoApplyPreviews: new Set(),
    };
    active.callbacks = this.createCallbacks(active);
    this.active = active;
    this.broadcastControl(active);
    const trustedWindowId =
      client.sender.tab?.windowId ??
      payload.pageTarget?.windowId ??
      payload.selectedTabs?.find((tab) => typeof tab.windowId === 'number')?.windowId ??
      payload.trustedWindowId;
    if (this.options.createTargetSession) {
      active.pageTargetSession = this.options.createTargetSession(
        typeof trustedWindowId === 'number' && Number.isFinite(trustedWindowId)
          ? trustedWindowId
          : undefined,
      );
    }

    this.respond(client.port, requestId, true, {
      started: true,
      runId,
      existing: false,
    } satisfies AgentRunStartResponse);

    void this.launchRun(active, payload);
  }

  private async launchRun(active: ActiveRun, payload: AgentRunStartPayload): Promise<void> {
    try {
      // 旧记录若是未结算运行，先按执行者丢失标记，避免旧草稿一直显示为流式
      const previous = await this.readRecord(payload.conversationId);
      if (previous && previous.runId !== active.runId && isActiveRunState(previous.status)) {
        const outcome = classifyLostRunOutcome(previous);
        await this.markLost(previous, outcome);
      }
      active.record = { ...active.record, updatedAt: this.now() };
      await this.writeRecord(active.record);
      if (this.active !== active) return;
      if (active.abortRequested) {
        // 启动阶段已接受停止：不再真正启动引擎，直接按中止收尾。
        active.state = {
          status: 'idle',
          runState: 'aborted',
          error: null,
          lastRunOutcome: 'abort',
          runningConversationId: null,
          runPageTarget: null,
        };
        return;
      }
      await this.engine.run(
        payload.conversationId,
        payload.userMessage,
        payload.providerConfig,
        payload.model,
        payload.reasoningEffort,
        payload.modelConfig,
        payload.approvedPlan,
        payload.approvedPlan
          ? () => {
              active.planConsumeChain = this.consumePlan(active, payload.approvedPlan!);
            }
          : undefined,
        payload.selectedTabs,
        payload.pageTarget,
      );
    } catch (err) {
      console.warn('[AgentRunHost] 启动运行失败', err);
    } finally {
      await this.finishRun(active);
    }
  }

  private async consumePlan(active: ActiveRun, plan: AgentPlan): Promise<void> {
    const consumed: AgentPlan = { ...plan, consumedAt: this.now() };
    active.plans.set(plan.id, consumed);
    for (const [messageId, message] of [...active.messages.entries()]) {
      if (message.plan?.id !== plan.id) continue;
      const next = { ...message, plan: consumed };
      active.messages.set(messageId, next);
      if (!active.finished) {
        this.broadcast({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'message',
          conversationId: active.conversationId,
          runId: active.runId,
          message: next,
        });
      }
    }
    try {
      await this.options.onPlanConsumed?.(active.conversationId, consumed);
    } catch (err) {
      console.warn('[AgentRunHost] 标记计划已消费失败', err);
    }
  }

  private async finishRun(active: ActiveRun): Promise<void> {
    if (active.finished) return;
    active.finished = true;
    const pause = active.pause ?? active.state.pause ?? undefined;
    // 运行结束后所有待确认请求都失效：收起各视图卡片，后续结算一律拒绝
    this.clearPendingRequests(active);
    try {
      await active.persistChain;
      if (active.planConsumeChain) await active.planConsumeChain.catch(() => undefined);
      if (active.draftWorker) await active.draftWorker.catch(() => undefined);
      await this.flushDrafts(active);
      if (pause) {
        // 页面任务暂停：保留运行记录与暂停原因/最后进度，把已知流式片段标记中断，
        // 不删除草稿行、不自动重试；等待用户主动「继续」并重新核验。
        const pausedRecord: AgentRunRecord = {
          ...active.record,
          status: 'interrupted',
          pause,
          updatedAt: this.now(),
        };
        active.record = pausedRecord;
        await this.writeRecord(pausedRecord);
        try {
          await this.options.messageStore?.markRunMessages(
            active.conversationId,
            active.runId,
            'interrupted',
          );
        } catch (err) {
          console.warn('[AgentRunHost] 标记暂停片段失败', err);
        }
      } else {
        await this.options.messageStore?.deleteRunMessages(active.conversationId, active.runId);
        await this.removeRecord(active.conversationId);
      }
    } catch (err) {
      console.warn('[AgentRunHost] 清理运行记录失败', err);
    }
    if (this.active === active) this.active = null;
    const finalState: AgentRunStateSnapshot = pause
      ? { ...active.state, status: 'idle', runState: 'interrupted', pause }
      : active.state;
    this.broadcast({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'state',
      conversationId: active.conversationId,
      runId: active.runId,
      state: finalState,
    });
    this.broadcast({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'finished',
      conversationId: active.conversationId,
      runId: active.runId,
      runState: finalState.runState,
      lastRunOutcome: finalState.lastRunOutcome,
    });
  }

  private async handleAttach(
    client: ClientConnection,
    requestId: string,
    conversationId: string | null,
  ): Promise<void> {
    client.conversationId = conversationId;
    let recovered: 'interrupted' | 'resultUnknown' | undefined;
    let snapshot: AgentRunSnapshot | null = null;
    let activeRunSnapshot: AgentRunSnapshot | null = null;

    if (this.active) {
      const active = this.active;
      // 控制器切到其他会话（或清空视图目标）时主动释放控制权，
      // 避免原运行被一个已不可见的视图占住；优先交给仍附着同会话的视图。
      if (active.controllerId === client.id && conversationId !== active.conversationId) {
        active.controllerId = null;
        active.controlEpoch += 1;
        const next = [...this.clients.values()].find(
          (other) => other.id !== client.id && other.conversationId === active.conversationId,
        );
        if (next) active.controllerId = next.id;
        if (active.controllerId) this.broadcastControl(active);
      } else if (!active.controllerId && conversationId === active.conversationId) {
        active.controllerId = client.id;
        active.controlEpoch += 1;
        this.broadcastControl(active);
      }
      if (active.conversationId === conversationId) {
        snapshot = this.buildSnapshot(active, client.id);
      } else {
        activeRunSnapshot = this.buildSnapshot(active, client.id, { includeMessages: false });
      }
    }

    if (conversationId && !snapshot) {
      await this.withConversationLock(conversationId, async () => {
        // 进入临界区后重新检查：另一视图可能已启动同会话续跑或活动运行。
        if (this.active?.conversationId === conversationId) {
          snapshot = this.buildSnapshot(this.active, client.id);
          return;
        }
        const record = await this.readRecord(conversationId);
        if (!record) return;
        if (isActiveRunState(record.status)) {
          recovered = classifyLostRunOutcome(record);
          const handoverPending = record.status === 'waitingHandover';
          if (recovered === 'resultUnknown') {
            const pause = this.options.continuation
              ? createPageTaskPauseInfo('result-unknown', record.continuity, false)
              : undefined;
            if (!this.isClientActive(client, conversationId)) return;
            await this.markLost(record, recovered, pause);
            snapshot = this.lostSnapshot(
              record.conversationId,
              record.runId,
              recovered,
              true,
              pause,
            );
          } else {
            const outcome = await this.recoverInterruptedRecord(record, client, handoverPending);
            if (outcome.aborted) {
              if (this.active?.conversationId === conversationId) {
                snapshot = this.buildSnapshot(this.active, client.id);
              }
              return;
            }
            if (outcome.active) {
              snapshot = this.buildSnapshot(outcome.active, client.id);
            } else if (this.active?.conversationId === conversationId) {
              // 并发恢复时另一视图已启动同一会话的续跑：直接接上活动运行，
              // 不能用旧记录 markLost 覆盖新运行的持久化记录。
              snapshot = this.buildSnapshot(this.active, client.id);
            } else {
              if (!this.isClientActive(client, conversationId)) return;
              // 提交暂停状态前重新读取，旧记录变化后绝不覆盖新运行记录。
              const latest = await this.readRecord(conversationId);
              if (!latest || latest.runId !== record.runId || !isActiveRunState(latest.status)) {
                if (this.active?.conversationId === conversationId) {
                  snapshot = this.buildSnapshot(this.active, client.id);
                }
                return;
              }
              await this.markLost(record, 'interrupted', outcome.pause);
              snapshot = this.lostSnapshot(
                record.conversationId,
                record.runId,
                'interrupted',
                true,
                outcome.pause,
              );
            }
          }
        } else {
          const runState = record.status;
          snapshot = {
            ...this.emptySnapshot(record.conversationId, record.runId),
            runState,
            control: true,
            ...(record.pause ? { pause: record.pause } : {}),
          };
        }
      });
    }

    this.send(client.port, {
      protocol: AGENT_RUN_PROTOCOL,
      type: 'snapshot',
      requestId,
      conversationId,
      run: snapshot,
      activeRun: activeRunSnapshot,
      ...(recovered ? { recovered } : {}),
    });
  }

  private withConversationLock<T>(conversationId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.conversationLocks.get(conversationId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.conversationLocks.set(conversationId, tail);
    return next.finally(() => {
      if (this.conversationLocks.get(conversationId) === tail) {
        this.conversationLocks.delete(conversationId);
      }
    });
  }

  /** 请求方连接仍存活且仍附着该会话；核验期间断开/切走不得成为新控制端。 */
  private isClientActive(client: ClientConnection, conversationId?: string): boolean {
    if (this.disposed) return false;
    if (this.clients.get(client.id) !== client) return false;
    if (conversationId !== undefined && client.conversationId !== conversationId) return false;
    return true;
  }

  /**
   * 执行者丢失后的核验/恢复：
   * - 仅在条件全部核实且下一项为只读步骤时自动续跑（同任务、不重发消息、不复用旧快照）；
   * - 否则返回暂停原因与最后进度，等待用户主动继续并重新核验。
   */
  private async recoverInterruptedRecord(
    record: AgentRunRecord,
    client: ClientConnection,
    handoverPending: boolean,
  ): Promise<{ active?: ActiveRun; pause?: PageTaskPauseInfo; aborted?: boolean }> {
    if (!this.options.continuation) return {};
    if (this.active) {
      return {
        pause: createPageTaskPauseInfo('executor-conflict', record.continuity, false),
      };
    }
    if (!this.isClientActive(client, record.conversationId)) return { aborted: true };
    let decision: ContinuationDecision;
    try {
      decision = await this.options.continuation.verify({ record, mode: 'auto' });
    } catch (err) {
      console.warn('[AgentRunHost] 续跑核验失败，保持暂停', err);
      return {
        pause: createPageTaskPauseInfo('target-unverified', record.continuity, false),
      };
    }
    if (!this.isClientActive(client, record.conversationId)) return { aborted: true };
    if (decision.action !== 'resume') return { pause: decision.pause };
    if (handoverPending) {
      return { pause: createPageTaskPauseInfo('handover-pending', record.continuity, false) };
    }
    if (this.active) {
      return { pause: createPageTaskPauseInfo('executor-conflict', record.continuity, false) };
    }

    let candidate: AgentRunContinuationCandidate | null = null;
    try {
      candidate = await this.options.continuation.resolveProvider({
        record,
        target: decision.target,
      });
    } catch (err) {
      console.warn('[AgentRunHost] 解析续跑配置失败', err);
    }
    if (!this.isClientActive(client, record.conversationId)) return { aborted: true };
    if (!candidate) {
      return {
        pause: createPageTaskPauseInfo('provider-unavailable', record.continuity, false),
      };
    }
    if (this.active) {
      return { pause: createPageTaskPauseInfo('executor-conflict', record.continuity, false) };
    }
    // 提交前重新读取并核对旧记录身份仍匹配（同会话锁内防止并发恢复/继续重复消费）。
    const latest = await this.readRecord(record.conversationId);
    if (!latest || latest.runId !== record.runId || !isActiveRunState(latest.status)) {
      return { aborted: true };
    }
    if (!this.isClientActive(client, record.conversationId)) return { aborted: true };
    // 先把旧执行的已知流式片段标记中断，再以新 runId 启动同一任务的只读续跑。
    await this.markLost(record, 'interrupted');
    if (!this.isClientActive(client, record.conversationId)) return { aborted: true };
    if (this.active) {
      return { pause: createPageTaskPauseInfo('executor-conflict', record.continuity, false) };
    }
    const active = this.createContinuationActive(record, client, candidate);
    return { active };
  }

  /** 创建只读续跑的活动运行（新 runId 表示新的唯一执行者，任务身份仍是同一会话）。 */
  private createContinuationActive(
    record: AgentRunRecord,
    client: ClientConnection,
    candidate: AgentRunContinuationCandidate,
  ): ActiveRun {
    const startedAt = this.now();
    const runId = this.issueId();
    const pageTarget = candidate.pageTarget;
    const state: AgentRunStateSnapshot = {
      status: 'running',
      runState: 'running',
      error: null,
      lastRunOutcome: null,
      runningConversationId: record.conversationId,
      runPageTarget: pageTarget,
      pause: null,
    };
    const nextRecord: AgentRunRecord = {
      version: AGENT_RUN_RECORD_VERSION,
      runId,
      conversationId: record.conversationId,
      status: 'running',
      startedAt,
      updatedAt: startedAt,
      ...(record.continuity ? { continuity: record.continuity } : {}),
    };
    const active: ActiveRun = {
      runId,
      conversationId: record.conversationId,
      startedAt,
      controllerId: client.id,
      controlEpoch: 1,
      record: nextRecord,
      callbacks: {},
      messages: new Map(),
      confirmRequest: null,
      dataGrantRequest: null,
      handoverRequest: null,
      pendingRequestSeq: 0,
      plans: new Map(),
      abortRequested: false,
      tokenUsage: null,
      workspace: null,
      state,
      draftPending: new Map(),
      draftWorker: null,
      persistChain: Promise.resolve(),
      finished: false,
      autoApplyPreviews: new Set(),
    };
    if (this.options.createTargetSession) {
      active.pageTargetSession = this.options.createTargetSession(pageTarget.windowId);
    }
    active.callbacks = this.createCallbacks(active);
    this.active = active;
    this.broadcastControl(active);
    void this.launchContinuationRun(
      active,
      record.continuity ?? { completedToolCalls: 0 },
      candidate,
    );
    return active;
  }

  private async launchContinuationRun(
    active: ActiveRun,
    previous: RunContinuityCheckpoint,
    candidate: AgentRunContinuationCandidate,
  ): Promise<void> {
    try {
      await this.writeRecord(active.record);
      if (this.active !== active) return;
      if (active.abortRequested) {
        // 续跑启动阶段已接受停止：不再启动引擎，直接按中止收尾。
        active.state = {
          status: 'idle',
          runState: 'aborted',
          error: null,
          lastRunOutcome: 'abort',
          runningConversationId: null,
          runPageTarget: null,
        };
        return;
      }
      await this.engine.run(
        active.conversationId,
        '',
        candidate.providerConfig,
        candidate.model,
        candidate.reasoningEffort,
        candidate.modelConfig,
        undefined,
        undefined,
        undefined,
        candidate.pageTarget,
        { previous: { ...previous } },
      );
    } catch (err) {
      console.warn('[AgentRunHost] 只读续跑失败', err);
    } finally {
      await this.finishRun(active);
    }
  }

  private async handleResumeTask(
    client: ClientConnection,
    requestId: string,
    conversationId: string,
    runId: string,
  ): Promise<void> {
    if (!this.isClientActive(client, conversationId)) {
      this.respond(client.port, requestId, false, undefined, '当前界面未附着该会话');
      return;
    }
    await this.withConversationLock(conversationId, async () => {
      if (this.active) {
        this.respond(client.port, requestId, false, undefined, '已有活动运行');
        return;
      }
      if (!this.isClientActive(client, conversationId)) return;
      const record = await this.readRecord(conversationId);
      if (!record || record.runId !== runId) {
        this.respond(client.port, requestId, false, undefined, '运行不存在');
        return;
      }
      if (!this.isClientActive(client, conversationId)) return;

      const respondPause = async (pause: PageTaskPauseInfo): Promise<void> => {
        // 提交前重新读取并核对：失败方绝不能覆盖同一会话已启动的新运行记录。
        if (this.active?.conversationId === conversationId) {
          if (this.isClientActive(client, conversationId)) {
            this.respond(client.port, requestId, false, undefined, '运行已变更');
          }
          return;
        }
        const latest = await this.readRecord(conversationId);
        if (!latest || latest.runId !== runId || latest.status !== record.status) {
          if (this.isClientActive(client, conversationId)) {
            this.respond(client.port, requestId, false, undefined, '运行已变更');
          }
          return;
        }
        await this.writeRecord({ ...latest, pause, updatedAt: this.now() });
        if (!this.isClientActive(client, conversationId)) return;
        this.respond(client.port, requestId, true, { resumed: false, pause });
      };

      if (record.pause && record.pause.canResume === false) {
        // 不可恢复原因（result-unknown / handover-pending 等）持久化并直接拒绝，避免死循环重试。
        await respondPause(record.pause);
        return;
      }
      if (record.status === 'resultUnknown') {
        await respondPause(
          record.pause ?? createPageTaskPauseInfo('result-unknown', record.continuity, false),
        );
        return;
      }
      if (!this.options.continuation) {
        await respondPause(
          record.pause ?? createPageTaskPauseInfo('progress-unknown', record.continuity, false),
        );
        return;
      }
      let decision: ContinuationDecision;
      try {
        decision = await this.options.continuation.verify({ record, mode: 'manual' });
      } catch (err) {
        console.warn('[AgentRunHost] 手动继续核验失败', err);
        if (!this.isClientActive(client, conversationId)) return;
        await respondPause(createPageTaskPauseInfo('target-unverified', record.continuity, false));
        return;
      }
      if (!this.isClientActive(client, conversationId)) return;
      if (decision.action !== 'resume') {
        await respondPause(decision.pause);
        return;
      }
      let candidate: AgentRunContinuationCandidate | null = null;
      try {
        candidate = await this.options.continuation.resolveProvider({
          record,
          target: decision.target,
        });
      } catch (err) {
        console.warn('[AgentRunHost] 解析续跑配置失败', err);
      }
      if (!this.isClientActive(client, conversationId)) return;
      if (!candidate) {
        await respondPause(
          createPageTaskPauseInfo('provider-unavailable', record.continuity, false),
        );
        return;
      }
      if (this.active) {
        await respondPause(createPageTaskPauseInfo('executor-conflict', record.continuity, false));
        return;
      }
      const latest = await this.readRecord(conversationId);
      if (
        !latest ||
        latest.runId !== record.runId ||
        latest.status !== record.status ||
        (latest.pause?.pausedAt ?? null) !== (record.pause?.pausedAt ?? null)
      ) {
        if (this.isClientActive(client, conversationId)) {
          this.respond(client.port, requestId, false, undefined, '运行已变更');
        }
        return;
      }
      if (!this.isClientActive(client, conversationId)) return;
      const recordWithoutPause: AgentRunRecord = { ...record };
      delete recordWithoutPause.pause;
      const active = this.createContinuationActive(recordWithoutPause, client, candidate);
      this.respond(client.port, requestId, true, { resumed: true, runId: active.runId });
    });
  }

  private async markLost(
    record: AgentRunRecord,
    outcome: 'interrupted' | 'resultUnknown',
    pause?: PageTaskPauseInfo,
  ): Promise<void> {
    const next: AgentRunRecord = {
      ...record,
      status: outcome,
      ...(pause ? { pause } : {}),
      updatedAt: this.now(),
    };
    await this.writeRecord(next);
    try {
      await this.options.messageStore?.markRunMessages(
        record.conversationId,
        record.runId,
        outcome,
      );
    } catch (err) {
      console.warn('[AgentRunHost] 标记中断草稿失败', err);
    }
  }

  private emptySnapshot(conversationId: string, runId: string | null): AgentRunSnapshot {
    return {
      runId,
      conversationId,
      status: 'idle',
      runState: 'idle',
      error: null,
      lastRunOutcome: null,
      runningConversationId: null,
      runPageTarget: null,
      messages: [],
      confirmRequest: null,
      dataGrantRequest: null,
      handoverRequest: null,
      tokenUsage: null,
      workspace: null,
      control: true,
    };
  }

  private lostSnapshot(
    conversationId: string,
    runId: string,
    outcome: 'interrupted' | 'resultUnknown',
    control: boolean,
    pause?: PageTaskPauseInfo,
  ): AgentRunSnapshot {
    return {
      ...this.emptySnapshot(conversationId, runId),
      runState: outcome,
      control,
      ...(pause ? { pause } : {}),
    };
  }

  private buildSnapshot(
    active: ActiveRun,
    clientId: string,
    options: { includeMessages?: boolean } = {},
  ): AgentRunSnapshot {
    return {
      runId: active.runId,
      conversationId: active.conversationId,
      ...active.state,
      messages: options.includeMessages === false ? [] : [...active.messages.values()],
      confirmRequest: active.confirmRequest,
      dataGrantRequest: active.dataGrantRequest,
      handoverRequest: active.handoverRequest,
      tokenUsage: active.tokenUsage,
      workspace: active.workspace,
      control: active.controllerId === clientId,
      controlEpoch: active.controlEpoch,
      ...(active.pause || active.state.pause
        ? { pause: active.pause ?? active.state.pause ?? null }
        : {}),
    };
  }

  private requireActiveForConversation(conversationId: string, runId?: string): ActiveRun | null {
    const active = this.active;
    if (!active || active.finished) return null;
    if (active.conversationId !== conversationId) return null;
    if (runId !== undefined && active.runId !== runId) return null;
    return active;
  }

  private requireController(client: ClientConnection, active: ActiveRun): boolean {
    return active.controllerId === client.id;
  }

  private clearPendingRequests(active: ActiveRun): void {
    if (active.confirmRequest) {
      active.confirmRequest = null;
      this.broadcast({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'confirm',
        conversationId: active.conversationId,
        runId: active.runId,
        request: null,
        pendingRequestId: null,
      });
    }
    if (active.dataGrantRequest) {
      active.dataGrantRequest = null;
      this.broadcast({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'dataGrant',
        conversationId: active.conversationId,
        runId: active.runId,
        request: null,
        pendingRequestId: null,
      });
    }
    if (active.handoverRequest) {
      active.handoverRequest = null;
      this.broadcast({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'handover',
        conversationId: active.conversationId,
        runId: active.runId,
        request: null,
        pendingRequestId: null,
      });
    }
  }

  /**
   * 显式用户接管：原子切换控制器身份，失败时完全不改变原控制器与原状态。
   * 只更新控制权，不重发/清空待确认请求，也不触碰引擎里的超时或授权。
   */
  private handleTakeControl(
    client: ClientConnection,
    cmd: Extract<AgentRunClientCommand, { type: 'takeControl' }>,
  ): void {
    const fail = (reason: Extract<AgentRunControlResponse, { granted: false }>['reason']) => {
      this.respond(client.port, cmd.requestId, true, {
        granted: false,
        reason,
      } satisfies AgentRunControlResponse);
    };
    if (
      !cmd.runId ||
      typeof cmd.expectedEpoch !== 'number' ||
      !Number.isInteger(cmd.expectedEpoch) ||
      cmd.expectedEpoch < 0
    ) {
      return this.respond(client.port, cmd.requestId, false, undefined, '无效的接管请求');
    }
    const active = this.active;
    if (!active || active.finished) return fail('no-active-run');
    if (active.conversationId !== cmd.conversationId) return fail('conversation-mismatch');
    if (active.runId !== cmd.runId) return fail('run-mismatch');
    if (client.conversationId !== active.conversationId) return fail('not-attached');

    // 重复点击/仍是操作端：幂等返回当前代次，不重复广播或重置任何状态。
    if (active.controllerId === client.id) {
      return this.respond(client.port, cmd.requestId, true, {
        granted: true,
        runId: active.runId,
        control: true,
        controlEpoch: active.controlEpoch,
      } satisfies AgentRunControlResponse);
    }
    if (cmd.expectedEpoch !== active.controlEpoch) {
      // 发起方基于旧代次（旧端迟到的重复接管）：拒绝，不让过期端抢回控制权。
      return fail('control-changed');
    }

    active.controllerId = client.id;
    active.controlEpoch += 1;
    this.broadcastControl(active);
    this.respond(client.port, cmd.requestId, true, {
      granted: true,
      runId: active.runId,
      control: true,
      controlEpoch: active.controlEpoch,
    } satisfies AgentRunControlResponse);
  }

  private handleDisconnect(clientId: string): void {
    const active = this.active;
    if (!active || active.controllerId !== clientId) return;
    active.controllerId = null;
    active.controlEpoch += 1;
    const next = [...this.clients.values()].find(
      (client) => client.conversationId === active.conversationId,
    );
    if (next) {
      active.controllerId = next.id;
      this.broadcastControl(active);
    }
  }

  private broadcastControl(active: ActiveRun): void {
    for (const client of this.clients.values()) {
      this.send(client.port, {
        protocol: AGENT_RUN_PROTOCOL,
        type: 'control',
        conversationId: active.conversationId,
        runId: active.runId,
        control: client.id === active.controllerId,
        controlEpoch: active.controlEpoch,
      });
    }
  }

  private respond(
    port: AgentRunHostPort,
    requestId: string,
    ok: boolean,
    result?: unknown,
    error?: string,
  ): void {
    this.send(port, {
      protocol: AGENT_RUN_PROTOCOL,
      type: 'response',
      requestId,
      ok,
      ...(result !== undefined ? { result } : {}),
      ...(error ? { error } : {}),
    });
  }

  private send(port: AgentRunHostPort, message: AgentRunHostMessage): void {
    try {
      port.postMessage(message);
    } catch {
      // 连接已断开：发送失败由 onDisconnect 清理
    }
  }

  private broadcast(message: AgentRunHostMessage): void {
    for (const client of [...this.clients.values()]) {
      this.send(client.port, message);
    }
  }

  // ── 草稿持久化（仅已知片段，不写运行摘要） ─────────

  private queueDraft(active: ActiveRun, msg: UIMessage): void {
    if (!this.options.messageStore) return;
    if (msg.status !== 'streaming') return;
    if (!msg.content && !msg.reasoningContent) return;
    active.draftPending.set(msg.id, toStoredDraft(active.runId, msg));
    if (active.draftWorker) return;
    active.draftWorker = this.flushDrafts(active).finally(() => {
      active.draftWorker = null;
    });
  }

  private async flushDrafts(active: ActiveRun): Promise<void> {
    while (active.draftPending.size > 0) {
      const entries = [...active.draftPending.entries()];
      active.draftPending.clear();
      for (const [, stored] of entries) {
        try {
          await this.options.messageStore?.saveRunMessage(active.conversationId, stored);
        } catch (err) {
          console.warn('[AgentRunHost] 保存运行草稿失败', err);
        }
      }
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '未知错误');
}

/** 发送方是否为内嵌浮窗（sidepanel.html?embedded=1）；主界面控制不参与浮窗自动迁移。 */
function isEmbeddedSenderUrl(url: string | undefined): boolean {
  return typeof url === 'string' && /(?:[?&])embedded=1(?:&|$)/.test(url);
}

function isValidStartPayload(value: unknown): value is AgentRunStartPayload {
  const payload = value as Record<string, unknown>;
  return (
    typeof payload.conversationId === 'string' &&
    payload.conversationId.length > 0 &&
    typeof payload.userMessage === 'string' &&
    typeof payload.model === 'string' &&
    typeof payload.providerConfig === 'object' &&
    payload.providerConfig !== null
  );
}

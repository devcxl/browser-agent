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
  onRunProgress: (progress: { pendingSideEffect?: ToolSideEffect }) => void;
  getDeps?: () => Promise<import('@/agent/agent-run-engine').AgentDeps>;
}

export interface AgentRunHostPort {
  onMessage: { addListener: (fn: (message: unknown) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  postMessage: (message: unknown) => void;
}

export interface AgentRunHostSender {
  tab?: { windowId?: number };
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
  tokenUsage: TokenUsage | null;
  workspace: AgentWorkspaceRecord | null;
  state: AgentRunStateSnapshot;
  pendingSideEffect?: ToolSideEffect;
  pageTargetSession?: unknown;
  draftPending: Map<string, StoredMessage>;
  draftWorker: Promise<void> | null;
  persistChain: Promise<void>;
  finished: boolean;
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

export class AgentRunHost {
  private readonly clients = new Map<string, ClientConnection>();
  private active: ActiveRun | null = null;
  private readonly memoryRecords = new Map<string, AgentRunRecord>();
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
    active.state = {
      status: next.status,
      runState: next.runState,
      error: next.error,
      lastRunOutcome: next.lastRunOutcome,
      runningConversationId: next.runningConversationId,
      runPageTarget: next.runPageTarget,
    };
    active.record = {
      ...active.record,
      status: next.runState,
      ...(active.pendingSideEffect ? { pendingSideEffect: active.pendingSideEffect } : {}),
      updatedAt: this.now(),
    };
    if (!active.pendingSideEffect) delete active.record.pendingSideEffect;
    this.persistActiveRecord(active);
    this.broadcast({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'state',
      conversationId: active.conversationId,
      runId: active.runId,
      state: active.state,
    });
  }

  private handleRunProgress(progress: { pendingSideEffect?: ToolSideEffect }): void {
    const active = this.active;
    if (!active || active.finished) return;
    active.pendingSideEffect = progress.pendingSideEffect;
    if (progress.pendingSideEffect) active.record.pendingSideEffect = progress.pendingSideEffect;
    else delete active.record.pendingSideEffect;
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
    }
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
              void this.consumePlan(payload.conversationId, payload.approvedPlan!);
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

  private async consumePlan(conversationId: string, plan: AgentPlan): Promise<void> {
    try {
      await this.options.onPlanConsumed?.(conversationId, plan);
    } catch (err) {
      console.warn('[AgentRunHost] 标记计划已消费失败', err);
    }
  }

  private async finishRun(active: ActiveRun): Promise<void> {
    if (active.finished) return;
    active.finished = true;
    // 运行结束后所有待确认请求都失效：收起各视图卡片，后续结算一律拒绝
    this.clearPendingRequests(active);
    try {
      await active.persistChain;
      if (active.draftWorker) await active.draftWorker.catch(() => undefined);
      await this.flushDrafts(active);
      await this.options.messageStore?.deleteRunMessages(active.conversationId, active.runId);
      await this.removeRecord(active.conversationId);
    } catch (err) {
      console.warn('[AgentRunHost] 清理运行记录失败', err);
    }
    if (this.active === active) this.active = null;
    const finalState = active.state;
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
      const record = await this.readRecord(conversationId);
      if (record) {
        if (isActiveRunState(record.status)) {
          recovered = classifyLostRunOutcome(record);
          await this.markLost(record, recovered);
          snapshot = this.lostSnapshot(record.conversationId, record.runId, recovered, true);
        } else {
          const runState = record.status;
          snapshot = {
            ...this.emptySnapshot(record.conversationId, record.runId),
            runState,
            control: true,
          };
        }
      }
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

  private async markLost(
    record: AgentRunRecord,
    outcome: 'interrupted' | 'resultUnknown',
  ): Promise<void> {
    const next: AgentRunRecord = {
      ...record,
      status: outcome,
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
  ): AgentRunSnapshot {
    return {
      ...this.emptySnapshot(conversationId, runId),
      runState: outcome,
      control,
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

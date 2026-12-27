/**
 * 后台 Agent 运行宿主与界面客户端之间的协议（#447）。
 *
 * 运行身份、执行权、待确认请求与已知草稿进度由后台承载；界面只是可重载的
 * 临时视图，通过端口附上同一次运行并继续接收同一条流式消息。持久化记录只含
 * 运行 ID、会话 ID、状态与低敏的副作用类别，不保存消息正文、参数、提示词或凭据。
 */

import type { AgentRunState } from './types/agent';
import type {
  AgentStatus,
  ConfirmRequest,
  ConfirmDecision,
  TokenUsage,
  UIMessage,
} from './types/ui';
import type { WidgetStatusReason } from './types';
import type { ProviderConfig, ProviderModelConfig, ReasoningEffort } from './types/llm';
import type { DataGrantRequest, DataGrantScope } from './types/agent';
import type { HandoverOutcome, HandoverRequest } from './types/handover';
import type { AgentPlan } from './types/plan';
import type { AgentRunContinuationInput } from './types/agent';
import type { CitationSource } from './types/citation';
import type { AgentWorkspaceRecord } from './types/workspace';
import type { PageTargetBinding } from './types/page-target';
import type { ToolSideEffect } from './types/tool';
import {
  normalizePageTaskPauseInfo,
  normalizeRunContinuityCheckpoint,
  type PageTaskPauseInfo,
  type RunContinuityCheckpoint,
} from './run-continuity';

export const AGENT_RUN_PORT = 'agent-run';
export const AGENT_RUN_PROTOCOL = 'agent-run';

export const AGENT_RUN_RECORD_VERSION = 1;

export interface AgentRunRecord {
  version: typeof AGENT_RUN_RECORD_VERSION;
  runId: string;
  conversationId: string;
  status: AgentRunState;
  startedAt: number;
  updatedAt: number;
  /** 当前可能已开始但结果未确认的工具副作用等级（仅低敏分级，不含参数） */
  pendingSideEffect?: ToolSideEffect;
  /**
   * 跨站只读续跑检查点（#449）。可选字段，兼容旧记录；
   * 仅含标识/导航归一化地址/工具名与副作用分级，不含参数、正文或凭据。
   */
  continuity?: RunContinuityCheckpoint;
  /** 页面任务暂停原因与最后已知进度；存在时等待用户主动继续并重新核验 */
  pause?: PageTaskPauseInfo;
}

const RUN_STATES: readonly AgentRunState[] = [
  'idle',
  'running',
  'waitingConfirmation',
  'waitingHandover',
  'planReview',
  'aborted',
  'interrupted',
  'resultUnknown',
];

const SIDE_EFFECTS: readonly ToolSideEffect[] = ['none', 'navigation', 'write', 'destructive'];

const ACTIVE_STATES: readonly AgentRunState[] = [
  'running',
  'waitingConfirmation',
  'waitingHandover',
  'planReview',
];

const MAX_ID_LENGTH = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isActiveRunState(state: AgentRunState): boolean {
  return ACTIVE_STATES.includes(state);
}

/** 校验持久化运行记录；损坏/旧格式返回 null（按无记录保守处理）。 */
export function normalizeAgentRunRecord(value: unknown): AgentRunRecord | null {
  if (!isRecord(value)) return null;
  if (value.version !== AGENT_RUN_RECORD_VERSION) return null;
  if (!isId(value.runId) || !isId(value.conversationId)) return null;
  if (!RUN_STATES.includes(value.status as AgentRunState)) return null;
  if (!isFiniteNumber(value.startedAt) || !isFiniteNumber(value.updatedAt)) return null;
  if (
    value.pendingSideEffect !== undefined &&
    !SIDE_EFFECTS.includes(value.pendingSideEffect as ToolSideEffect)
  ) {
    return null;
  }
  // 新字段损坏时按缺失处理（随之保守暂停续跑），不让整条记录失效。
  const continuity = normalizeRunContinuityCheckpoint(value.continuity);
  const pause = normalizePageTaskPauseInfo(value.pause);
  return {
    version: AGENT_RUN_RECORD_VERSION,
    runId: value.runId,
    conversationId: value.conversationId,
    status: value.status as AgentRunState,
    startedAt: value.startedAt,
    updatedAt: value.updatedAt,
    ...(value.pendingSideEffect !== undefined
      ? { pendingSideEffect: value.pendingSideEffect as ToolSideEffect }
      : {}),
    ...(continuity ? { continuity } : {}),
    ...(pause ? { pause } : {}),
  };
}

/** 执行者丢失时的最终分类：写/破坏性动作可能已执行，按结果未知；其余按中断。 */
export function classifyLostRunOutcome(
  record: Pick<AgentRunRecord, 'pendingSideEffect'>,
): 'interrupted' | 'resultUnknown' {
  return record.pendingSideEffect === 'write' || record.pendingSideEffect === 'destructive'
    ? 'resultUnknown'
    : 'interrupted';
}

export interface AgentRunStateSnapshot {
  status: AgentStatus;
  runState: AgentRunState;
  error: string | null;
  lastRunOutcome: WidgetStatusReason | null;
  runningConversationId: string | null;
  runPageTarget: PageTargetBinding | null;
  /** 页面任务暂停信息；无暂停时不出现（向后兼容旧快照） */
  pause?: PageTaskPauseInfo | null;
}

/** 附上存活运行时的完整最新状态；消息只走扩展端口，不进入持久化运行摘要。 */
export interface AgentRunSnapshot extends AgentRunStateSnapshot {
  runId: string | null;
  conversationId: string;
  messages: UIMessage[];
  confirmRequest: ConfirmRequest | null;
  dataGrantRequest: DataGrantRequest | null;
  handoverRequest: HandoverRequest | null;
  tokenUsage: TokenUsage | null;
  workspace: AgentWorkspaceRecord | null;
  control: boolean;
  /** 操作端代次：每次控制器变化递增，用于拒绝旧端迟到/重复的接管命令 */
  controlEpoch?: number;
}

export interface AgentRunStartPayload {
  conversationId: string;
  userMessage: string;
  providerConfig: ProviderConfig;
  model: string;
  reasoningEffort?: ReasoningEffort;
  modelConfig?: ProviderModelConfig;
  approvedPlan?: AgentPlan;
  selectedTabs?: Array<{ id: number; windowId?: number; title?: string; url?: string }>;
  pageTarget?: PageTargetBinding;
  trustedWindowId?: number;
  /** 计划批准后的自动续跑等续跑输入；普通用户消息不传 */
  continuation?: AgentRunContinuationInput;
}

export type AgentRunClientCommandInput = AgentRunClientCommand extends infer C
  ? C extends { requestId: string }
    ? Omit<C, 'requestId'>
    : never
  : never;

export type AgentRunClientCommand =
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'attach';
      requestId: string;
      conversationId: string | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'start';
      requestId: string;
      payload: AgentRunStartPayload;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'abort';
      requestId: string;
      conversationId: string;
      /** 可选运行身份：传入时拒绝旧运行迟到停止命令命中已更换的新运行 */
      runId?: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'takeControl';
      requestId: string;
      conversationId: string;
      /** 请求接管的运行身份；不匹配表示目标已改变，交接失败（必需，不可省略代次校验） */
      runId: string;
      /** 发起方看到的操作端代次；用于拒绝旧端迟到的重复接管（必需） */
      expectedEpoch: number;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resolveConfirm';
      requestId: string;
      conversationId: string;
      runId: string;
      /** 宿主生成的待确认请求身份（不是 RPC requestId） */
      pendingRequestId: string;
      decision: ConfirmDecision;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resolveDataGrant';
      requestId: string;
      conversationId: string;
      runId: string;
      pendingRequestId: string;
      scope: DataGrantScope;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resolveHandover';
      requestId: string;
      conversationId: string;
      runId: string;
      pendingRequestId: string;
      outcome: HandoverOutcome;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'setApprovedPlan';
      requestId: string;
      conversationId: string;
      /** 可选运行身份：传入时拒绝把旧运行的批准同步到已更换的新运行 */
      runId?: string;
      plan: AgentPlan | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'focusHandoverTab';
      requestId: string;
      request: HandoverRequest;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'openSource';
      requestId: string;
      source: CitationSource;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'closeWorkspaceTabs';
      requestId: string;
      conversationId: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'collapseWorkspaceGroup';
      requestId: string;
      conversationId: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'restoreWorkspace';
      requestId: string;
      conversationId: string;
      stored?: AgentWorkspaceRecord | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resumeTask';
      requestId: string;
      conversationId: string;
      /** 暂停记录对应的原运行 ID；不匹配时拒绝，避免续跑错误任务 */
      runId: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'applyTabClassification';
      requestId: string;
      conversationId: string;
      /** 整理预览消息 ID（由工具调用 ID 派生，实时消息与落库行一致） */
      messageId: string;
      /** 可选运行身份：存在活动运行时传入，拒绝旧运行迟到命令命中新运行 */
      runId?: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'dismissTabClassification';
      requestId: string;
      conversationId: string;
      messageId: string;
      runId?: string;
    };

export type AgentRunStartResponse =
  | { started: true; runId: string; existing: boolean }
  | { started: false; runId?: string; reason: 'another-run' | 'invalid' };

/** 手动「继续」的核验结果：通过后启动只读续跑，否则返回最新暂停信息。 */
export type AgentRunResumeResponse =
  { resumed: true; runId: string } | { resumed: false; pause: PageTaskPauseInfo };

export type AgentRunControlFailureReason =
  'no-active-run' | 'conversation-mismatch' | 'run-mismatch' | 'not-attached' | 'control-changed';

/** 显式接管操作端的响应；失败时原控制器保持不变。 */
export type AgentRunControlResponse =
  | { granted: true; runId: string; control: true; controlEpoch: number }
  | { granted: false; reason: AgentRunControlFailureReason };

export type AgentRunHostMessage =
  | { protocol: typeof AGENT_RUN_PROTOCOL; type: 'hello'; clientId: string }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'response';
      requestId: string;
      ok: boolean;
      result?: unknown;
      error?: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'snapshot';
      requestId: string;
      conversationId: string | null;
      run: AgentRunSnapshot | null;
      activeRun: AgentRunSnapshot | null;
      recovered?: 'interrupted' | 'resultUnknown';
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'state';
      conversationId: string;
      runId: string;
      state: AgentRunStateSnapshot;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'control';
      conversationId: string;
      runId: string;
      control: boolean;
      controlEpoch?: number;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'message';
      conversationId: string;
      runId: string;
      message: UIMessage;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'confirm';
      conversationId: string;
      runId: string;
      request: ConfirmRequest | null;
      pendingRequestId?: string | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'dataGrant';
      conversationId: string;
      runId: string;
      request: DataGrantRequest | null;
      pendingRequestId?: string | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'handover';
      conversationId: string;
      runId: string;
      request: HandoverRequest | null;
      pendingRequestId?: string | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'tokenUsage';
      conversationId: string;
      runId: string;
      usage: TokenUsage;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'workspace';
      conversationId: string;
      runId: string;
      workspace: AgentWorkspaceRecord | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'title';
      conversationId: string;
      title: string;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'finished';
      conversationId: string;
      runId: string;
      runState: AgentRunState;
      lastRunOutcome: WidgetStatusReason | null;
    };

export function isAgentRunClientCommand(value: unknown): value is AgentRunClientCommand {
  if (!isRecord(value)) return false;
  if (value.protocol !== AGENT_RUN_PROTOCOL) return false;
  if (!isId(value.requestId)) return false;
  const type = value.type;
  if (typeof type !== 'string') return false;
  switch (type) {
    case 'attach':
      return (
        value.conversationId === null ||
        value.conversationId === undefined ||
        isId(value.conversationId)
      );
    case 'start':
      return isRecord(value.payload);
    case 'abort':
      return isId(value.conversationId) && (value.runId === undefined || isId(value.runId));
    case 'closeWorkspaceTabs':
    case 'collapseWorkspaceGroup':
      return isId(value.conversationId);
    case 'takeControl':
      return (
        isId(value.conversationId) &&
        isId(value.runId) &&
        isFiniteNumber(value.expectedEpoch) &&
        Number.isInteger(value.expectedEpoch) &&
        value.expectedEpoch >= 0
      );
    case 'resolveConfirm':
      return (
        isId(value.conversationId) &&
        isId(value.runId) &&
        isId(value.pendingRequestId) &&
        typeof value.decision === 'string'
      );
    case 'resolveDataGrant':
      return (
        isId(value.conversationId) &&
        isId(value.runId) &&
        isId(value.pendingRequestId) &&
        typeof value.scope === 'string'
      );
    case 'resolveHandover':
      return (
        isId(value.conversationId) &&
        isId(value.runId) &&
        isId(value.pendingRequestId) &&
        typeof value.outcome === 'string'
      );
    case 'setApprovedPlan':
      return (
        isId(value.conversationId) &&
        (value.runId === undefined || isId(value.runId)) &&
        (value.plan === null || isRecord(value.plan))
      );
    case 'focusHandoverTab':
      return isRecord(value.request);
    case 'openSource':
      return isRecord(value.source);
    case 'restoreWorkspace':
      return isId(value.conversationId);
    case 'resumeTask':
      return isId(value.conversationId) && isId(value.runId);
    case 'applyTabClassification':
    case 'dismissTabClassification':
      return (
        isId(value.conversationId) &&
        isId(value.messageId) &&
        (value.runId === undefined || isId(value.runId))
      );
    default:
      return false;
  }
}

export function isAgentRunHostMessage(value: unknown): value is AgentRunHostMessage {
  if (!isRecord(value)) return false;
  return value.protocol === AGENT_RUN_PROTOCOL && typeof value.type === 'string';
}

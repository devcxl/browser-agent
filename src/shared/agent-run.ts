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
import type { CitationSource } from './types/citation';
import type { AgentWorkspaceRecord } from './types/workspace';
import type { PageTargetBinding } from './types/page-target';
import type { ToolSideEffect } from './types/tool';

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
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resolveConfirm';
      requestId: string;
      conversationId: string;
      runId: string;
      decision: ConfirmDecision;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resolveDataGrant';
      requestId: string;
      conversationId: string;
      runId: string;
      scope: DataGrantScope;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'resolveHandover';
      requestId: string;
      conversationId: string;
      runId: string;
      outcome: HandoverOutcome;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'setApprovedPlan';
      requestId: string;
      conversationId: string;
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
    };

export type AgentRunStartResponse =
  | { started: true; runId: string; existing: boolean }
  | { started: false; runId?: string; reason: 'another-run' | 'invalid' };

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
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'dataGrant';
      conversationId: string;
      runId: string;
      request: DataGrantRequest | null;
    }
  | {
      protocol: typeof AGENT_RUN_PROTOCOL;
      type: 'handover';
      conversationId: string;
      runId: string;
      request: HandoverRequest | null;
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
    case 'closeWorkspaceTabs':
    case 'collapseWorkspaceGroup':
      return isId(value.conversationId);
    case 'resolveConfirm':
      return isId(value.conversationId) && isId(value.runId) && typeof value.decision === 'string';
    case 'resolveDataGrant':
      return isId(value.conversationId) && isId(value.runId) && typeof value.scope === 'string';
    case 'resolveHandover':
      return isId(value.conversationId) && isId(value.runId) && typeof value.outcome === 'string';
    case 'setApprovedPlan':
      return isId(value.conversationId) && (value.plan === null || isRecord(value.plan));
    case 'focusHandoverTab':
      return isRecord(value.request);
    case 'openSource':
      return isRecord(value.source);
    case 'restoreWorkspace':
      return isId(value.conversationId);
    default:
      return false;
  }
}

export function isAgentRunHostMessage(value: unknown): value is AgentRunHostMessage {
  if (!isRecord(value)) return false;
  return value.protocol === AGENT_RUN_PROTOCOL && typeof value.type === 'string';
}

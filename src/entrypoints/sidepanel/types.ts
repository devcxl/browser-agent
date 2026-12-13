import type { AgentPlan, CitationSource, RiskLevel, ToolResult } from '@/shared/types';
import type { RunSummary } from '@/shared/types/run-summary';
import type { UIMessage as AiUIMessage } from 'ai';

export type AgentStatus =
  'idle' | 'running' | 'streaming' | 'waitingConfirmation' | 'waitingHandover' | 'planReview';

export interface ToolCallDisplay {
  id: string;
  name: string;
  params: Record<string, unknown>;
  result?: ToolResult;
  status: 'running' | 'success' | 'error' | 'unknown';
  riskLevel: RiskLevel;
  confirmed: boolean;
}

/** AI SDK 工具调用状态映射到 UI 状态 */
export type ToolCallSDKState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-error'
  | 'output-denied';

/** AI SDK 工具调用 UI 数据 */
export interface ToolCallSDK {
  toolCallId: string;
  toolName: string;
  state: ToolCallSDKState;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

/**
 * UI 消息类型。
 * 兼容两种格式：
 * - 旧格式：content + reasoningContent + toolCallDisplay + timestamp
 * - AI SDK 格式：parts（直接从 ai SDK UIMessage 传入）
 */
export interface UIMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  /** 纯文本内容（旧格式），parts 存在时可省略 */
  content?: string;
  /** AI SDK parts 数组，存在时优先使用 */
  parts?: AiUIMessage['parts'];
  reasoningContent?: string;
  toolCallDisplay?: ToolCallDisplay;
  /** 执行计划卡（仅 task_propose_plan 工具消息） */
  plan?: AgentPlan;
  /** 被正文引用到的来源卡（仅最终 assistant 消息） */
  sources?: CitationSource[];
  /** 运行摘要（仅最终 assistant 消息）；缺失时不渲染摘要卡 */
  runSummary?: RunSummary;
  /** 消息时间戳，默认 Date.now() */
  timestamp?: number;
  status?: 'streaming' | 'complete' | 'error';
}

/** 输入框 @ 可选择的标签页（来自当前窗口）。 */
export interface MentionableTab {
  id: number;
  title?: string;
  url?: string;
  active?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  status?: AgentStatus;
}

export interface AgentSettings {
  maxToolRounds: number;
  contextWindowTokens: number;
  /** 自定义系统提示词；空串表示使用默认值 */
  systemPrompt: string;
}

export interface ExpertModeSettings {
  enabled: boolean;
  switches: Record<string, boolean>;
}

export interface ConfirmRequest {
  affectedObjects: Array<{
    type: string;
    title?: string;
    url?: string;
    reason?: string;
  }>;
  warnings: string[];
  toolName: string;
  params: Record<string, unknown>;
  /** 目标站点键；即使站点策略为 allow 也携带，用于确认弹窗展示批准范围 */
  siteKey?: string;
  /** 站点策略 ask 时的站点级决定；存在时弹窗展示站点行与三态按钮 */
  site?: {
    key: string | null;
    host?: string;
    axis: 'read' | 'act';
    sensitive?: boolean;
  };
  /** 多目标工具的全部目标站点；存在时弹窗展示站点列表，决定作用于所有站点 */
  sites?: Array<{
    key: string | null;
    host?: string;
    axis: 'read' | 'act';
    sensitive?: boolean;
  }>;
}

/** 确认弹窗的用户决定；与 Agent 审批回调的返回结构一致。 */
export type ConfirmDecision = 'approve' | 'deny' | 'allow-once' | 'allow-always' | 'block';

export interface TokenUsage {
  prompt: number;
  completion: number;
}

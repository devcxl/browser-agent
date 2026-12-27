import type {
  AgentPlan,
  CitationSource,
  RiskLevel,
  ToolResult,
  ConversationSiteHint,
} from './index';
import type { RunSummary } from '@/shared/types/run-summary';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';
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
  /** 整理预览卡片（仅 tab_classify 工具消息） */
  tabClassification?: TabClassificationPreview;
  /** 仅界面瞬态：消息从历史记录载入，卡片只读展示、不提供可执行按钮 */
  fromHistory?: boolean;
  /** 被正文引用到的来源卡（仅最终 assistant 消息） */
  sources?: CitationSource[];
  /** 运行摘要（仅最终 assistant 消息）；缺失时不渲染摘要卡 */
  runSummary?: RunSummary;
  /** 运行草稿/中断片段状态；旧消息缺省按正常完成展示 */
  runStatus?: 'streaming' | 'interrupted' | 'resultUnknown';
  /** 消息时间戳，默认 Date.now() */
  timestamp?: number;
  status?: 'streaming' | 'complete' | 'error';
}

/** 输入框 @ 可选择的标签页（来自当前窗口）。 */
export interface MentionableTab {
  id: number;
  windowId?: number;
  title?: string;
  url?: string;
  active?: boolean;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  status?: AgentStatus;
  /** 最近关联的站点线索；旧会话可能没有 */
  siteHints?: ConversationSiteHint[];
}

export interface AgentSettings {
  maxToolRounds: number;
  contextWindowTokens: number;
  /** 自定义系统提示词；空串表示使用默认值 */
  systemPrompt: string;
  /** 高风险 YOLO 模式：所有权限/审批/策略默认同意；缺省 false */
  yoloMode?: boolean;
}

export interface ExpertModeSettings {
  enabled: boolean;
  switches: Record<string, boolean>;
}

/** code_run 确认弹窗的代码预览（截断后的展示内容与元数据）。 */
export interface CodePreview {
  code: string;
  sizeBytes: number;
  timeoutMs: number;
  tools: string[];
  truncated: boolean;
}

export interface ConfirmRequest {
  /** 宿主为每个待确认请求生成的独立身份；客户端结算时必须回传，避免旧回调命中新请求 */
  pendingRequestId?: string;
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
  /** code_run 的代码预览与可调用工具清单 */
  codePreview?: CodePreview;
}

/** 确认弹窗的用户决定；与 Agent 审批回调的返回结构一致。 */
export type ConfirmDecision = 'approve' | 'deny' | 'allow-once' | 'allow-always' | 'block';

export interface TokenUsage {
  prompt: number;
  completion: number;
}

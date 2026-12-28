import type { ProviderConfig, ProviderModelConfig, ReasoningEffort } from './llm';
import type { BrowserEnv, LowSensitivityContext } from './browser';
import type { CitationSource } from './citation';
import type { AgentPlan } from './plan';
import type { RiskLevel, SensitivityLevel, ToolResult, ToolSideEffect } from './tool';
import type { SitePolicy } from './site-policy';
import type { Skill } from './skill';
import type { ExpertModeSettings } from './storage';
import type { EgressPreview } from './egress';
import type { OnRequestHandover } from './handover';
import type { RunSummary } from './run-summary';
import type { PageTargetBinding } from './page-target';
import type { PageTaskPauseInfo, RunContinuityCheckpoint } from '../run-continuity';

// ==================== Agent 配置 ====================

export interface AgentConfig {
  maxToolRounds: number;
  /** 模型上下文窗口 token 上限，默认 128000 */
  contextWindowTokens: number;
  /** 预算截断安全边际（保留给 system prompt + 输出），默认 4096 */
  tokenBudgetMargin: number;
  /** 单次运行总耗时上限（ms），默认 10 分钟；达到后停止继续调用工具 */
  maxRunDurationMs?: number;
  reasoningEffort?: ReasoningEffort;
  /** 自定义系统提示词；空/缺省时使用 DEFAULT_SYSTEM_PROMPT */
  systemPrompt?: string;
  /** 只读模式：只暴露 sideEffect=none 的工具；run 起点快照 */
  readOnlyMode?: boolean;
  /** 高风险 YOLO 模式：跳过权限/审批/站点策略/计划/Expert/数据外发拦截；缺省 false */
  yoloMode?: boolean;
  /** 站点策略快照；run 起点加载，撤销后下一次运行生效 */
  sitePolicy?: SitePolicy;
  /** 运行起点携带的已批准计划（用于计划门槛后的续跑） */
  approvedPlan?: AgentPlan;
}

// ==================== Agent 运行输入/输出 ====================

/** 敏感数据外发授权请求 */
export interface DataGrantRequest {
  /** 宿主为每个待确认请求生成的独立身份；客户端结算时必须回传，避免旧回调命中新请求 */
  pendingRequestId?: string;
  providerId: string;
  providerName: string;
  sensitivity: SensitivityLevel;
  reason: string;
  purpose: 'chat' | 'summary' | 'tool';
  /** 类别级外发预览；不包含字段名或值 */
  preview?: EgressPreview;
}

export type DataGrantScope = 'once' | 'session' | 'deny';

export type OnRequestDataGrant = (request: DataGrantRequest) => Promise<DataGrantScope>;

export interface AgentToolLifecycleInfo {
  toolName: string;
  sideEffect: ToolSideEffect;
  riskLevel: RiskLevel;
  toolCallId?: string;
}

export interface AgentRunCallbacks {
  onStreamChunk?: (chunk: string) => void;
  onReasoningChunk?: (chunk: string) => void;
  onToolCall?: (record: ToolCallRecord) => void;
  /** 工具真正开始执行前的低敏生命周期通知（用于识别执行中丢失的结果未知） */
  onToolStart?: (info: AgentToolLifecycleInfo) => void;
  /** 工具执行结束（成功或失败）后的清理通知 */
  onToolEnd?: (info: AgentToolLifecycleInfo) => void;
  /** 最终 assistant 消息落库时复用的 ID，保证流式气泡与历史记录同一条 */
  getFinalAssistantMessageId?: () => string;
  /** 需要在发送敏感数据前请求用户授权 */
  onRequestDataGrant?: OnRequestDataGrant;
  /**
   * 需要用户接管（登录/2FA/验证码/支付确认等）时调用；解决前工具循环暂停。
   * 取消/超时由运行层负责，应用层只需按 signal 收起接管卡。
   */
  onRequestHandover?: OnRequestHandover;
  /**
   * 运行结束时回传低敏运行摘要（完成/中止/出错都会触发；无运行数据时不触发）。
   * UI 用它给最终消息附上 metadata，后台落库由运行层负责。
   */
  onRunSummary?: (summary: RunSummary) => void;
  /** 页面任务需要暂停（改道/受限/进度不明/非只读下一步等）；运行据此停止并展示原因 */
  onPageTaskPause?: (info: PageTaskPauseInfo) => void;
  /** 预期导航经核验后更新了运行绑定的页面目标（仅 URL/标题变化，不改变授权） */
  onPageTargetUpdated?: (binding: PageTargetBinding) => void;
}

/** 运行续跑输入：跨站只读续跑（#449）或计划批准后的自动续跑。 */
export interface AgentRunContinuationInput {
  /** 上一次运行留下的低敏续跑检查点 */
  previous: RunContinuityCheckpoint;
  /** 用户批准计划后的自动续跑：携带已批准计划，按正常权限继续执行，不限制为只读 */
  approvedPlan?: AgentPlan;
}

export interface AgentRunInput {
  conversationId: string;
  userMessage: string;
  /**
   * 本轮用户消息的 id（UI 侧生成）。
   *
   * 落库时复用它，UI 的乐观消息与库里的记录才是同一条消息：
   * 否则同一条用户消息会有两个 id，历史与内存消息无法按 id 去重。
   */
  userMessageId?: string;
  providerConfig: ProviderConfig;
  /** 模型 ID（如 "gpt-4o", "deepseek/deepseek-chat"） */
  model: string;
  /** 当前模型的能力与默认请求参数快照。 */
  modelConfig?: ProviderModelConfig;
  /** 当前会话对模型默认思考等级的临时覆盖。 */
  reasoningEffort?: ReasoningEffort;
  browserContext: LowSensitivityContext;
  /**
   * 输入框 @ 显式选择的标签页：仅本轮上下文，不跨轮保留。
   * 供模型据此调用 page_read_many；不构成操作批准，站点策略与风险确认仍然生效。
   */
  selectedTabs?: Array<{ tabId: number; windowId?: number; title?: string; url?: string }>;
  /**
   * 本轮运行绑定并已核验的网页操作目标（固定目标或跟随当前页快照）。
   * 缺省表示本轮没有页面目标：页面工具不得回退到活动标签页，也不应猜测 tabId。
   */
  pageTarget?: PageTargetBinding;
  /** 浏览器运行环境（版本/语言/时区/平台），注入 system prompt */
  browserEnv?: BrowserEnv;
  abortSignal?: AbortSignal;
  /** 可用技能列表，用于 skill tool call 拦截和 context 注入 */
  skills?: Skill[];
  /** Expert Mode 设置 */
  expertModeSettings?: ExpertModeSettings;
  /** 已授予的扩展可选权限列表 */
  grantedPermissions?: string[];
  /** 流式回调（推理、文本、工具） */
  callbacks?: AgentRunCallbacks;
  /** 断开后的只读续跑；存在时只装配 sideEffect=none 工具并跳过新增用户消息 */
  continuation?: AgentRunContinuationInput;
}

export interface AgentRunOutput {
  finalMessage: string;
  toolCalls: ToolCallRecord[];
  /** 被最终正文引用到的来源（按首次出现顺序）；无引用时省略 */
  sources?: CitationSource[];
  tokenUsage?: { prompt: number; completion: number };
  /** 本次运行的低敏摘要；没有任何运行数据时缺省 */
  runSummary?: RunSummary;
}

// ==================== 工具调用记录 ====================

export interface ToolCallRecord {
  toolName: string;
  params: Record<string, unknown>;
  /**
   * 工具的真实结果；`undefined` 表示本次运行没有拿到结果（未知），
   * 不得用 `{ success: false }` 之类占位伪造。显式 tool-error 仍是真实失败。
   */
  result?: ToolResult;
  riskLevel: RiskLevel;
  confirmed: boolean;
  timestamp: number;
  /** 原始 tool_call ID（LLM 返回） */
  toolCallId?: string;
}

// ==================== Agent Runtime 接口 ====================

export interface IAgentRuntime {
  run(input: AgentRunInput): Promise<AgentRunOutput>;
  abort(): void;
  /** 设置/清空本次运行已批准的计划（计划批准后仍不扩大工具集） */
  setApprovedPlan?(plan: AgentPlan | null): void;
}

/** 面向界面与后台运行记录的运行状态（与流式/工具执行细节分开表达） */
export type AgentRunState =
  | 'idle'
  | 'running'
  | 'waitingConfirmation'
  | 'waitingHandover'
  | 'planReview'
  | 'aborted'
  | 'interrupted'
  | 'resultUnknown';

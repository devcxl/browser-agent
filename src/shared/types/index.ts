// 所有类型统一从 index.ts 导出，外部模块只 import 此文件

/**
 * 悬浮球 status 消息的结束原因，仅在 agent 回到 idle 时携带。
 * 缺省（旧发送端不带 reason）按 complete 处理，保证协议向后兼容。
 */
export type WidgetStatusReason = 'complete' | 'error' | 'abort';

export type {
  Tab,
  Window,
  WindowType,
  WindowState,
  TabGroup,
  TabGroupColor,
  BrowserState,
  StateChanges,
  LowSensitivityContext,
  BrowserEnv,
  Capabilities,
  TabQueryInfo,
  TabCreateProperties,
  TabUpdateProperties,
  WindowGetInfo,
  WindowCreateData,
  WindowUpdateInfo,
  TabGroupQueryInfo,
  TabGroupUpdateProperties,
  HistoryItem,
  HistorySearchParams,
  HistoryDeleteParams,
  NotificationsCreateOptions,
  BookmarkSearchQuery,
  BookmarkCreateArg,
  BookmarkChangesArg,
  BookmarkTreeNode,
  DownloadQuery,
  DownloadOptions,
  DownloadItem,
  CookieDetails,
  CookieGetAllDetails,
  CookieSetDetails,
  Cookie,
  CookieStore,
  SessionFilter,
  Session,
  StorageGetParams,
  StorageSetParams,
  StorageRemoveParams,
} from './browser';

export type {
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcNotification,
  JsonRpcError,
  JsonRpcMessage,
  RpcMethodHandler,
  RpcNotificationHandler,
  IJsonRpcClient,
} from './jsonrpc';

export { JsonRpcErrorCode } from './jsonrpc';

export type {
  RiskLevel,
  ToolCategory,
  SensitivityLevel,
  ToolSideEffect,
  PreflightAffectedObject,
  PreflightResult,
  ToolResult,
  ToolResultSource,
  ToolParameterSchema,
  ToolDefinition,
  IToolRegistry,
} from './tool';

export type { EgressCategory, EgressPreview, EgressPreviewItem } from './egress';

export { TOOL_SIDE_EFFECTS, DEFAULT_TOOL_SIDE_EFFECT } from './tool';

export type { GuardrailContext, GuardrailCheck, IGuardrail } from './guardrail';

export type {
  ProviderConfig,
  ProviderModelConfig,
  ReasoningEffort,
  ToolCallDelta,
  ChatMessage,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ILlmClient,
} from './llm';

export type { CitationSource } from './citation';

export type { StoredMessage, Conversation, IConversationManager } from './conversation';
export type {
  ChatReadPosition,
  ConversationChatState,
  ConversationSiteHint,
  AgentRunMessageStatus,
} from './conversation';

export type {
  RunSummary,
  RunSummaryOutcome,
  RunSummaryTarget,
  RunSummaryTimelineEntry,
} from './run-summary';

export type {
  AsrEngine,
  AsrProviderKind,
  AsrProviderType,
  AsrProviderConfig,
  AsrSettings,
} from './asr';

export type { WebMcpSettings } from './webmcp';

export type { AgentPlan, AgentPlanStep, PlanStatus, PlanValidationResult } from './plan';

export type {
  TabClassificationPlan,
  TabClassificationGroup,
  TabClassificationTab,
  TabClassificationUnclassified,
  TabClassificationFailed,
  TabClassificationFailureReason,
  TabClassificationSkipped,
  TabClassificationPreview,
  TabClassificationPreviewStatus,
  TabClassificationApplyResult,
  TabClassificationApplyGroupResult,
  TabClassificationApplyTabSkip,
  TabClassificationApplySkipReason,
  TabClassificationCommandResult,
} from './tab-classification';

export {
  TAB_CLASSIFY_TOOL_NAME,
  isTabClassificationPlan,
  extractTabClassificationPlan,
  extractTabClassificationPreview,
  createTabClassificationPreview,
  tabClassificationPreviewId,
} from './tab-classification';

export { PLAN_LIMITS, PLAN_STATUSES, normalizeAgentPlan, extractProposedPlan } from './plan';

export type { AgentWorkspaceRecord } from './workspace';

export type {
  HandoverFailureReason,
  HandoverOutcome,
  HandoverReason,
  HandoverRequest,
  HandoverToolStatus,
  OnRequestHandover,
} from './handover';

export {
  HANDOVER_INSTRUCTIONS_MAX_LENGTH,
  HANDOVER_REASONS,
  HANDOVER_TIMEOUT_MS,
  HANDOVER_TOOL_METADATA,
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  isHandoverReason,
  normalizeHandoverRequest,
} from './handover';

export type {
  SitePolicy,
  SitePolicyEntry,
  SitePolicyAxis,
  SitePolicyDecision,
  SitePolicyVerdict,
} from './site-policy';

export type {
  SplitViewCapability,
  SplitViewPair,
  SplitViewOpenStatus,
  SplitViewOpenResult,
  SplitViewExitStatus,
  SplitViewExitResult,
} from './split-view';

export type {
  AgentConfig,
  AgentRunInput,
  AgentRunOutput,
  AgentRunState,
  AgentRunCallbacks,
  AgentToolLifecycleInfo,
  ToolCallRecord,
  IAgentRuntime,
} from './agent';

export type {
  StorageSchema,
  AgentSettings,
  ExpertModeSettings,
  JevSettings,
  TabClassificationCategory,
  TabClassificationSettings,
  ExpertApiDomain,
  UserPreferences,
  ChatDetailLevel,
  FloatingButtonSettings,
  DbConversation,
  DbMessage,
  IConfigStore,
} from './storage';

export {
  DB_NAME,
  DB_VERSION,
  EXPERT_API_DOMAINS,
  CHAT_DETAIL_LEVELS,
  DEFAULT_CHAT_DETAIL_LEVEL,
  normalizeChatDetailLevel,
  DEFAULT_CHAT_COLUMN_WIDTH,
  MIN_CHAT_COLUMN_WIDTH,
  MAX_CHAT_COLUMN_WIDTH,
  CHAT_COLUMN_WIDTH_STEP,
  normalizeChatColumnWidth,
} from './storage';

export type {
  Skill,
  ISkillStore,
  SkillResource,
  SkillResourceManifest,
  SkillSubscription,
} from './skill';

import type { SensitiveDataGrants } from '../policy';
import type { AgentWorkspaceRecord } from './workspace';
import type { ChatReadPosition, ConversationSiteHint } from './conversation';
import type { AsrSettings } from './asr';
import type { CitationSource } from './citation';
import type { AgentPlan } from './plan';
import type { RunSummary } from './run-summary';
import type { SitePolicy } from './site-policy';
import type { WebMcpSettings } from './webmcp';
import type { ProviderConfig } from './llm';
import type { Skill, SkillSubscription } from './skill';
import type { SensitivityLevel } from './tool';

// ==================== chrome.storage.local 存储 Schema ====================

/** 浮窗按钮设置 */
export interface FloatingButtonSettings {
  /** 是否启用浮窗按钮 */
  enabled: boolean;
  /** 按钮位置（null 表示使用默认位置） */
  position: { side: 'left' | 'right'; top: number } | null;
  /** 不显示浮窗的站点 blacklist */
  blacklist: string[];
  /** 聊天面板宽度（px），320–720、步进 10；缺省 420 */
  panelWidth?: number;
}

/** chrome.storage.local 中存储的所有数据 */
export interface StorageSchema {
  /** Provider 配置列表 */
  providers: ProviderConfig[];
  /** Agent 设置 */
  agentSettings: AgentSettings;
  /** Expert Mode 设置 */
  expertModeSettings: ExpertModeSettings;
  /** Jev 结构化决策服务设置 */
  jevSettings: JevSettings;
  /** 独立于聊天 Provider 的 ASR 设置（密钥仅本地存储，不进快照） */
  asrSettings: AsrSettings;
  /** WebMCP 实验功能与站点授权（仅本地） */
  webmcpSettings: WebMcpSettings;
  /** 站点策略（eTLD+1 两轴三态；仅本地，不随数据快照导出） */
  sitePolicy: SitePolicy;
  /** 全局偏好 */
  preferences: UserPreferences;
  /** 最近活跃会话 ID */
  activeConversationId?: string;
  /** Skill 列表 */
  skills: Skill[];
  /** Skill 订阅列表 */
  skillSubscriptions: SkillSubscription[];
  /** 浮窗按钮设置 */
  floatingButtonSettings: FloatingButtonSettings;
}

export interface AgentSettings {
  /** 单次任务最大执行步数，默认 99 */
  maxToolRounds: number;
  /** 模型上下文窗口 token 上限，默认 128000 */
  contextWindowTokens: number;
  /** 自定义系统提示词；空串表示使用默认值 */
  systemPrompt: string;
  /** 高风险 YOLO 模式：所有权限/审批/策略默认同意；缺省 false */
  yoloMode?: boolean;
}

/** 默认系统提示词：用户未自定义（留空）时使用 */
export const DEFAULT_SYSTEM_PROMPT = `You are an AI assistant embedded in the user's browser. You can observe and operate the user's tabs, windows, tab groups, bookmarks, history, downloads and page content through the provided tools.

Operating guide:
- Locate targets before acting: use tab_search (active: true returns the currently displayed tab), window_list or group_list.
- Prefer the dedicated tool over ad-hoc scripts: read pages with page_read_content or page_read_markdown, use page_read_many when the user selected up to 5 tabs (or explicitly asked for several tabs), and use page_scroll to trigger lazy-loaded content before reading.
- To click or interact with page elements, call page_snapshot first and then page_click with the returned ref; fall back to selector, XPath or text only when no snapshot ref is available or the target is outside the snapshot.
- Destructive or outward-facing actions (tab_close, window_close, bookmark_remove, history_remove, history_clear, download_start, download_clear) require user confirmation - state exactly what will be affected.
- Never repeat a tool call with identical arguments: vary the parameters or switch to another tool; identical repeats are blocked.
- Tool failures carry an error message: read it, adjust your approach and try an alternative instead of giving up.
- Keep replies concise and action-oriented: state what you did, what changed, and anything that needs the user's decision.`;

export interface ExpertModeSettings {
  enabled: boolean;
  switches: Record<string, boolean>;
}

export interface JevSettings {
  enabled: boolean;
  apiKey: string;
}

/** Expert Mode 支持的 API 域列表（只包含已提供工具与 manifest 权限的域） */
export const EXPERT_API_DOMAINS = [
  'proxy',
  'debugger',
  'management',
  'privacy',
  'declarativeNetRequest',
] as const;

export type ExpertApiDomain = (typeof EXPERT_API_DOMAINS)[number];

/**
 * 对话显示详细度：minimal 仅回复 + 一行运行摘要（不显示工具时间线）；
 * standard 显示工具操作；detailed 展开思考过程。
 */
export const CHAT_DETAIL_LEVELS = ['minimal', 'standard', 'detailed'] as const;

export type ChatDetailLevel = (typeof CHAT_DETAIL_LEVELS)[number];

export const DEFAULT_CHAT_DETAIL_LEVEL: ChatDetailLevel = 'standard';

export function normalizeChatDetailLevel(value: unknown): ChatDetailLevel {
  return CHAT_DETAIL_LEVELS.includes(value as ChatDetailLevel)
    ? (value as ChatDetailLevel)
    : DEFAULT_CHAT_DETAIL_LEVEL;
}

export interface UserPreferences {
  /** UI 主题 */
  theme: 'light' | 'dark' | 'system';
  /** 主色（支持 #rgb / #rrggbb），缺省暖橙 #c2410c */
  accentColor?: string;
  /** 侧边栏默认展开 */
  sidebarExpanded: boolean;
  /** 对话显示详细度，默认 standard */
  chatDetailLevel: ChatDetailLevel;
  /** 只读模式：只暴露 sideEffect=none 的工具，默认 false */
  readOnlyMode: boolean;
}

// ==================== IndexedDB Schema ====================

/** IndexedDB 数据库名 */
export const DB_NAME = 'browser-agent-db';
export const DB_VERSION = 4;

/** conversations 表 */
export interface DbConversation {
  id: string;
  title: string;
  /** 是否已生成或手动设置标题 */
  titleGenerated: boolean;
  createdAt: number;
  updatedAt: number;
  summary: string | null;
  summaryUpToIndex: number;
  /** 摘要格式版本；缺失表示旧摘要（legacy）。可选字段，无需 DB 版本迁移。 */
  summaryFormatVersion?: number;
  /** 摘要内容的最高敏感级；缺失的旧摘要按 sensitive 处理 */
  summarySensitivity?: SensitivityLevel;
  /** @deprecated 旧字段，从未被运行时读取；仅为旧数据兼容保留。 */
  sensitiveDataGranted?: boolean;
  /** 按 Provider 记录的敏感数据外发授权 */
  sensitiveDataGrants?: SensitiveDataGrants;
  /** 最近一次运行的 Agent 工作区（agent 新建标签与分组）；可选字段，无需 DB 版本迁移 */
  agentWorkspace?: AgentWorkspaceRecord | null;
  /**
   * 未发送的输入草稿（仅本地）。可选字段，无需 DB 版本迁移；
   * 不进入消息历史、模型上下文或运行摘要，也不向宿主页面暴露。
   */
  draft?: string;
  /** 聊天区阅读位置（仅本地）；可选字段，缺失表示没有记录 */
  readPosition?: ChatReadPosition;
  /** 会话列表展示的站点线索；可选字段，无需 DB 版本迁移 */
  siteHints?: ConversationSiteHint[];
}

/** messages 表 */
export interface DbMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** 工具调用信息 JSON 数组（仅 assistant 消息可能包含） */
  toolCalls?: string; // JSON string: Array<{id: string, name: string, arguments: string, result?: string}>
  /** 工具调用 ID（仅 tool 消息包含） */
  toolCallId?: string;
  /**
   * 关联的 assistant 消息 ID（仅 tool 消息包含）。
   * 可选字段，不涉及索引/版本迁移；旧行缺省时按 toolCallId 兼容配对。
   */
  parentMessageId?: string;
  /** 工具结果的敏感级（仅 tool 消息）；用于发送时策略 */
  sensitivity?: SensitivityLevel;
  /** 模型提交并经用户审阅的执行计划（仅 task_propose_plan 工具结果） */
  plan?: AgentPlan;
  /** 被正文引用到的来源快照（仅最终 assistant 消息）；不进入模型上下文 */
  sources?: CitationSource[];
  /** 运行摘要（仅最终 assistant 消息）；JSON 结构随消息一起持久化，不新增表 */
  runSummary?: RunSummary;
  /** 运行草稿/中断片段所属的运行 ID；旧行缺省 */
  runId?: string;
  /** 运行草稿/中断片段状态；旧行缺省按正常消息处理 */
  runStatus?: 'streaming' | 'interrupted' | 'resultUnknown';
  timestamp: number;
}

// ==================== ConfigStore 接口 ====================

export interface IConfigStore {
  /** 获取指定 key 的值 */
  get<T>(key: keyof StorageSchema): Promise<T>;
  /** 设置指定 key 的值 */
  set<T>(key: keyof StorageSchema, value: T): Promise<void>;
  /** 获取所有配置 */
  getAll(): Promise<StorageSchema>;
  /** 部分更新 */
  patch(patch: Partial<StorageSchema>): Promise<void>;
  /** 监听变更 */
  onChange(callback: (changes: Partial<StorageSchema>) => void): () => void;
}

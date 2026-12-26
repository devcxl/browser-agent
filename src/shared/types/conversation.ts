import type { SensitiveDataGrants } from '../policy';
import type { CitationSource } from './citation';
import type { AgentPlan } from './plan';
import type { RunSummary } from './run-summary';
import type { TabClassificationPreview } from './tab-classification';
import type { SensitivityLevel } from './tool';
import type { ILlmClient } from './llm';
import type { AgentWorkspaceRecord } from './workspace';

// ==================== 消息 ====================

/** 运行中草稿/中断片段的状态标记；旧记录缺省表示正常完成消息 */
export type AgentRunMessageStatus = 'streaming' | 'interrupted' | 'resultUnknown';

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** 工具调用信息（仅 assistant 消息可能包含） */
  toolCalls?: Array<{
    id: string;
    name: string;
    params: Record<string, unknown>;
    result?: string; // 只存摘要，不存原文
  }>;
  /** 工具调用 ID（仅 tool 消息） */
  toolCallId?: string;
  /**
   * 关联的 assistant 消息 ID（仅 tool 消息）。
   * #230 起新工具结果行以独立 UUID 为主键，通过该字段定位所属调用行；
   * 旧数据没有此字段，只能按 toolCallId 兼容配对。
   */
  parentMessageId?: string;
  /** 推理/思考内容（仅 assistant 消息） */
  reasoningContent?: string;
  /** 工具结果的敏感级（仅 tool 消息）；用于发送时策略 */
  sensitivity?: SensitivityLevel;
  /** 模型提交并经用户审阅的执行计划（仅 task_propose_plan 工具结果） */
  plan?: AgentPlan;
  /** 整理预览卡片（仅 tab_classify 工具结果）；方案、状态与应用结果随消息持久化 */
  tabClassification?: TabClassificationPreview;
  /**
   * 被正文引用到的来源快照（仅最终 assistant 消息）。
   * 只保存实际被 `[n]` 引用的来源，不写入未引用来源；不进入模型上下文。
   */
  sources?: CitationSource[];
  /**
   * 本次运行的低敏摘要（仅最终 assistant 消息）。
   * 只含统计与工具时间线，不含页面正文、参数原文或截图；缺失表示无摘要（旧数据）。
   */
  runSummary?: RunSummary;
  /** 该消息属于哪一次运行；仅运行草稿/中断片段携带，旧记录缺省 */
  runId?: string;
  /** 运行消息状态；缺省表示正常完成消息（兼容旧记录） */
  runStatus?: AgentRunMessageStatus;
  /** 消息时间戳，缺省时由 ConversationManager 写入 Date.now() */
  timestamp?: number;
}

// ==================== 会话 ====================

/** 当前摘要格式版本；缺失该字段表示 #233 修复前生成的旧摘要（legacy）。 */
export const SUMMARY_FORMAT_VERSION = 1;

/**
 * 会话级站点线索：仅用于最近会话列表的识别徽标。
 *
 * 它不表示操作目标、站点策略或授权，也不按域名合并会话；
 * 旧会话缺少该字段时列表照常展示。
 */
export interface ConversationSiteHint {
  /** 小写主机名（已去掉 www. 前缀） */
  host: string;
  /** 页面标题，仅用于徽标文字与悬停提示 */
  title?: string;
}

/**
 * 会话级聊天区阅读位置。
 *
 * 仅保存在本地会话记录里：不进入消息历史、模型上下文或运行摘要，
 * 也不向宿主页面暴露。缺少该字段表示没有记录（默认停在底部）。
 */
export interface ChatReadPosition {
  /** 聊天滚动容器的 scrollTop（px） */
  scrollTop: number;
  /** 保存时是否停在底部；优先按底部恢复，容忍内容高度变化 */
  atBottom: boolean;
}

/**
 * 会话级本地聊天状态：未发送草稿与阅读位置。
 * 草稿永远不进入消息历史或模型请求，只是输入框的本地恢复值。
 */
export interface ConversationChatState {
  /** 未发送的输入草稿；空串表示没有草稿 */
  draft: string;
  /** 阅读位置；null 表示没有记录 */
  readPosition: ChatReadPosition | null;
}

export interface Conversation {
  id: string;
  title: string;
  /** 是否已生成或手动设置标题 */
  titleGenerated: boolean;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  /** 摘要（如有） */
  summary?: string;
  /** 摘要生成时的消息截止索引 */
  summaryUpToIndex?: number;
  /** 摘要格式版本；缺失表示旧摘要（legacy），不做历史重写 */
  summaryFormatVersion?: number;
  /** 摘要内容的最高敏感级；缺失的旧摘要按 sensitive 处理 */
  summarySensitivity?: SensitivityLevel;
  /**
   * @deprecated 旧字段，从未被运行时读取；敏感数据授权改为
   * `sensitiveDataGrants`（按 Provider 记录）。仅为旧数据兼容保留。
   */
  sensitiveDataGranted?: boolean;
  /** 按 Provider 记录的敏感数据外发授权 */
  sensitiveDataGrants?: SensitiveDataGrants;
  /** 最近一次运行的 Agent 工作区；null 表示上一轮记录已被清理 */
  agentWorkspace?: AgentWorkspaceRecord | null;
  /** 未发送的输入草稿（仅本地；不进入消息历史、模型上下文或运行摘要） */
  draft?: string;
  /** 聊天区阅读位置（仅本地）；缺失表示没有记录 */
  readPosition?: ChatReadPosition;
  /** 最近关联的站点线索（仅列表展示）；缺失表示旧会话没有记录 */
  siteHints?: ConversationSiteHint[];
}

// ==================== Conversation Manager 接口 ====================

export interface IConversationManager {
  create(title?: string): Promise<Conversation>;
  get(id: string): Promise<Conversation | undefined>;
  list(): Promise<Conversation[]>;
  update(id: string, patch: Partial<Conversation>): Promise<void>;
  delete(id: string): Promise<void>;
  addMessage(conversationId: string, message: StoredMessage): Promise<void>;
  /**
   * 原子追加一批消息（同一会话）：按给定顺序分配严格递增时间戳，
   * 要么全部写入、要么全部不写入，且只更新一次会话 updatedAt。
   */
  addMessages(conversationId: string, messages: StoredMessage[]): Promise<void>;
  getRecentMessages(conversationId: string, count: number): Promise<StoredMessage[]>;
  /** 根据首轮问答生成标题，无法生成时返回 undefined */
  generateTitle(
    conversationId: string,
    llmClient: ILlmClient,
    model: string,
  ): Promise<string | undefined>;
  /** 读取会话级本地聊天状态（草稿 + 阅读位置）；会话不存在时返回 undefined */
  getChatState(conversationId: string): Promise<ConversationChatState | undefined>;
  /**
   * 保存未发送草稿（空串清除）。
   * 返回 `false` 表示会话已不存在（无需重试）；返回 `true` 表示已写入。
   */
  saveDraft(conversationId: string, draft: string): Promise<boolean>;
  /**
   * 保存聊天区阅读位置。
   * 非法位置（如非有限 `scrollTop`）会被规范化后丢弃，仍返回 `true`（无需重试）；
   * 会话不存在时返回 `false`。
   */
  saveReadPosition(conversationId: string, position: ChatReadPosition): Promise<boolean>;
  /** 更新计划状态/步骤（仅 task_propose_plan 消息） */
  updateMessagePlan(conversationId: string, messageId: string, plan: AgentPlan): Promise<void>;
  /** 更新整理预览卡片状态与应用结果（仅 tab_classify 消息） */
  updateMessageTabClassification(
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<void>;
  /**
   * 追加站点线索（会话列表展示用）。
   * 返回最新线索列表；会话不存在或线索无效时返回 null。
   * 不改变 `updatedAt`，避免选页/运行让最近会话排序漂移。
   */
  addSiteHint(
    conversationId: string,
    hint: ConversationSiteHint,
  ): Promise<ConversationSiteHint[] | null>;
}

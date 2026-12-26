import type {
  Conversation,
  ConversationChatState,
  ConversationSiteHint,
  ChatReadPosition,
  StoredMessage,
  IConversationManager,
} from '@/shared/types/conversation';
import type { CitationSource } from '@/shared/types/citation';
import type { AgentPlan } from '@/shared/types/plan';
import type { RunSummary } from '@/shared/types/run-summary';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';
import type { SensitivityLevel } from '@/shared/types/tool';
import type { ILlmClient } from '@/shared/types/llm';
import type { Database } from '@/shared/db/database';
import { normalizeSiteHint, normalizeSiteHints } from '@/shared/conversation-site-hints';

const MAX_TITLE_LENGTH = 40;

/** 本地阅读位置归一化：结构非法或损坏时返回 null，由界面保守回退到底部 */
function normalizeReadPosition(value: ChatReadPosition | undefined): ChatReadPosition | null {
  if (!value || typeof value.scrollTop !== 'number' || !Number.isFinite(value.scrollTop)) {
    return null;
  }
  return {
    scrollTop: Math.max(0, value.scrollTop),
    atBottom: value.atBottom === true,
  };
}

function normalizeTitle(rawTitle: string): string {
  const firstLine = rawTitle.split(/\r?\n/).find((line) => line.trim()) ?? '';
  const sanitizedTitle = firstLine
    .trim()
    .replace(/^标题[：:]\s*/, '')
    .replace(/^[-*]\s+/, '')
    .replace(/^["'“”`]+|["'“”`]+$/g, '')
    .trim();
  return Array.from(sanitizedTitle).slice(0, MAX_TITLE_LENGTH).join('');
}

function dbMsgToStored(msg: {
  id: string;
  role: string;
  content: string;
  toolCalls?: string | null;
  toolCallId?: string | null;
  parentMessageId?: string | null;
  sensitivity?: SensitivityLevel;
  plan?: AgentPlan;
  tabClassification?: TabClassificationPreview;
  sources?: CitationSource[];
  runSummary?: RunSummary;
  runId?: string;
  runStatus?: 'streaming' | 'interrupted' | 'resultUnknown';
  timestamp: number;
}): StoredMessage {
  return {
    id: msg.id,
    role: msg.role as StoredMessage['role'],
    content: msg.content,
    toolCalls: msg.toolCalls
      ? (JSON.parse(msg.toolCalls) as StoredMessage['toolCalls'])
      : undefined,
    toolCallId: msg.toolCallId ?? undefined,
    parentMessageId: msg.parentMessageId ?? undefined,
    sensitivity: msg.sensitivity,
    plan: msg.plan,
    tabClassification: msg.tabClassification,
    sources: msg.sources,
    runSummary: msg.runSummary,
    runId: msg.runId,
    runStatus: msg.runStatus,
    timestamp: msg.timestamp,
  };
}

export class ConversationManager implements IConversationManager {
  constructor(private db: Database) {}

  async create(title?: string): Promise<Conversation> {
    const now = Date.now();
    const id = crypto.randomUUID();
    const convTitle = title ?? `新对话 ${new Date(now).toLocaleString()}`;

    await this.db.putConversation({
      id,
      title: convTitle,
      titleGenerated: title !== undefined,
      createdAt: now,
      updatedAt: now,
      summary: null,
      summaryUpToIndex: 0,
      sensitiveDataGrants: {},
    });

    return {
      id,
      title: convTitle,
      titleGenerated: title !== undefined,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGrants: {},
    };
  }

  async get(id: string): Promise<Conversation | undefined> {
    const conv = await this.db.getConversation(id);
    if (!conv) return undefined;

    const messages = await this.db.getMessagesByConversation(id);
    return {
      id: conv.id,
      title: conv.title,
      titleGenerated: conv.titleGenerated,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      messages: messages.map(dbMsgToStored),
      summary: conv.summary ?? undefined,
      summaryUpToIndex: conv.summaryUpToIndex,
      summaryFormatVersion: conv.summaryFormatVersion,
      summarySensitivity: conv.summarySensitivity,
      sensitiveDataGrants: conv.sensitiveDataGrants,
      agentWorkspace: conv.agentWorkspace,
      draft: conv.draft,
      // 与 getChatState() 共用归一化：损坏/旧格式的阅读位置不进入公共类型
      readPosition: normalizeReadPosition(conv.readPosition) ?? undefined,
      siteHints: normalizeSiteHints(conv.siteHints),
    };
  }

  async list(): Promise<Conversation[]> {
    const convs = await this.db.listConversationsByUpdatedAt();
    return convs.map((c) => ({
      id: c.id,
      title: c.title,
      titleGenerated: c.titleGenerated,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messages: [],
      summary: c.summary ?? undefined,
      summaryUpToIndex: c.summaryUpToIndex,
      summaryFormatVersion: c.summaryFormatVersion,
      summarySensitivity: c.summarySensitivity,
      sensitiveDataGrants: c.sensitiveDataGrants,
      agentWorkspace: c.agentWorkspace,
      draft: c.draft,
      readPosition: normalizeReadPosition(c.readPosition) ?? undefined,
      siteHints: normalizeSiteHints(c.siteHints),
    }));
  }

  async update(id: string, patch: Partial<Conversation>): Promise<void> {
    // 单事务读-改-写：用事务内的最新记录合并，避免按过期快照整条写回，
    // 覆盖并发写入的草稿/阅读位置。
    const updated = await this.db.updateConversation(id, (existing) => ({
      ...existing,
      title: patch.title ?? existing.title,
      titleGenerated:
        patch.title !== undefined ? true : (patch.titleGenerated ?? existing.titleGenerated),
      summary: patch.summary ?? existing.summary,
      summaryUpToIndex: patch.summaryUpToIndex ?? existing.summaryUpToIndex,
      summaryFormatVersion: patch.summaryFormatVersion ?? existing.summaryFormatVersion,
      summarySensitivity: patch.summarySensitivity ?? existing.summarySensitivity,
      sensitiveDataGrants: patch.sensitiveDataGrants ?? existing.sensitiveDataGrants,
      agentWorkspace: 'agentWorkspace' in patch ? patch.agentWorkspace : existing.agentWorkspace,
      updatedAt: Date.now(),
    }));
    if (!updated) throw new Error(`会话 ${id} 不存在`);
  }

  async delete(id: string): Promise<void> {
    await this.db.deleteConversation(id);
  }

  async getChatState(id: string): Promise<ConversationChatState | undefined> {
    const conv = await this.db.getConversation(id);
    if (!conv) return undefined;
    return {
      draft: typeof conv.draft === 'string' ? conv.draft : '',
      readPosition: normalizeReadPosition(conv.readPosition),
    };
  }

  async saveDraft(id: string, draft: string): Promise<boolean> {
    return this.db.updateConversationChatState(id, { draft });
  }

  async saveReadPosition(id: string, position: ChatReadPosition): Promise<boolean> {
    // 非法位置不落库（读取侧同样会丢弃），避免长期保留脏数据
    const normalized = normalizeReadPosition(position);
    if (!normalized) return true;
    return this.db.updateConversationChatState(id, { readPosition: normalized });
  }

  async addSiteHint(
    conversationId: string,
    hint: ConversationSiteHint,
  ): Promise<ConversationSiteHint[] | null> {
    const normalized = normalizeSiteHint(hint);
    if (!normalized) return null;
    return this.db.appendConversationSiteHint(conversationId, normalized);
  }

  async addMessage(conversationId: string, message: StoredMessage): Promise<void> {
    await this.addMessages(conversationId, [message]);
  }

  async addMessages(conversationId: string, messages: StoredMessage[]): Promise<void> {
    if (messages.length === 0) return;

    // appendMessages 单事务写入并分配逻辑时间戳：同批消息保持传入顺序，
    // 不会因为同一毫秒或调用方显式时间戳相同而被主键顺序打乱。
    await this.db.appendMessages(
      messages.map((message) => ({
        id: message.id,
        conversationId,
        role: message.role,
        content: message.content,
        toolCalls: message.toolCalls?.length ? JSON.stringify(message.toolCalls) : undefined,
        toolCallId: message.toolCallId,
        parentMessageId: message.parentMessageId,
        sensitivity: message.sensitivity,
        plan: message.plan,
        tabClassification: message.tabClassification,
        sources: message.sources,
        runSummary: message.runSummary,
        runId: message.runId,
        runStatus: message.runStatus,
        timestamp: message.timestamp ?? Date.now(),
      })),
    );

    // 单事务只刷新 updatedAt：不做整条记录的读改写，避免覆盖并发写入的草稿/阅读位置
    await this.db.touchConversation(conversationId);
  }

  /**
   * 写入/更新一条运行中的草稿消息（按消息 ID 幂等覆盖）。
   * runId/runStatus 只随该行保存，不进入运行摘要；旧消息行缺省这两个字段。
   */
  async saveRunMessage(conversationId: string, message: StoredMessage): Promise<void> {
    const existing = await this.db.getConversation(conversationId);
    if (!existing) return;
    const existingMessage = await this.db.getMessage(message.id);
    if (existingMessage) {
      if (existingMessage.conversationId !== conversationId) return;
      // 最终消息（无 runStatus）或其他运行的草稿一旦落库，当前运行的草稿不得覆盖。
      // 宿主异步 flush 草稿可能晚于适配器写入的同 ID 最终消息，覆盖后会在收尾清理时被误删。
      if (!existingMessage.runStatus || existingMessage.runId !== message.runId) return;
    }
    let timestamp = existingMessage?.timestamp ?? message.timestamp ?? Date.now();
    if (!existingMessage) {
      // 草稿首次落库时放在既有消息之后，避免流式气泡时间戳早于已落库的用户消息而乱序。
      const recent = (await this.db.getRecentMessages(conversationId, 1)) ?? [];
      const last = recent[recent.length - 1];
      if (last) timestamp = Math.max(timestamp, last.timestamp + 1);
    }
    await this.db.putMessage({
      id: message.id,
      conversationId,
      role: message.role,
      content: message.content,
      toolCalls: message.toolCalls?.length ? JSON.stringify(message.toolCalls) : undefined,
      toolCallId: message.toolCallId,
      parentMessageId: message.parentMessageId,
      sensitivity: message.sensitivity,
      plan: message.plan,
      tabClassification: message.tabClassification,
      sources: message.sources,
      runSummary: message.runSummary,
      runId: message.runId,
      runStatus: message.runStatus,
      timestamp,
    });
  }

  /** 执行者丢失时把该运行留下的草稿片段标记为中断/结果未知，保留已知内容。 */
  async markRunMessages(
    conversationId: string,
    runId: string,
    runStatus: 'interrupted' | 'resultUnknown',
  ): Promise<void> {
    const conv = await this.get(conversationId);
    if (!conv) return;
    for (const message of conv.messages) {
      if (message.runId !== runId || !message.runStatus) continue;
      await this.saveRunMessage(conversationId, { ...message, runStatus });
    }
  }

  /** 清理某次运行留下的草稿行（正常完成后由最终消息同 ID 覆盖，其余草稿删除）。 */
  async deleteRunMessages(conversationId: string, runId: string): Promise<void> {
    const conv = await this.get(conversationId);
    if (!conv) return;
    for (const message of conv.messages) {
      if (message.runId === runId && message.runStatus) {
        await this.db.deleteMessage(message.id);
      }
    }
  }

  async updateMessagePlan(
    conversationId: string,
    messageId: string,
    plan: AgentPlan,
  ): Promise<void> {
    const existing = await this.db.getMessage(messageId);
    if (existing) {
      if (existing.conversationId !== conversationId) {
        throw new Error(`消息 ${messageId} 不属于会话 ${conversationId}`);
      }
      await this.db.putMessage({ ...existing, plan });
      return;
    }
    // 工具行尚未落库时先补写计划行；随后 persistStepMessages 会保留该状态
    const conversation = await this.db.getConversation(conversationId);
    if (!conversation) throw new Error(`会话 ${conversationId} 不存在`);
    await this.db.putMessage({
      id: messageId,
      conversationId,
      role: 'tool',
      content: '',
      plan,
      timestamp: Date.now(),
    });
  }

  async updateMessageTabClassification(
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<void> {
    const existing = await this.db.getMessage(messageId);
    if (existing) {
      if (existing.conversationId !== conversationId) {
        throw new Error(`消息 ${messageId} 不属于会话 ${conversationId}`);
      }
      await this.db.putMessage({ ...existing, tabClassification: preview });
      return;
    }
    // 工具行尚未落库（如 YOLO 自动应用抢先完成）：先补写预览行，随后 persistStepMessages 保留已结算状态
    const conversation = await this.db.getConversation(conversationId);
    if (!conversation) throw new Error(`会话 ${conversationId} 不存在`);
    await this.db.putMessage({
      id: messageId,
      conversationId,
      role: 'tool',
      content: '',
      tabClassification: preview,
      timestamp: Date.now(),
    });
  }

  async getRecentMessages(conversationId: string, count: number): Promise<StoredMessage[]> {
    const messages = await this.db.getRecentMessages(conversationId, count);
    return messages.map(dbMsgToStored);
  }

  async generateTitle(
    conversationId: string,
    llmClient: ILlmClient,
    model: string,
  ): Promise<string | undefined> {
    console.debug('[Title] 进入 generateTitle', { conversationId, model });

    const conversation = await this.get(conversationId);
    if (!conversation || conversation.titleGenerated) {
      console.debug('[Title] 跳过: 标题已生成', { titleGenerated: conversation?.titleGenerated });
      return undefined;
    }

    const firstUserIndex = conversation.messages.findIndex(
      (message) => message.role === 'user' && message.content.trim(),
    );
    const userMessage = conversation.messages[firstUserIndex];
    const assistantMessage = conversation.messages
      .slice(firstUserIndex + 1)
      .find(
        (message) =>
          message.role === 'assistant' && !message.toolCalls?.length && message.content.trim(),
      );
    if (!userMessage || !assistantMessage) {
      console.debug('[Title] 跳过: 不满足生成条件', {
        hasUserText: !!userMessage,
        hasAssistantText: !!assistantMessage,
        totalMsgCount: conversation.messages.length,
      });
      return undefined;
    }

    const response = await llmClient.chat({
      model,
      messages: [
        {
          role: 'user',
          content: `根据以下首轮问答生成一个准确、简洁的会话标题。标题不超过 40 个字符，不要引号、Markdown 或额外解释。\n\n用户：${userMessage.content}\n\n助手：${assistantMessage.content}`,
        },
      ],
      temperature: 0.2,
      max_tokens: 512,
      reasoning_effort: 'none',
    });

    const rawContent = response.choices[0]?.message?.content ?? '';
    console.debug('[Title] LLM 响应', {
      rawContent: rawContent.slice(0, 80),
      contentLength: rawContent.length,
      finishReason: response.choices[0]?.finish_reason,
    });

    const title = normalizeTitle(rawContent);
    if (!title) {
      console.debug('[Title] 跳过: normalizeTitle 返回空', { rawContent: rawContent.slice(0, 80) });
      return undefined;
    }

    const updated = await this.db.updateConversationTitleIfPending(conversationId, title);
    if (!updated) {
      console.debug('[Title] 跳过: 写入前标题已更新');
      return undefined;
    }
    console.debug('[Title] 已持久化标题', { conversationId, title });
    return title;
  }
}

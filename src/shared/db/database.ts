import type { BrowserAgentDatabase, BrowserAgentDB } from './schema';
import type { ChatReadPosition, ConversationSiteHint, DbConversation } from '@/shared/types';
import { mergeSiteHint } from '@/shared/conversation-site-hints';
import { DB_NAME, StoreNames, openBrowserAgentDB } from './schema';

/**
 * 合并同一消息 ID 的现有行：已结算的计划/整理预览优先于迟到的 proposed 行，
 * 避免异步落库乱序把用户确认后的状态覆盖回待确认。
 */
function preserveSettledMessage(
  incoming: BrowserAgentDB['messages']['value'],
  existing: BrowserAgentDB['messages']['value'] | undefined,
): BrowserAgentDB['messages']['value'] {
  if (!existing) return incoming;
  let merged = incoming;
  if (
    existing.plan &&
    existing.plan.status !== 'proposed' &&
    (!incoming.plan || incoming.plan.status === 'proposed')
  ) {
    merged = {
      ...merged,
      plan: existing.plan,
      ...(existing.content ? { content: existing.content } : {}),
    };
  }
  if (
    existing.tabClassification &&
    existing.tabClassification.status !== 'proposed' &&
    (!incoming.tabClassification || incoming.tabClassification.status === 'proposed')
  ) {
    merged = {
      ...merged,
      tabClassification: existing.tabClassification,
      ...(existing.content ? { content: existing.content } : {}),
    };
  }
  return merged;
}

/**
 * IndexedDB 数据库管理
 *
 * 使用 idb 库封装，提供类型安全的 CRUD 操作。
 * 单例模式：整个扩展生命周期内只有一个数据库实例。
 */
export class Database {
  private static instance: Database | null = null;
  private dbPromise: Promise<BrowserAgentDatabase> | null = null;

  static getInstance(): Database {
    if (!Database.instance) {
      Database.instance = new Database();
    }
    return Database.instance;
  }

  static resetInstance(): void {
    if (Database.instance) {
      Database.instance.close();
      Database.instance = null;
    }
  }

  /** 获取数据库实例（懒初始化） */
  getDB(): Promise<BrowserAgentDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = this.initDB();
    }
    return this.dbPromise;
  }

  /** 关闭数据库连接 */
  close(): void {
    if (this.dbPromise) {
      this.dbPromise.then((db) => db.close()).catch(() => {});
      this.dbPromise = null;
    }
  }

  /** 删除整个数据库 */
  async deleteDatabase(): Promise<void> {
    this.close();
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        // eslint-disable-next-line no-console
        console.warn('[Database] Delete blocked by open connections');
        resolve();
      };
    });
  }

  // ── Conversations CRUD ──────────────────────────────

  async getAllConversations(): Promise<BrowserAgentDB['conversations']['value'][]> {
    const db = await this.getDB();
    return db.getAll(StoreNames.CONVERSATIONS);
  }

  async getConversation(id: string): Promise<BrowserAgentDB['conversations']['value'] | undefined> {
    const db = await this.getDB();
    return db.get(StoreNames.CONVERSATIONS, id);
  }

  async putConversation(conv: BrowserAgentDB['conversations']['value']): Promise<void> {
    const db = await this.getDB();
    await db.put(StoreNames.CONVERSATIONS, conv);
  }

  async updateConversationTitleIfPending(id: string, title: string): Promise<boolean> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.CONVERSATIONS, 'readwrite');
    const existing = await tx.store.get(id);
    if (!existing || existing.titleGenerated) {
      await tx.done;
      return false;
    }

    await tx.store.put({
      ...existing,
      title,
      titleGenerated: true,
      updatedAt: Date.now(),
    });
    await tx.done;
    return true;
  }

  async deleteConversation(id: string): Promise<void> {
    const db = await this.getDB();
    await db.delete(StoreNames.CONVERSATIONS, id);
    await this.deleteMessagesByConversation(id);
  }

  /**
   * 单事务读-改-写整条会话记录。
   *
   * `update` 收到事务内的最新记录并返回新记录（返回 `null` 表示只读不写）。
   * 与 `getConversation` + `putConversation` 分开调用不同，这里不会用过期快照
   * 覆盖并发写入的草稿/阅读位置。会话不存在时返回 false。
   */
  async updateConversation(
    id: string,
    update: (existing: DbConversation) => DbConversation | null,
  ): Promise<boolean> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.CONVERSATIONS, 'readwrite');
    const existing = await tx.store.get(id);
    if (!existing) {
      await tx.done;
      return false;
    }
    const next = update(existing);
    if (next) await tx.store.put(next);
    await tx.done;
    return true;
  }

  /**
   * 只刷新会话的 `updatedAt`（单事务读-改-写）。
   *
   * 消息写入后用这个方法标记会话活动，避免调用方用可能过期的整条记录做 put，
   * 从而覆盖并发写入的草稿/阅读位置。
   */
  async touchConversation(id: string, updatedAt = Date.now()): Promise<void> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.CONVERSATIONS, 'readwrite');
    const existing = await tx.store.get(id);
    if (!existing) {
      await tx.done;
      return;
    }
    await tx.store.put({ ...existing, updatedAt });
    await tx.done;
  }

  /** 更新会话级本地聊天状态（草稿 / 阅读位置），不改写 `updatedAt`。
   *
   * 草稿和阅读位置不是对话活动，不能让「最近会话」排序随输入漂移。
   * `draft: ''` 或 `readPosition: null` 表示删除该字段，保持旧记录紧凑；
   * 会话已被删除时不重建记录，返回 false 让调用方停止重试。
   */
  async updateConversationChatState(
    id: string,
    patch: { draft?: string; readPosition?: ChatReadPosition | null },
  ): Promise<boolean> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.CONVERSATIONS, 'readwrite');
    const existing = await tx.store.get(id);
    if (!existing) {
      await tx.done;
      return false;
    }

    const next: BrowserAgentDB['conversations']['value'] = { ...existing };
    if ('draft' in patch) {
      if (patch.draft) next.draft = patch.draft;
      else delete next.draft;
    }
    if ('readPosition' in patch) {
      if (patch.readPosition) next.readPosition = patch.readPosition;
      else delete next.readPosition;
    }

    await tx.store.put(next);
    await tx.done;
    return true;
  }

  async listConversationsByUpdatedAt(): Promise<BrowserAgentDB['conversations']['value'][]> {
    const db = await this.getDB();
    return db.getAllFromIndex(StoreNames.CONVERSATIONS, 'byUpdatedAt');
  }

  /**
   * 追加会话的站点线索（最新在前、按 host 去重、最多 3 个）。
   *
   * 站点线索只用于会话列表识别，不是对话活动：不更新 `updatedAt`，
   * 也不触碰草稿、阅读位置等其他并发字段。会话不存在时返回 null。
   */
  async appendConversationSiteHint(
    id: string,
    hint: ConversationSiteHint,
  ): Promise<ConversationSiteHint[] | null> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.CONVERSATIONS, 'readwrite');
    const existing = await tx.store.get(id);
    if (!existing) {
      await tx.done;
      return null;
    }

    const siteHints = mergeSiteHint(existing.siteHints, hint);
    await tx.store.put({ ...existing, siteHints });
    await tx.done;
    return siteHints;
  }

  // ── Messages CRUD ───────────────────────────────────

  async putMessage(msg: BrowserAgentDB['messages']['value']): Promise<void> {
    const db = await this.getDB();
    await db.put(StoreNames.MESSAGES, msg);
  }

  /**
   * 原子更新单条消息的若干字段；消息行不存在时补写占位工具行（要求会话存在）。
   *
   * 读取与写入在同一 readwrite 事务内完成，避免先读后写导致的竞态：
   * - 读到不存在后补写占位行时，不会整行覆盖并发写入的完整消息；
   * - 读到旧行后写回时，不会覆盖并发结算的字段。
   */
  async updateMessageFields(
    messageId: string,
    conversationId: string,
    patch: Partial<Pick<BrowserAgentDB['messages']['value'], 'plan' | 'tabClassification'>>,
  ): Promise<void> {
    const db = await this.getDB();
    const tx = db.transaction([StoreNames.MESSAGES, StoreNames.CONVERSATIONS], 'readwrite');
    try {
      const messageStore = tx.objectStore(StoreNames.MESSAGES);
      const existing = await messageStore.get(messageId);
      if (existing) {
        if (existing.conversationId !== conversationId) {
          throw new Error(`消息 ${messageId} 不属于会话 ${conversationId}`);
        }
        await messageStore.put({ ...existing, ...patch });
      } else {
        const conversation = await tx.objectStore(StoreNames.CONVERSATIONS).get(conversationId);
        if (!conversation) throw new Error(`会话 ${conversationId} 不存在`);
        await messageStore.put({
          id: messageId,
          conversationId,
          role: 'tool',
          content: '',
          ...patch,
          timestamp: Date.now(),
        });
      }
      await tx.done;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // 事务可能已自行结束
      }
      await tx.done.catch(() => {});
      throw error;
    }
  }

  /**
   * 追加一批消息（同一会话），单事务原子写入并分配递增逻辑时间戳。
   *
   * 传入的 timestamp 只作为下限：实际写入 max(请求值, 该会话上一条 + 1)。
   * 这样即使同一毫秒内写入多行（或调用方传入相同/回退的时间戳），
   * byConversationAndTime 索引顺序仍等于追加顺序。
   *
   * 事务内读取同 ID 现有行：若现有行的计划/整理预览已结算（非 proposed），
   * 迟到的 proposed 落库不会覆盖已结算状态（TOCTOU 保护）。
   *
   * 返回实际写入的行（含分配后的 timestamp），便于调用方复用。
   * putMessage 保持原样不做规整，以兼容既有调用方。
   */
  async appendMessages(
    messages: BrowserAgentDB['messages']['value'][],
  ): Promise<BrowserAgentDB['messages']['value'][]> {
    const first = messages[0];
    if (!first) return [];

    const conversationId = first.conversationId;
    // 写入前校验：事务内抛出的 JS 异常不会自动回滚，先挡住可预见的非法行。
    for (const msg of messages) {
      if (msg.conversationId !== conversationId) {
        throw new Error('appendMessages 只接受同一会话的消息');
      }
      if (!msg.id) {
        throw new Error('appendMessages 需要非空消息 id');
      }
      if (!Number.isFinite(msg.timestamp)) {
        throw new Error('appendMessages 需要有限数值 timestamp');
      }
    }

    const db = await this.getDB();
    const tx = db.transaction(StoreNames.MESSAGES, 'readwrite');
    try {
      const index = tx.store.index('byConversationAndTime');
      // 该会话时间戳最大的那一行（cursor 倒序第一条）
      const lastCursor = await index.openCursor(
        IDBKeyRange.bound([conversationId, 0], [conversationId, Number.MAX_SAFE_INTEGER]),
        'prev',
      );
      let lastTimestamp = lastCursor ? lastCursor.value.timestamp : null;

      const written: BrowserAgentDB['messages']['value'][] = [];
      for (const msg of messages) {
        const timestamp =
          lastTimestamp === null ? msg.timestamp : Math.max(msg.timestamp, lastTimestamp + 1);
        const existing = await tx.store.get(msg.id);
        const row = { ...preserveSettledMessage(msg, existing), timestamp };
        await tx.store.put(row);
        lastTimestamp = timestamp;
        written.push(row);
      }

      await tx.done;
      return written;
    } catch (error) {
      // 显式 abort：否则已排队的前半批写入仍会提交
      try {
        tx.abort();
      } catch {
        // 事务可能已自行结束（request 失败会自动 abort）
      }
      // 消费 tx.done 的 AbortError，避免未处理的 rejection
      await tx.done.catch(() => {});
      throw error;
    }
  }

  async getMessage(id: string): Promise<BrowserAgentDB['messages']['value'] | undefined> {
    const db = await this.getDB();
    return db.get(StoreNames.MESSAGES, id);
  }

  async getMessagesByConversation(
    conversationId: string,
  ): Promise<BrowserAgentDB['messages']['value'][]> {
    const db = await this.getDB();
    // 用 byConversationAndTime 复合索引保证按 timestamp 升序返回。
    // 不能用 byConversation 单字段索引——它不包含 timestamp，
    // 同 conversationId 下顺序由主键决定（随机 UUID 字典序），导致刷新后乱序。
    return db.getAllFromIndex(
      StoreNames.MESSAGES,
      'byConversationAndTime',
      IDBKeyRange.bound([conversationId, 0], [conversationId, Number.MAX_SAFE_INTEGER]),
    );
  }

  async getRecentMessages(
    conversationId: string,
    count: number,
  ): Promise<BrowserAgentDB['messages']['value'][]> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.MESSAGES);
    const index = tx.store.index('byConversationAndTime');
    // 上界不能用 Date.now()：appendMessages 分配的是逻辑时间戳，
    // 同一毫秒内追加时可能递增到当前时钟之后。
    const all = await index.getAll(
      IDBKeyRange.bound([conversationId, 0], [conversationId, Number.MAX_SAFE_INTEGER]),
    );
    // Chat Completions 历史消息必须按旧到新排列，最后一条才是最新用户输入。
    return all.slice(-count);
  }

  async deleteMessage(id: string): Promise<void> {
    const db = await this.getDB();
    await db.delete(StoreNames.MESSAGES, id);
  }

  async deleteMessagesByConversation(conversationId: string): Promise<void> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.MESSAGES, 'readwrite');
    const index = tx.store.index('byConversation');
    let cursor = await index.openCursor(conversationId);
    while (cursor) {
      cursor.delete();
      cursor = await cursor.continue();
    }
    await tx.done;
  }

  async countMessagesByConversation(conversationId: string): Promise<number> {
    const db = await this.getDB();
    return db.countFromIndex(StoreNames.MESSAGES, 'byConversation', conversationId);
  }

  // ── 事务操作 ────────────────────────────────────────

  /**
   * 批量添加消息（单个事务，保证原子性）
   */
  async putMessagesBatch(messages: BrowserAgentDB['messages']['value'][]): Promise<void> {
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.MESSAGES, 'readwrite');
    for (const msg of messages) {
      tx.store.put(msg);
    }
    await tx.done;
  }

  /** 按 ID 批量读取消息（用于导入前的冲突检测） */
  async getMessagesByIds(ids: string[]): Promise<BrowserAgentDB['messages']['value'][]> {
    if (ids.length === 0) return [];
    const db = await this.getDB();
    const tx = db.transaction(StoreNames.MESSAGES);
    const rows = await Promise.all(ids.map((id) => tx.store.get(id)));
    await tx.done;
    return rows.filter((row): row is BrowserAgentDB['messages']['value'] => row !== undefined);
  }

  /**
   * 快照导入：会话与消息在同一事务内写入。
   * 任一行失败都会回滚整个事务，避免出现「前半段已导入、后半段损坏」的半状态。
   */
  async putSnapshotData(
    conversations: BrowserAgentDB['conversations']['value'][],
    messages: BrowserAgentDB['messages']['value'][],
  ): Promise<void> {
    const db = await this.getDB();
    const tx = db.transaction([StoreNames.CONVERSATIONS, StoreNames.MESSAGES], 'readwrite');
    for (const conversation of conversations) {
      await tx.objectStore(StoreNames.CONVERSATIONS).put(conversation);
    }
    for (const message of messages) {
      await tx.objectStore(StoreNames.MESSAGES).put(message);
    }
    await tx.done;
  }

  // ── Skill Content CRUD ─────────────────────────────

  async getSkillContent(
    skillId: string,
  ): Promise<BrowserAgentDB['skillContents']['value'] | undefined> {
    const db = await this.getDB();
    return db.get(StoreNames.SKILL_CONTENTS, skillId);
  }

  async putSkillContent(content: BrowserAgentDB['skillContents']['value']): Promise<void> {
    const db = await this.getDB();
    await db.put(StoreNames.SKILL_CONTENTS, content);
  }

  async deleteSkillContent(skillId: string): Promise<void> {
    const db = await this.getDB();
    await db.delete(StoreNames.SKILL_CONTENTS, skillId);
  }

  /** 清空所有技能正文/文本资源（旧数据清空重建迁移用） */
  async clearSkillContents(): Promise<void> {
    const db = await this.getDB();
    await db.clear(StoreNames.SKILL_CONTENTS);
  }

  // ── 初始化 ──────────────────────────────────────────

  private async initDB(): Promise<BrowserAgentDatabase> {
    return openBrowserAgentDB();
  }
}

/**
 * 标签页级浮窗会话存储（后台）。
 *
 * - 以 `sender.tab.id` 为唯一键：同标签跨站/刷新/前进后退恢复，另开标签不继承；
 * - 优先写入 `storage.session`：浏览器会话内跨 Service Worker 重启仍可恢复，
 *   浏览器重启后自然清空，避免旧标签 ID 被新标签复用；
 * - 不支持 `storage.session` 的运行时退化为内存 Map（进程存活期间仍可恢复）；
 * - 只保存会话 ID、开合状态和一个随机令牌，不存消息、草稿、页面正文或凭据。
 */

import {
  WIDGET_TAB_SESSION_GET,
  WIDGET_TAB_SESSION_PATCH,
  isWidgetSessionId,
  isWidgetTabSessionGetRequest,
  isWidgetTabSessionPatchRequest,
  type WidgetTabSessionResult,
  type WidgetTabSessionSnapshot,
} from '@/shared/widget-session';

/** storage.session 的最小接口（便于单测注入） */
export interface WidgetSessionArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface WidgetTabSessionRecord {
  tabId: number;
  token: string;
  conversationId: string | null;
  open: boolean;
  updatedAt: number;
}

export interface WidgetSessionPatch {
  open?: boolean;
  conversationId?: string | null;
}

/** 前台新标签跟随：把同一会话的展示位置从原标签迁到本任务新开标签。 */
export interface WidgetSessionTransferResult {
  migrated: boolean;
  source: WidgetTabSessionRecord | null;
  target: WidgetTabSessionRecord | null;
}

/** storage.session 的键前缀；每标签一条记录 */
const KEY_PREFIX = 'ba:widget-tab-session:';

/** content script 与内嵌 iframe 的发送方最小形状 */
export interface WidgetSessionSender {
  id?: string;
  tab?: { id?: number };
}

function recordKey(tabId: number): string {
  return `${KEY_PREFIX}${tabId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isValidTabId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** 校验存储中的记录；损坏/旧格式一律忽略，不猜测归属 */
function normalizeRecord(value: unknown): WidgetTabSessionRecord | null {
  if (!isRecord(value)) return null;
  const { tabId, token, conversationId, open, updatedAt } = value;
  if (!isValidTabId(tabId)) return null;
  if (!isWidgetSessionId(token)) return null;
  if (conversationId !== null && !isWidgetSessionId(conversationId)) return null;
  if (typeof open !== 'boolean') return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  return { tabId, token, conversationId, open, updatedAt };
}

function toSnapshot(record: WidgetTabSessionRecord): WidgetTabSessionSnapshot {
  return {
    token: record.token,
    conversationId: record.conversationId,
    open: record.open,
  };
}

/** 浏览器会话存储；不可用时返回 null，由调用方退化为内存 */
export function getWidgetSessionStorage(): WidgetSessionArea | null {
  try {
    const storage = (browser.storage as unknown as { session?: WidgetSessionArea }).session;
    return storage ?? null;
  } catch {
    return null;
  }
}

export class WidgetTabSessionStore {
  private readonly memory = new Map<number, WidgetTabSessionRecord>();
  private readonly tokenToTab = new Map<string, number>();
  /**
   * 全局变更串行锁：ensure/patch/remove/transfer/closeOtherOpenTabs 共用同一临界区，
   * 避免同标签并发覆盖与跨标签互斥关闭/迁移交错导致两个浮窗同时展开。
   */
  private mutationChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: WidgetSessionArea | null,
    private readonly now: () => number = Date.now,
    private readonly issueToken: () => string = () => crypto.randomUUID(),
  ) {}

  /** 读取标签记录；不存在时返回 null，不创建 */
  async get(tabId: number): Promise<WidgetTabSessionRecord | null> {
    return this.load(tabId);
  }

  /** 读取标签记录；不存在时创建一条空记录（open=false / conversationId=null） */
  async ensure(tabId: number): Promise<WidgetTabSessionRecord> {
    return this.withMutationLock(async () => {
      const existing = await this.load(tabId);
      if (existing) return existing;
      const record = this.create(tabId);
      await this.save(record);
      return record;
    });
  }

  /** 按令牌查找；Service Worker 重启后内存为空时回退扫描远端存储 */
  async findByToken(token: string): Promise<WidgetTabSessionRecord | null> {
    const knownTab = this.tokenToTab.get(token);
    if (knownTab !== undefined) {
      const cached = this.memory.get(knownTab);
      if (cached && cached.token === token) return cached;
    }

    const known = await this.loadAll();
    return known.find((record) => record.token === token) ?? null;
  }

  /** 合并更新记录；缺失字段保持不变，未显式提供的会话 ID 不会被猜成其他值 */
  async patch(tabId: number, patch: WidgetSessionPatch): Promise<WidgetTabSessionRecord> {
    return this.withMutationLock(() => this.patchUnlocked(tabId, patch));
  }

  /**
   * 在同一临界区更新记录并在展开同会话时收起其他承载页，返回被收起的记录。
   * 避免 patch 与 closeOtherOpenTabs 分成两次加锁期间被并发迁移/展开插队。
   */
  async patchWithExclusiveClose(
    tabId: number,
    patch: WidgetSessionPatch,
  ): Promise<{ record: WidgetTabSessionRecord; closed: WidgetTabSessionRecord[] }> {
    return this.withMutationLock(async () => {
      const record = await this.patchUnlocked(tabId, patch);
      if (!record.open || !record.conversationId) return { record, closed: [] };
      const closed = await this.closeOtherOpenTabsUnlocked(record.tabId, record.conversationId);
      return { record, closed };
    });
  }

  private async patchUnlocked(
    tabId: number,
    patch: WidgetSessionPatch,
  ): Promise<WidgetTabSessionRecord> {
    const current = (await this.load(tabId)) ?? this.create(tabId);
    const next: WidgetTabSessionRecord = {
      ...current,
      ...(patch.open === undefined ? {} : { open: patch.open }),
      ...(patch.conversationId === undefined ? {} : { conversationId: patch.conversationId }),
      updatedAt: this.now(),
    };
    await this.save(next);
    return next;
  }

  /**
   * 把本任务会话的展示位置从原标签迁到新开的前台标签（#449）。
   *
   * 只移动展示：不复制会话、不改变授权；目标标签若已有其他会话或已被用户打开，
   * 拒绝覆盖。原标签保留 conversationId 但收起，便于用户主动点球接回。
   */
  async transfer(params: {
    fromTabId: number;
    toTabId: number;
    conversationId: string;
    open?: boolean;
  }): Promise<WidgetSessionTransferResult> {
    if (params.fromTabId === params.toTabId) {
      const record = await this.load(params.fromTabId);
      return { migrated: false, source: record, target: record };
    }
    return this.withMutationLock(async () => {
      const source = await this.load(params.fromTabId);
      const target = await this.load(params.toTabId);
      if (!source || source.conversationId !== params.conversationId) {
        return { migrated: false, source, target };
      }
      // 不覆盖其他会话，也不抢占用户已打开的面板/会话
      if (
        target &&
        (target.open ||
          (target.conversationId !== null && target.conversationId !== params.conversationId))
      ) {
        return { migrated: false, source, target };
      }
      const now = this.now();
      const nextTarget: WidgetTabSessionRecord = {
        ...(target ?? this.create(params.toTabId)),
        conversationId: params.conversationId,
        open: params.open ?? source.open,
        updatedAt: now,
      };
      const nextSource: WidgetTabSessionRecord = {
        ...source,
        open: false,
        updatedAt: now,
      };
      await this.save(nextSource);
      await this.save(nextTarget);
      return { migrated: true, source: nextSource, target: nextTarget };
    });
  }

  /** 同一会话只允许一个浮窗展开：收起其他仍展开该会话的标签，返回被收起的记录 */
  async closeOtherOpenTabs(
    tabId: number,
    conversationId: string,
  ): Promise<WidgetTabSessionRecord[]> {
    return this.withMutationLock(() => this.closeOtherOpenTabsUnlocked(tabId, conversationId));
  }

  private async closeOtherOpenTabsUnlocked(
    tabId: number,
    conversationId: string,
  ): Promise<WidgetTabSessionRecord[]> {
    const all = await this.loadAll();
    const closed: WidgetTabSessionRecord[] = [];
    for (const record of all) {
      if (record.tabId === tabId || record.conversationId !== conversationId || !record.open) {
        continue;
      }
      const updated = await this.patchUnlocked(record.tabId, { open: false });
      closed.push(updated);
    }
    return closed;
  }

  private withMutationLock<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.mutationChain;
    const next = previous.then(task, task);
    this.mutationChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** 标签关闭时清理；不影响其他标签 */
  async remove(tabId: number): Promise<void> {
    await this.withMutationLock(async () => {
      const cached = this.memory.get(tabId);
      if (cached) this.tokenToTab.delete(cached.token);
      this.memory.delete(tabId);
      if (!this.storage) return;
      try {
        await this.storage.remove(recordKey(tabId));
      } catch {
        // 清理失败不影响功能；下次读取会发现记录仍可恢复，最坏多留一条
      }
    });
  }

  private create(tabId: number): WidgetTabSessionRecord {
    return {
      tabId,
      token: this.issueToken(),
      conversationId: null,
      open: false,
      updatedAt: this.now(),
    };
  }

  private async load(tabId: number): Promise<WidgetTabSessionRecord | null> {
    const cached = this.memory.get(tabId);
    if (cached) return cached;

    if (!this.storage) return null;
    try {
      const key = recordKey(tabId);
      const stored = await this.storage.get(key);
      const record = normalizeRecord(stored[key]);
      if (record && record.tabId === tabId) {
        this.remember(record);
        return record;
      }
    } catch {
      // 读取失败按不存在处理；下一次 patch 会重新创建
    }
    return null;
  }

  private async loadAll(): Promise<WidgetTabSessionRecord[]> {
    if (this.storage) {
      try {
        const all = await this.storage.get(null);
        const records: WidgetTabSessionRecord[] = [];
        for (const [key, value] of Object.entries(all)) {
          if (!key.startsWith(KEY_PREFIX)) continue;
          const record = normalizeRecord(value);
          // 记录必须与存储键指向同一个标签，避免损坏数据把会话带到别的标签
          if (record && key === recordKey(record.tabId)) records.push(record);
        }
        for (const record of records) this.remember(record);
        if (records.length > 0) return records;
      } catch {
        // 回退内存缓存
      }
    }
    return [...this.memory.values()];
  }

  private async save(record: WidgetTabSessionRecord): Promise<void> {
    this.remember(record);
    if (!this.storage) return;
    try {
      await this.storage.set({ [recordKey(record.tabId)]: record });
    } catch {
      // 持久化失败时仍保留内存副本；浏览器会话内至少本进程可恢复
    }
  }

  private remember(record: WidgetTabSessionRecord): void {
    const previous = this.memory.get(record.tabId);
    if (previous && previous.token !== record.token) {
      this.tokenToTab.delete(previous.token);
    }
    this.memory.set(record.tabId, record);
    this.tokenToTab.set(record.token, record.tabId);
  }

}

/**
 * 处理浮窗会话消息。
 *
 * 返回 undefined 表示不是本协议消息（监听器继续放过）。
 *
 * 身份校验：
 * - 必须来自本扩展（`sender.id`）；
 * - 带令牌时按令牌定位记录，`sender.tab` 可用时再核对标签归属；
 * - 不带令牌时必须有 `sender.tab.id`（content script 总是满足）。
 */
export async function handleWidgetTabSessionMessage(
  store: WidgetTabSessionStore,
  message: unknown,
  sender: WidgetSessionSender,
  extensionId: string,
  onOtherTabClosed?: (record: WidgetTabSessionRecord) => void,
): Promise<WidgetTabSessionResult | undefined> {
  if (!isRecord(message)) return undefined;
  if (message.type !== WIDGET_TAB_SESSION_GET && message.type !== WIDGET_TAB_SESSION_PATCH) {
    return undefined;
  }
  if (!sender.id || sender.id !== extensionId) {
    return { error: '来源不是本扩展' };
  }

  if (isWidgetTabSessionGetRequest(message) && message.type === WIDGET_TAB_SESSION_GET) {
    const record = await resolveRecord(store, message.token, sender);
    if ('error' in record) return record;
    return { session: record.record ? toSnapshot(record.record) : null };
  }

  if (isWidgetTabSessionPatchRequest(message) && message.type === WIDGET_TAB_SESSION_PATCH) {
    const record = await resolveRecord(store, message.token, sender);
    if ('error' in record) return record;
    const tabId = record.record?.tabId ?? sender.tab?.id;
    if (!isValidTabId(tabId)) return { error: '缺少标签标识' };
    // 同一会话只允许一个浮窗展开：用户在原页主动点球接回时，在同一临界区收起另一承载页。
    const { record: updated, closed } = await store.patchWithExclusiveClose(tabId, {
      open: message.open,
      conversationId: message.conversationId,
    });
    for (const record of closed) onOtherTabClosed?.(record);
    return { session: toSnapshot(updated) };
  }

  return undefined;
}

type ResolveResult = { record: WidgetTabSessionRecord | null } | { error: string };

/** 按令牌或发送标签定位记录；令牌与 `sender.tab` 冲突时拒绝 */
async function resolveRecord(
  store: WidgetTabSessionStore,
  token: string | undefined,
  sender: WidgetSessionSender,
): Promise<ResolveResult> {
  const senderTabId = sender.tab?.id;

  if (typeof token === 'string' && token.length > 0) {
    const record = await store.findByToken(token);
    if (!record) return { error: '未找到标签会话' };
    if (typeof senderTabId === 'number' && senderTabId !== record.tabId) {
      return { error: '标签会话不匹配' };
    }
    return { record };
  }

  if (!isValidTabId(senderTabId)) return { error: '缺少标签标识' };
  return { record: await store.ensure(senderTabId) };
}

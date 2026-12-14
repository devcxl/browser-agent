/**
 * 浮窗 ↔ 原生分屏主界面的往返协调（#450）。
 *
 * - 展开：由内嵌浮窗用户显式触发，后台按标签令牌/发送标签核验原网页，
 *   复用 SplitView 创建或复用配对；主界面认领后由后台原子核验配对并把操作权
 *   交给对应聊天标签连接，确认原网页浮窗已收起后才算成功；失败保留原浮窗。
 * - 定位：原网页（或同一会话的其他承载标签）点球时，只聚焦已存在的主界面，
 *   重复点击幂等；按原网页和会话两级索引互斥，不产生第二份配对/浮窗。
 * - 返回：主界面显式返回时先核验原网页仍可展示、配置允许且 content script
 *   能确认应用展开，再解除可证明由本次创建的配对并安全关闭本次聊天标签；
 *   任何一步失败保留主界面/配对。
 * - 自动关闭聊天标签前必须重新核验实时标签身份，绝不关闭已导航/移窗/复用的标签。
 */

import type { IBrowserAdapter } from '@/adapters/types';
import { extensionUrl } from '@/shared/extension-url';
import { isOperablePageUrl } from '@/shared/page-target';
import type { FloatingButtonSettings } from '@/shared/types/storage';
import { shouldMount } from '@/content/floating-widget/blacklist';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitHandoffClaimResult,
  SplitHandoffInfo,
  SplitPendingInput,
  SplitPendingQueueItem,
  SplitReturnResult,
  SplitViewCapability,
  SplitViewPair,
  SplitWidgetExpandResult,
  SplitWidgetExpandStatus,
} from '@/shared/types/split-view';
import type { WidgetOpenIntentResponse, WidgetTabSessionSnapshot } from '@/shared/widget-session';
import { isWidgetSessionId } from '@/shared/widget-session';
import type { SplitView, SplitViewRecordInfo } from './split-view';
import type { WidgetTabSessionRecord, WidgetTabSessionStore } from './widget-session';

type SplitWidgetAdapter = Pick<IBrowserAdapter, 'tabs' | 'windows'>;

interface ChatTabIdentity {
  handoffId?: string;
  chatTabId: number;
  pageTabId: number;
  windowId: number;
  pair: SplitViewPair;
  createdChatTab: boolean;
}

interface HandoffRecord extends ChatTabIdentity {
  handoffId: string;
  /** 不可变的原交接会话与目标：syncSelection 不修改它们 */
  conversationId: string | null;
  /** 当前展示会话（可在主界面切换后同步） */
  currentConversationId: string | null;
  pair: SplitViewPair;
  pageTarget: PageTargetBinding;
  canExit: boolean;
  phase: 'pending' | 'ready';
  pendingInput?: SplitPendingInput;
  createdAt: number;
  settled: boolean;
  failedHandled?: boolean;
  resolveReady?: (ok: boolean, detail?: string) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface WidgetSplitControlTransferResult {
  ok: boolean;
  detail?: string;
}

export interface WidgetSplitOptions {
  splitView: SplitView;
  store: WidgetTabSessionStore;
  adapter: SplitWidgetAdapter;
  /** 向某标签的 content script 同步展示状态并要求应用回执；返回是否确认应用成功 */
  notifyTab: (
    tabId: number,
    session: WidgetTabSessionSnapshot,
    options?: { reload?: boolean },
  ) => Promise<boolean> | boolean;
  /** 探测目标页 content script 仍可接收展示（#449 ping） */
  canDisplayTab?: (tabId: number) => Promise<boolean>;
  /** 读取浮窗启用/黑名单配置；抛错按不可用保守处理 */
  getSettings?: () => Promise<Pick<FloatingButtonSettings, 'enabled' | 'blacklist'> | undefined>;
  /** 确认交接时由后台宿主原子把运行控制权交给对应聊天标签连接 */
  transferControl?: (params: {
    conversationId: string;
    chatTabId: number;
    windowId: number;
  }) => Promise<WidgetSplitControlTransferResult> | WidgetSplitControlTransferResult;
  now?: () => number;
  issueId?: () => string;
  /** 等待主界面认领并交接操作端的超时；超时按失败回退，保留原浮窗 */
  handoffTimeoutMs?: number;
}

export interface WidgetSplitExpandParams {
  token?: string;
  conversationId?: string | null;
  senderTabId?: number;
  senderWindowId?: number;
  pendingInput?: unknown;
}

export interface WidgetSplitClaimParams {
  handoffId?: string;
  senderTabId?: number;
}

export interface WidgetSplitConfirmParams {
  handoffId?: string;
  senderTabId?: number;
  trustedWindowId?: number;
  ok?: boolean;
  conversationId?: string | null;
}

export interface WidgetSplitConfirmResult {
  ok: boolean;
  detail?: string;
}

export interface WidgetSplitReturnParams {
  conversationId?: string | null;
  pair?: unknown;
  senderTabId?: number;
  trustedWindowId?: number;
}

export interface WidgetSplitSelectionParams {
  handoffId?: string;
  conversationId?: string | null;
  senderTabId?: number;
  trustedWindowId?: number;
}

export interface WidgetSplitTakeInputParams {
  handoffId?: string;
  senderTabId?: number;
  trustedWindowId?: number;
}

const DEFAULT_HANDOFF_TIMEOUT = 8000;
const MAX_PENDING_TEXT = 20000;
const MAX_PENDING_QUEUE = 20;
const MAX_PENDING_TABS = 5;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizePair(value: unknown): SplitViewPair | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (
    !isFiniteNumber(candidate.splitViewId) ||
    !isFiniteNumber(candidate.windowId) ||
    !isFiniteNumber(candidate.pageTabId) ||
    !isFiniteNumber(candidate.chatTabId)
  ) {
    return null;
  }
  return {
    splitViewId: candidate.splitViewId,
    windowId: candidate.windowId,
    pageTabId: candidate.pageTabId,
    chatTabId: candidate.chatTabId,
  };
}

function normalizeConversationId(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (isWidgetSessionId(value)) return value;
  return undefined;
}

function toSnapshot(record: WidgetTabSessionRecord): WidgetTabSessionSnapshot {
  return {
    token: record.token,
    conversationId: record.conversationId,
    open: record.open,
  };
}

function normalizePendingInput(value: unknown): SplitPendingInput | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  const out: SplitPendingInput = {};
  if (candidate.homeDraft && typeof candidate.homeDraft === 'object') {
    const draft = candidate.homeDraft as Record<string, unknown>;
    const conversationId = normalizeConversationId(draft.conversationId ?? null);
    if (
      conversationId !== undefined &&
      typeof draft.text === 'string' &&
      draft.text.length > 0 &&
      draft.text.length <= MAX_PENDING_TEXT
    ) {
      out.homeDraft = { conversationId, text: draft.text };
    }
  }
  if (Array.isArray(candidate.queue)) {
    const queue: SplitPendingQueueItem[] = [];
    for (const raw of candidate.queue.slice(0, MAX_PENDING_QUEUE)) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (!isWidgetSessionId(item.id)) continue;
      if (!isWidgetSessionId(item.conversationId)) continue;
      if (
        typeof item.text !== 'string' ||
        item.text.length === 0 ||
        item.text.length > MAX_PENDING_TEXT
      ) {
        continue;
      }
      let tabs: SplitPendingQueueItem['tabs'];
      if (Array.isArray(item.tabs)) {
        const normalizedTabs: NonNullable<SplitPendingQueueItem['tabs']> = [];
        for (const rawTab of item.tabs.slice(0, MAX_PENDING_TABS)) {
          if (!rawTab || typeof rawTab !== 'object') continue;
          const tab = rawTab as Record<string, unknown>;
          if (!isFiniteNumber(tab.id)) continue;
          normalizedTabs.push({
            id: tab.id,
            ...(isFiniteNumber(tab.windowId) ? { windowId: tab.windowId } : {}),
            ...(typeof tab.title === 'string' ? { title: tab.title.slice(0, 300) } : {}),
            ...(typeof tab.url === 'string' ? { url: tab.url.slice(0, 2000) } : {}),
          });
        }
        if (normalizedTabs.length > 0) tabs = normalizedTabs;
      }
      queue.push({
        id: item.id,
        conversationId: item.conversationId,
        text: item.text,
        ...(tabs ? { tabs } : {}),
      });
    }
    if (queue.length > 0) out.queue = queue;
  }
  return out.homeDraft || out.queue ? out : undefined;
}

export class WidgetSplitController {
  private readonly handoffs = new Map<string, HandoffRecord>();
  private readonly handoffByChat = new Map<number, string>();
  private readonly handoffByPage = new Map<number, string>();
  /** 会话 → 存活/已交接的主界面：跨承载标签互斥，防止同会话重复展开 */
  private readonly handoffByConversation = new Map<string, string>();
  private readonly pendingClaims = new Map<string, Promise<HandoffRecord | null>>();
  private readonly inFlightExpand = new Map<number, Promise<SplitWidgetExpandResult>>();
  private readonly inFlightByConversation = new Map<string, Promise<SplitWidgetExpandResult>>();
  private readonly now: () => number;
  private readonly issueId: () => string;
  private readonly handoffTimeoutMs: number;

  constructor(private readonly options: WidgetSplitOptions) {
    this.now = options.now ?? Date.now;
    this.issueId = options.issueId ?? (() => crypto.randomUUID());
    this.handoffTimeoutMs = options.handoffTimeoutMs ?? DEFAULT_HANDOFF_TIMEOUT;
  }

  getCapability(): SplitViewCapability {
    return this.options.splitView.capability();
  }

  /** 该聊天标签是否正承载有效交接（主界面不得再创建第二个配对） */
  hasActiveHandoffForChatTab(chatTabId: number): boolean {
    const id = this.handoffByChat.get(chatTabId);
    const record = id ? this.handoffs.get(id) : undefined;
    return record !== undefined && (record.phase === 'pending' || record.phase === 'ready');
  }

  /** 该会话是否已有存活的已交接主界面（供新标签跟随等共用检查） */
  async hasLiveMainForConversation(conversationId: string): Promise<boolean> {
    const record = await this.resolveLiveConversationHandoff(conversationId);
    return record !== null;
  }

  /** 从内嵌浮窗展开到分屏主界面；并发/重复点击共享同一次展开。 */
  async expand(params: WidgetSplitExpandParams): Promise<SplitWidgetExpandResult> {
    const capability = this.getCapability();
    if (!capability.supported) return { status: 'unsupported', capability };

    const pageTabId = await this.resolvePageTab({
      token: params.token,
      senderTabId: params.senderTabId,
    });
    if (pageTabId === null) {
      return { status: 'untrustedWindow', capability, detail: 'untrusted-tab' };
    }
    const conversationId = normalizeConversationId(params.conversationId ?? null);
    if (conversationId === undefined) {
      return { status: 'failed', capability, detail: 'invalid-conversation' };
    }

    const existing = this.inFlightExpand.get(pageTabId);
    if (existing) return existing;

    // 会话级互斥：即使来自另一承载标签，只要该会话已有存活主界面，只定位不重复配对。
    if (conversationId !== null) {
      const conversationRecord = await this.resolveLiveConversationHandoff(conversationId);
      if (conversationRecord) {
        await this.focusChatTab(conversationRecord);
        return {
          status: 'handedOff',
          capability,
          pair: conversationRecord.pair,
          canExit: conversationRecord.canExit,
        };
      }
      const conversationInFlight = this.inFlightByConversation.get(conversationId);
      if (conversationInFlight) {
        const shared = await conversationInFlight;
        if (shared.status === 'handedOff' && shared.pair) {
          await this.focusPair(shared.pair.windowId, shared.pair.chatTabId);
        }
        return shared;
      }
    }

    // 同一网页已有已成功交接的主界面：不重复配对，只定位并报告已展开。
    const activeHandoff = this.getHandoffByPage(pageTabId);
    if (activeHandoff) {
      if (await this.focusChatTab(activeHandoff)) {
        return {
          status: 'handedOff',
          capability,
          pair: activeHandoff.pair,
          canExit: activeHandoff.canExit,
        };
      }
      await this.dropHandoff(activeHandoff);
    }

    const task = this.doExpand({
      capability,
      pageTabId,
      conversationId,
      senderWindowId: params.senderWindowId,
      pendingInput: normalizePendingInput(params.pendingInput),
    }).finally(() => {
      this.inFlightExpand.delete(pageTabId);
    });
    this.inFlightExpand.set(pageTabId, task);
    if (conversationId !== null) {
      this.inFlightByConversation.set(conversationId, task);
      void task.finally(() => {
        if (this.inFlightByConversation.get(conversationId) === task) {
          this.inFlightByConversation.delete(conversationId);
        }
      });
    }
    return task;
  }

  private async doExpand(args: {
    capability: SplitViewCapability;
    pageTabId: number;
    conversationId: string | null;
    senderWindowId?: number;
    pendingInput?: SplitPendingInput;
  }): Promise<SplitWidgetExpandResult> {
    const handoffId = this.issueId();
    let resolvePending: (record: HandoffRecord | null) => void = () => {};
    const pending = new Promise<HandoffRecord | null>((resolve) => {
      resolvePending = resolve;
    });
    this.pendingClaims.set(handoffId, pending);
    let pendingSettled = false;
    const finishPending = (record: HandoffRecord | null): void => {
      if (pendingSettled) return;
      pendingSettled = true;
      this.pendingClaims.delete(handoffId);
      resolvePending(record);
    };

    try {
      const pageTab = await this.options.adapter.tabs.get(args.pageTabId).catch(() => null);
      if (!pageTab || pageTab.id === undefined) {
        finishPending(null);
        return { status: 'missing', capability: args.capability };
      }
      if (
        args.senderWindowId !== undefined &&
        pageTab.windowId !== args.senderWindowId
      ) {
        finishPending(null);
        return {
          status: 'untrustedWindow',
          capability: args.capability,
          detail: 'untrusted-window',
        };
      }
      if (!isOperablePageUrl(pageTab.url)) {
        finishPending(null);
        return { status: 'restricted', capability: args.capability };
      }

      const openResult = await this.options.splitView.openForWidgetPage(args.pageTabId, {
        trustedWindowId: args.senderWindowId,
        handoffId,
      });
      if (
        (openResult.status !== 'created' && openResult.status !== 'paired') ||
        !openResult.pair
      ) {
        finishPending(null);
        return {
          status: openResult.status as SplitWidgetExpandStatus,
          capability: openResult.capability,
          ...(openResult.pair ? { pair: openResult.pair } : {}),
          ...(openResult.canExit !== undefined ? { canExit: openResult.canExit } : {}),
          ...(openResult.detail ? { detail: openResult.detail } : {}),
        };
      }

      const pair = openResult.pair;
      const canExit = openResult.canExit === true;
      const recordInfo = this.options.splitView.getRecord(pair);
      const createdChatTab = recordInfo?.createdChatTab === true;

      // 复用已存在的聊天标签时，通过导航到带交接参数的同一扩展页触发认领；
      // 不新建第二个聊天标签，也不重复配对。
      if (openResult.status === 'paired') {
        const chatTab = await this.options.adapter.tabs.get(pair.chatTabId).catch(() => null);
        const handoffQuery = `handoff=${encodeURIComponent(handoffId)}`;
        if (
          chatTab?.id !== undefined &&
          typeof chatTab.url === 'string' &&
          !chatTab.url.includes(handoffQuery)
        ) {
          const target = `${extensionUrl('sidepanel.html?split=1')}&${handoffQuery}`;
          await this.options.adapter.tabs.update(pair.chatTabId, { url: target }).catch(() => {});
        }
      }

      const pageTarget: PageTargetBinding = {
        windowId: pair.windowId,
        tabId: pair.pageTabId,
        url: pageTab.url as string,
        ...(pageTab.title ? { title: pageTab.title } : {}),
        boundAt: this.now(),
      };
      const record: HandoffRecord = {
        handoffId,
        conversationId: args.conversationId,
        currentConversationId: args.conversationId,
        pageTabId: pair.pageTabId,
        chatTabId: pair.chatTabId,
        windowId: pair.windowId,
        pair,
        pageTarget,
        canExit,
        createdChatTab,
        phase: 'pending',
        createdAt: this.now(),
        settled: false,
        ...(args.pendingInput ? { pendingInput: args.pendingInput } : {}),
      };
      this.handoffs.set(handoffId, record);
      this.handoffByChat.set(pair.chatTabId, handoffId);
      this.handoffByPage.set(pair.pageTabId, handoffId);
      finishPending(record);

      const ready = new Promise<boolean>((resolve) => {
        record.resolveReady = (ok) => resolve(ok);
      });
      record.timer = setTimeout(() => {
        this.settleRecord(record, false, 'timeout');
      }, this.handoffTimeoutMs);
      const ok = await ready;
      if (!ok) {
        await this.releaseFailedHandoff(record);
        return {
          status: 'failed',
          capability: args.capability,
          detail: 'handoff-failed',
        };
      }
      return {
        status: 'handedOff',
        capability: args.capability,
        pair,
        canExit,
      };
    } catch (err) {
      finishPending(null);
      return {
        status: 'failed',
        capability: args.capability,
        detail: err instanceof Error ? err.message : 'expand-failed',
      };
    }
  }

  /** 主界面认领交接；首次返回 ok，已消费后的刷新只返回恢复态（不重放目标/接管）。 */
  async claimHandoff(params: WidgetSplitClaimParams): Promise<SplitHandoffClaimResult> {
    const handoffId = params.handoffId;
    if (handoffId !== undefined) {
      if (!isWidgetSessionId(handoffId)) return { status: 'missing', detail: 'invalid-handoff' };
      const pending = this.pendingClaims.get(handoffId);
      if (pending) {
        const resolved = await pending;
        if (!resolved) return { status: 'missing', detail: 'handoff-not-created' };
      }
      const record = this.handoffs.get(handoffId);
      if (!record) return { status: 'missing', detail: 'not-found' };
      if (params.senderTabId === undefined || params.senderTabId !== record.chatTabId) {
        return { status: 'untrusted', detail: 'chat-tab-mismatch' };
      }
      return this.buildClaimResult(record);
    }

    // 清理地址栏 handoff 参数后的刷新：仅按发送聊天标签恢复已消费交接。
    if (params.senderTabId === undefined) return { status: 'missing', detail: 'invalid-handoff' };
    const byChat = this.handoffByChat.get(params.senderTabId);
    const record = byChat ? this.handoffs.get(byChat) : undefined;
    if (!record) return { status: 'missing', detail: 'not-found' };
    if (record.phase !== 'ready') return { status: 'missing', detail: 'not-ready' };
    return this.buildClaimResult(record);
  }

  private async buildClaimResult(record: HandoffRecord): Promise<SplitHandoffClaimResult> {
    const live = await this.options.splitView.verifyLivePair(record.pair, record.windowId);
    if (!live) {
      if (record.phase === 'ready') await this.dropHandoff(record);
      return { status: 'expired', detail: 'pair-stale' };
    }
    const canExit = record.canExit && this.options.splitView.getRecord(record.pair) !== null;
    const handoff: SplitHandoffInfo = {
      handoffId: record.handoffId,
      conversationId: record.conversationId,
      currentConversationId: record.currentConversationId,
      pageTarget: record.pageTarget,
      pair: record.pair,
      canExit,
    };
    return record.phase === 'ready'
      ? { status: 'restored', handoff }
      : { status: 'ok', handoff };
  }

  /**
   * 主界面确认交接：在后台同一临界区核验未过期、实时配对、会话一致，
   * 等原网页确认收起、并由后台宿主原子移交控制权后才算成功。
   */
  async confirmHandoff(params: WidgetSplitConfirmParams): Promise<WidgetSplitConfirmResult> {
    const handoffId = params.handoffId;
    if (!isWidgetSessionId(handoffId)) return { ok: false, detail: 'invalid-handoff' };
    const record = this.handoffs.get(handoffId);
    if (!record) return { ok: false, detail: 'not-found' };
    if (record.phase !== 'pending' || record.settled) {
      return { ok: false, detail: 'handoff-not-pending' };
    }
    if (params.senderTabId === undefined || params.senderTabId !== record.chatTabId) {
      return { ok: false, detail: 'chat-tab-mismatch' };
    }
    if (params.trustedWindowId === undefined || params.trustedWindowId !== record.windowId) {
      return { ok: false, detail: 'untrusted-window' };
    }
    if (params.ok === false) {
      this.settleRecord(record, false, 'declined');
      return { ok: false, detail: 'handoff-declined' };
    }
    const conversation =
      params.conversationId === undefined
        ? record.conversationId
        : normalizeConversationId(params.conversationId);
    if (conversation === undefined || conversation !== record.conversationId) {
      return { ok: false, detail: 'conversation-mismatch' };
    }
    // 等待期间若被解除分屏/标签变化，确认必须失败且原控制器保持不变。
    if (!(await this.options.splitView.verifyLivePair(record.pair, record.windowId))) {
      return { ok: false, detail: 'pair-stale' };
    }
    const pageTab = await this.options.adapter.tabs.get(record.pageTabId).catch(() => null);
    if (!pageTab || !isOperablePageUrl(pageTab.url)) {
      return { ok: false, detail: 'page-restricted' };
    }

    const previousSession = await this.options.store.get(record.pageTabId).catch(() => null);
    const closeError = await this.closePagePanelForHandoff(record);
    if (closeError) return { ok: false, detail: closeError };

    if (this.options.transferControl && record.conversationId !== null) {
      let transferred: WidgetSplitControlTransferResult;
      try {
        transferred = await this.options.transferControl({
          conversationId: record.conversationId,
          chatTabId: record.chatTabId,
          windowId: record.windowId,
        });
      } catch {
        transferred = { ok: false, detail: 'control-transfer-failed' };
      }
      if (!transferred.ok) {
        await this.rollbackPagePanelBeforeHandoff(record, previousSession);
        return { ok: false, detail: transferred.detail ?? 'control-transfer-failed' };
      }
    }

    record.phase = 'ready';
    this.indexReadyConversations(record);
    this.settleRecord(record, true);
    return { ok: true };
  }

  private async closePagePanelForHandoff(record: HandoffRecord): Promise<string | null> {
    const previous = await this.options.store.get(record.pageTabId).catch(() => null);
    let updated: WidgetTabSessionRecord;
    try {
      updated = await this.options.store.patch(record.pageTabId, {
        open: false,
        conversationId: record.currentConversationId,
      });
    } catch {
      return 'page-session-failed';
    }
    const closed = await this.options.store
      .closeOtherOpenTabs(record.pageTabId, record.currentConversationId ?? '')
      .catch(() => []);
    for (const other of closed) {
      void Promise.resolve(this.options.notifyTab(other.tabId, toSnapshot(other), { reload: true })).catch(
        () => undefined,
      );
    }
    let applied = false;
    try {
      applied = (await this.options.notifyTab(record.pageTabId, toSnapshot(updated), {
        reload: true,
      })) === true;
    } catch {
      applied = false;
    }
    if (!applied) {
      await this.rollbackPagePanelBeforeHandoff(record, previous);
      return 'page-sync-failed';
    }
    return null;
  }

  private async rollbackPagePanelBeforeHandoff(
    record: HandoffRecord,
    previous: WidgetTabSessionRecord | null,
  ): Promise<void> {
    try {
      const restored = await this.options.store.patch(record.pageTabId, {
        open: previous?.open ?? true,
        conversationId: previous?.conversationId ?? record.currentConversationId,
      });
      await Promise.resolve(
        this.options.notifyTab(record.pageTabId, toSnapshot(restored), { reload: true }),
      ).catch(() => false);
    } catch {
      // 回滚失败时原浮窗仍保有视图；不进一步关闭标签。
    }
  }

  /** 主界面切换会话：仅更新展示会话，不改原交接会话/页面目标；严格校验发送方。 */
  async syncSelection(params: WidgetSplitSelectionParams): Promise<boolean> {
    const handoffId = params.handoffId;
    if (!isWidgetSessionId(handoffId)) return false;
    const record = this.handoffs.get(handoffId);
    if (!record || record.phase !== 'ready') return false;
    if (params.senderTabId === undefined || params.senderTabId !== record.chatTabId) {
      return false;
    }
    if (params.trustedWindowId === undefined || params.trustedWindowId !== record.windowId) {
      return false;
    }
    const conversationId = normalizeConversationId(params.conversationId ?? null);
    if (conversationId === undefined) return false;
    if (!(await this.options.splitView.verifyLivePair(record.pair, record.windowId))) {
      await this.dropHandoff(record);
      return false;
    }
    if (!this.options.splitView.getRecord(record.pair)) return false;
    const previousConversation = record.currentConversationId;
    record.currentConversationId = conversationId;
    this.reindexConversation(record, previousConversation);
    try {
      await this.options.store.patch(record.pageTabId, { conversationId });
      return true;
    } catch {
      record.currentConversationId = previousConversation;
      this.reindexConversation(record, conversationId);
      return false;
    }
  }

  /** 主界面一次性取走交接临时输入（首页草稿/排队消息）；只允许当前交接聊天标签取一次。 */
  async takePendingInput(
    params: WidgetSplitTakeInputParams,
  ): Promise<SplitPendingInput | null> {
    const handoffId = params.handoffId;
    if (!isWidgetSessionId(handoffId)) return null;
    const record = this.handoffs.get(handoffId);
    if (!record || record.phase !== 'ready') return null;
    if (params.senderTabId === undefined || params.senderTabId !== record.chatTabId) return null;
    if (params.trustedWindowId === undefined || params.trustedWindowId !== record.windowId) {
      return null;
    }
    const input = record.pendingInput ?? null;
    record.pendingInput = undefined;
    return input;
  }

  /** 主界面显式返回悬浮聊天：先确认原网页浮窗可展示，再解除配对/关闭聊天标签。 */
  async returnToWidget(
    params: WidgetSplitReturnParams,
    trustedWindowId?: number,
  ): Promise<SplitReturnResult> {
    const capability = this.getCapability();
    if (!capability.supported) return { status: 'unsupported', capability };

    const pair = normalizePair(params.pair);
    if (!pair) return { status: 'unproven', capability, detail: 'invalid-pair' };
    const effectiveWindowId = params.trustedWindowId ?? trustedWindowId;
    if (effectiveWindowId === undefined || pair.windowId !== effectiveWindowId) {
      return { status: 'unproven', capability, detail: 'untrusted-window' };
    }
    if (params.senderTabId === undefined || params.senderTabId !== pair.chatTabId) {
      return { status: 'unproven', capability, detail: 'not-sender' };
    }
    const splitRecord = this.options.splitView.getRecord(pair);
    if (!splitRecord) {
      return { status: 'unproven', capability, detail: 'not-recorded' };
    }
    const handoff = this.findHandoffByPair(pair);
    if (handoff && handoff.phase !== 'ready') {
      return { status: 'unproven', capability, detail: 'handoff-pending' };
    }
    const conversationId = normalizeConversationId(params.conversationId ?? null);
    if (conversationId === undefined) {
      return { status: 'failed', capability, detail: 'invalid-conversation' };
    }
    if (!(await this.options.splitView.verifyLivePair(pair, effectiveWindowId))) {
      return { status: 'unproven', capability, detail: 'pair-stale' };
    }

    // 返回前核验原网页仍可展示浮窗：可操作页、配置允许、content script 可接收。
    const pageTab = await this.options.adapter.tabs.get(pair.pageTabId).catch(() => null);
    if (!pageTab || pageTab.id !== pair.pageTabId || pageTab.windowId !== pair.windowId) {
      return { status: 'failed', capability, detail: 'page-missing' };
    }
    if (!isOperablePageUrl(pageTab.url)) {
      return { status: 'failed', capability, detail: 'page-restricted' };
    }
    if (this.options.getSettings) {
      try {
        const settings = await this.options.getSettings();
        if (settings) {
          const hostname = new URL(pageTab.url as string).hostname;
          if (!hostname || !shouldMount(settings, hostname)) {
            return { status: 'failed', capability, detail: 'widget-unavailable' };
          }
        }
      } catch {
        return { status: 'failed', capability, detail: 'widget-settings-failed' };
      }
    }
    if (this.options.canDisplayTab) {
      try {
        if (!(await this.options.canDisplayTab(pair.pageTabId))) {
          return { status: 'failed', capability, detail: 'content-unavailable' };
        }
      } catch {
        return { status: 'failed', capability, detail: 'content-unavailable' };
      }
    }

    const previous = await this.options.store.get(pair.pageTabId).catch(() => null);
    let updated: WidgetTabSessionRecord;
    try {
      updated = await this.options.store.patch(pair.pageTabId, {
        open: true,
        conversationId,
      });
    } catch {
      return { status: 'failed', capability, detail: 'page-session-failed' };
    }
    let applied = false;
    try {
      applied = (await this.options.notifyTab(pair.pageTabId, toSnapshot(updated), {
        reload: true,
      })) === true;
    } catch {
      applied = false;
    }
    if (!applied) {
      await this.rollbackPagePanelForReturn(pair.pageTabId, previous, conversationId);
      return { status: 'failed', capability, detail: 'widget-sync-failed' };
    }

    const released = await this.options.splitView.exitPair(pair, effectiveWindowId);
    if (released.status !== 'released') {
      await this.rollbackPagePanelForReturn(pair.pageTabId, previous, conversationId);
      const status =
        released.status === 'unproven'
          ? 'unproven'
          : released.status === 'unsupported'
            ? 'unsupported'
            : 'failed';
      return { status, capability, ...(released.detail ? { detail: released.detail } : {}) };
    }

    const identity: ChatTabIdentity = {
      ...(handoff ? { handoffId: handoff.handoffId } : {}),
      chatTabId: pair.chatTabId,
      pageTabId: pair.pageTabId,
      windowId: pair.windowId,
      pair,
      createdChatTab: splitRecord.createdChatTab,
    };
    if (handoff) this.clearHandoff(handoff);
    const closedOthers = await this.options.store
      .closeOtherOpenTabs(pair.pageTabId, conversationId ?? '')
      .catch(() => []);
    for (const other of closedOthers) {
      void Promise.resolve(this.options.notifyTab(other.tabId, toSnapshot(other), { reload: true })).catch(
        () => undefined,
      );
    }
    await this.focusPageTab(pair.pageTabId, pair.windowId);
    await this.closeCreatedChatTabValidated(identity);
    return { status: 'returned', capability };
  }

  private async rollbackPagePanelForReturn(
    pageTabId: number,
    previous: WidgetTabSessionRecord | null,
    _conversationId: string | null,
  ): Promise<void> {
    try {
      const restored = await this.options.store.patch(pageTabId, {
        open: previous?.open ?? false,
        conversationId: previous?.conversationId ?? null,
      });
      await Promise.resolve(
        this.options.notifyTab(pageTabId, toSnapshot(restored), { reload: true }),
      ).catch(() => false);
    } catch {
      // 最坏情况下原页面仍只留球；主界面与配对未被解除。
    }
  }

  /**
   * 原网页悬浮球打开前判定：主界面仍存活（含同会话的其他承载标签）则只聚焦聊天标签，
   * 否则打开浮窗。重复点击只做幂等聚焦或返回同一会话记录，不创建新配对或运行。
   */
  async handleOpenIntent(
    params: WidgetSplitExpandParams,
    trustedWindowId?: number,
  ): Promise<WidgetOpenIntentResponse> {
    const pageTabId = await this.resolvePageTab({
      token: params.token,
      senderTabId: params.senderTabId,
    });
    if (pageTabId === null) return { error: '缺少可核实的标签标识' };
    const session = await this.options.store.get(pageTabId).catch(() => null);
    if (session?.conversationId) {
      const conversationRecord = await this.resolveLiveConversationHandoff(
        session.conversationId,
      );
      if (conversationRecord) {
        await this.focusChatTab(conversationRecord);
        return { action: 'focus-main' };
      }
    }
    const pair = await this.options.splitView.locateChatTab(pageTabId, trustedWindowId);
    if (pair) return { action: 'focus-main' };

    // 配对已失效（直接关闭聊天标签/浏览器解除分屏）：清理残留记录并回到浮窗。
    const stale = this.getHandoffByPage(pageTabId);
    if (stale) await this.dropHandoff(stale);
    const latest = await this.options.store.get(pageTabId).catch(() => null);
    return {
      action: 'open',
      ...(latest ? { session: toSnapshot(latest) } : {}),
    };
  }

  /** 标签关闭时清理本进程的记录；不停止运行、不取消/批准任何请求。 */
  handleTabRemoved(tabId: number): void {
    this.options.splitView.handleTabRemoved(tabId);
    for (const record of [...this.handoffs.values()]) {
      if (record.chatTabId === tabId || record.pageTabId === tabId) {
        this.settleRecord(record, false, 'tab-removed');
        this.clearHandoff(record);
      }
    }
  }

  private async resolvePageTab(args: {
    token?: string;
    senderTabId?: number;
  }): Promise<number | null> {
    if (typeof args.token === 'string' && args.token.length > 0) {
      if (!isWidgetSessionId(args.token)) return null;
      const record = await this.options.store.findByToken(args.token);
      if (!record) return null;
      if (args.senderTabId !== undefined && args.senderTabId !== record.tabId) return null;
      return record.tabId;
    }
    if (isFiniteNumber(args.senderTabId)) return args.senderTabId;
    return null;
  }

  private getHandoffByPage(pageTabId: number): HandoffRecord | undefined {
    const id = this.handoffByPage.get(pageTabId);
    return id ? this.handoffs.get(id) : undefined;
  }

  private async resolveLiveConversationHandoff(
    conversationId: string,
  ): Promise<HandoffRecord | null> {
    const id = this.handoffByConversation.get(conversationId);
    if (!id) return null;
    const record = this.handoffs.get(id);
    if (!record || record.phase !== 'ready') {
      this.handoffByConversation.delete(conversationId);
      return null;
    }
    const live = await this.options.splitView.verifyLivePair(record.pair, record.windowId);
    if (!live) {
      await this.dropHandoff(record);
      return null;
    }
    return record;
  }

  private async focusChatTab(record: HandoffRecord): Promise<boolean> {
    const live = await this.options.splitView.verifyLivePair(record.pair, record.windowId);
    if (!live) {
      await this.dropHandoff(record);
      return false;
    }
    await this.focusPair(record.windowId, record.chatTabId);
    return true;
  }

  private async focusPair(windowId: number, chatTabId: number): Promise<void> {
    await this.options.adapter.tabs.update(chatTabId, { active: true }).catch(() => undefined);
    await this.options.adapter.windows.update(windowId, { focused: true }).catch(() => undefined);
  }

  private findHandoffByPair(pair: SplitViewPair): HandoffRecord | undefined {
    const id = this.handoffByChat.get(pair.chatTabId);
    const record = id ? this.handoffs.get(id) : undefined;
    if (
      record &&
      record.pageTabId === pair.pageTabId &&
      record.windowId === pair.windowId &&
      record.pair.splitViewId === pair.splitViewId
    ) {
      return record;
    }
    return undefined;
  }

  private indexReadyConversations(record: HandoffRecord): void {
    if (record.conversationId) {
      this.handoffByConversation.set(record.conversationId, record.handoffId);
    }
    if (
      record.currentConversationId &&
      record.currentConversationId !== record.conversationId
    ) {
      this.handoffByConversation.set(record.currentConversationId, record.handoffId);
    }
  }

  private reindexConversation(
    record: HandoffRecord,
    previousConversation: string | null,
  ): void {
    if (
      previousConversation &&
      previousConversation !== record.conversationId &&
      this.handoffByConversation.get(previousConversation) === record.handoffId
    ) {
      this.handoffByConversation.delete(previousConversation);
    }
    if (previousConversation && previousConversation === record.conversationId) {
      // 原交接会话索引保持不变
    }
    this.indexReadyConversations(record);
  }

  private unindexConversations(record: HandoffRecord): void {
    for (const [conversation, id] of [...this.handoffByConversation.entries()]) {
      if (id === record.handoffId) this.handoffByConversation.delete(conversation);
    }
  }

  private settleRecord(record: HandoffRecord, ok: boolean, detail?: string): void {
    if (record.settled) return;
    record.settled = true;
    if (record.timer) {
      clearTimeout(record.timer);
      record.timer = undefined;
    }
    const resolve = record.resolveReady;
    record.resolveReady = undefined;
    resolve?.(ok, detail);
  }

  private clearHandoff(record: HandoffRecord): void {
    this.settleRecord(record, false, 'cleared');
    this.handoffs.delete(record.handoffId);
    this.pendingClaims.delete(record.handoffId);
    if (this.handoffByChat.get(record.chatTabId) === record.handoffId) {
      this.handoffByChat.delete(record.chatTabId);
    }
    if (this.handoffByPage.get(record.pageTabId) === record.handoffId) {
      this.handoffByPage.delete(record.pageTabId);
    }
    this.unindexConversations(record);
  }

  private async dropHandoff(record: HandoffRecord): Promise<void> {
    const identity: ChatTabIdentity = {
      handoffId: record.handoffId,
      chatTabId: record.chatTabId,
      pageTabId: record.pageTabId,
      windowId: record.windowId,
      pair: record.pair,
      createdChatTab: record.createdChatTab,
    };
    this.clearHandoff(record);
    await this.closeCreatedChatTabValidated(identity);
  }

  private async releaseFailedHandoff(record: HandoffRecord): Promise<void> {
    if (record.failedHandled) return;
    record.failedHandled = true;
    const identity: ChatTabIdentity = {
      handoffId: record.handoffId,
      chatTabId: record.chatTabId,
      pageTabId: record.pageTabId,
      windowId: record.windowId,
      pair: record.pair,
      createdChatTab: record.createdChatTab,
    };
    this.clearHandoff(record);
    if (!record.canExit) return;
    const released = await this.options.splitView.exitPair(record.pair, record.windowId);
    if (released.status === 'released') {
      await this.closeCreatedChatTabValidated(identity);
    }
  }

  /**
   * 只有实时核验仍为本扩展分屏聊天页、仍与原窗口/原配对身份一致且未被用户
   * 移作他用时才自动关闭；否则仅清理后台记录，绝不关闭可能承载用户内容的标签。
   */
  private async closeCreatedChatTabValidated(identity: ChatTabIdentity): Promise<boolean> {
    if (!identity.createdChatTab) return false;
    const tab = await this.options.adapter.tabs.get(identity.chatTabId).catch(() => null);
    if (!tab || tab.id !== identity.chatTabId) return false;
    if (tab.windowId !== identity.windowId) return false;
    if (typeof tab.url !== 'string') return false;
    if (!tab.url.startsWith(extensionUrl('sidepanel.html?split=1'))) return false;
    if (
      isFiniteNumber(tab.splitViewId) &&
      tab.splitViewId !== -1 &&
      tab.splitViewId !== identity.pair.splitViewId
    ) {
      return false;
    }
    const pageTab = await this.options.adapter.tabs.get(identity.pageTabId).catch(() => null);
    if (!pageTab || pageTab.windowId !== identity.windowId) return false;
    const boundId = this.handoffByChat.get(identity.chatTabId);
    if (boundId && boundId !== identity.handoffId) return false;
    await this.options.adapter.tabs.remove(identity.chatTabId).catch(() => undefined);
    return true;
  }

  private async focusPageTab(pageTabId: number, windowId: number): Promise<void> {
    await this.options.adapter.tabs.update(pageTabId, { active: true }).catch(() => undefined);
    await this.options.adapter.windows.update(windowId, { focused: true }).catch(() => undefined);
  }
}

/** 已记录配对信息在测试/协调器中的只读视图。 */
export type { SplitViewRecordInfo };

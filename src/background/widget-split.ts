/**
 * 浮窗 ↔ 原生分屏主界面的往返协调（#450）。
 *
 * - 展开：由内嵌浮窗用户显式触发，后台按标签令牌/发送标签核验原网页，
 *   复用 SplitView 创建或复用配对，并等待主界面认领会话、取得操作端后才算成功；
 *   任何一步失败都保留原浮窗（不切换会话、不中断运行、不自动批准）。
 * - 定位：原网页悬浮球在主界面仍存活时只聚焦聊天标签，重复点击幂等。
 * - 返回：主界面显式返回时才解除可证明由本次创建的配对，并在原网页标签上
 *   以当前选中的会话重新展开浮窗；不关闭用户网页，不自动取消/批准请求。
 * - 主界面直接关闭或浏览器解除分屏只留下悬浮球；点球再打开同一会话。
 */

import type { IBrowserAdapter } from '@/adapters/types';
import { extensionUrl } from '@/shared/extension-url';
import { isOperablePageUrl } from '@/shared/page-target';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitHandoffClaimResult,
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

interface HandoffRecord {
  handoffId: string;
  conversationId: string | null;
  pageTabId: number;
  chatTabId: number;
  windowId: number;
  pair: SplitViewPair;
  pageTarget: PageTargetBinding;
  canExit: boolean;
  createdChatTab: boolean;
  createdAt: number;
  resolveReady?: (ok: boolean) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface WidgetSplitOptions {
  splitView: SplitView;
  store: WidgetTabSessionStore;
  adapter: SplitWidgetAdapter;
  /** 通知某标签的 content script 同步展示状态（仅会话 ID/开合/令牌） */
  notifyTab: (
    tabId: number,
    session: WidgetTabSessionSnapshot,
    options?: { reload?: boolean },
  ) => void;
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
}

export interface WidgetSplitClaimParams {
  handoffId?: string;
  senderTabId?: number;
}

export interface WidgetSplitConfirmParams {
  handoffId?: string;
  senderTabId?: number;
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
}

export interface WidgetSplitSelectionParams {
  handoffId?: string;
  conversationId?: string | null;
  senderTabId?: number;
}

const DEFAULT_HANDOFF_TIMEOUT = 8000;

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

export class WidgetSplitController {
  private readonly handoffs = new Map<string, HandoffRecord>();
  private readonly handoffByChat = new Map<number, string>();
  private readonly handoffByPage = new Map<number, string>();
  private readonly pendingClaims = new Map<string, Promise<HandoffRecord | null>>();
  private readonly inFlightExpand = new Map<number, Promise<SplitWidgetExpandResult>>();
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

    // 同一网页已有已成功交接的主界面：不重复配对，只定位并报告已展开。
    const activeHandoff = this.getHandoffByPage(pageTabId);
    if (activeHandoff) {
      const focused = await this.options.splitView.locateChatTab(
        pageTabId,
        params.senderWindowId,
      );
      if (focused) {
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
    }).finally(() => {
      this.inFlightExpand.delete(pageTabId);
    });
    this.inFlightExpand.set(pageTabId, task);
    return task;
  }

  private async doExpand(args: {
    capability: SplitViewCapability;
    pageTabId: number;
    conversationId: string | null;
    senderWindowId?: number;
  }): Promise<SplitWidgetExpandResult> {
    const handoffId = this.issueId();
    let resolvePending: (record: HandoffRecord | null) => void = () => {};
    const pending = new Promise<HandoffRecord | null>((resolve) => {
      resolvePending = resolve;
    });
    this.pendingClaims.set(handoffId, pending);

    try {
      const pageTab = await this.options.adapter.tabs.get(args.pageTabId).catch(() => null);
      if (!pageTab || pageTab.id === undefined) {
        resolvePending(null);
        return { status: 'missing', capability: args.capability };
      }
      if (
        args.senderWindowId !== undefined &&
        pageTab.windowId !== args.senderWindowId
      ) {
        resolvePending(null);
        return {
          status: 'untrustedWindow',
          capability: args.capability,
          detail: 'untrusted-window',
        };
      }
      if (!isOperablePageUrl(pageTab.url)) {
        resolvePending(null);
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
        resolvePending(null);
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
        pageTabId: pair.pageTabId,
        chatTabId: pair.chatTabId,
        windowId: pair.windowId,
        pair,
        pageTarget,
        canExit,
        createdChatTab,
        createdAt: this.now(),
      };
      this.handoffs.set(handoffId, record);
      this.handoffByChat.set(pair.chatTabId, handoffId);
      this.handoffByPage.set(pair.pageTabId, handoffId);
      resolvePending(record);

      const ready = new Promise<boolean>((resolve) => {
        record.resolveReady = resolve;
      });
      record.timer = setTimeout(() => {
        record.resolveReady?.(false);
      }, this.handoffTimeoutMs);
      const ok = await ready;
      if (record.timer) clearTimeout(record.timer);
      if (!ok) {
        await this.releaseFailedHandoff(record);
        return {
          status: 'failed',
          capability: args.capability,
          detail: 'handoff-failed',
        };
      }

      // 交接成功：原网页只留悬浮球，会话 ID 保留在标签记录供直接关闭后恢复。
      const updated = await this.options.store.patch(record.pageTabId, {
        open: false,
        conversationId: record.conversationId,
      });
      // 交接成功后同一会话的其他浮窗也一并收起，保证同一时刻只有一个界面入口。
      const closed = await this.options.store.closeOtherOpenTabs(
        record.pageTabId,
        record.conversationId ?? '',
      );
      for (const other of closed) {
        this.options.notifyTab(other.tabId, toSnapshot(other), { reload: true });
      }
      this.options.notifyTab(record.pageTabId, toSnapshot(updated), { reload: true });
      return {
        status: 'handedOff',
        capability: args.capability,
        pair,
        canExit,
      };
    } catch (err) {
      this.pendingClaims.delete(handoffId);
      resolvePending(null);
      return {
        status: 'failed',
        capability: args.capability,
        detail: err instanceof Error ? err.message : 'expand-failed',
      };
    }
  }

  /** 主界面认领交接；返回会话与原网页目标，供主界面显式采用。 */
  async claimHandoff(params: WidgetSplitClaimParams): Promise<SplitHandoffClaimResult> {
    const handoffId = params.handoffId;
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
    return {
      status: 'ok',
      handoff: {
        handoffId: record.handoffId,
        conversationId: record.conversationId,
        pageTarget: record.pageTarget,
        pair: record.pair,
        canExit: record.canExit,
      },
    };
  }

  /** 主界面在会话/目标/操作端都就绪后确认交接；失败则回退保留原浮窗。 */
  confirmHandoff(params: WidgetSplitConfirmParams): WidgetSplitConfirmResult {
    const handoffId = params.handoffId;
    if (!isWidgetSessionId(handoffId)) return { ok: false, detail: 'invalid-handoff' };
    const record = this.handoffs.get(handoffId);
    if (!record) return { ok: false, detail: 'not-found' };
    if (params.senderTabId === undefined || params.senderTabId !== record.chatTabId) {
      return { ok: false, detail: 'chat-tab-mismatch' };
    }
    const conversation = normalizeConversationId(params.conversationId ?? record.conversationId);
    if (conversation !== undefined && conversation !== record.conversationId) {
      record.conversationId = conversation;
    }
    record.resolveReady?.(params.ok === true);
    const ok = params.ok === true;
    if (!ok) {
      record.resolveReady = undefined;
    }
    return ok ? { ok: true } : { ok: false, detail: 'handoff-declined' };
  }

  /** 主界面切换会话时同步给原网页标签记录（仅展示会话 ID，不改变运行/授权）。 */
  async syncSelection(params: WidgetSplitSelectionParams): Promise<boolean> {
    const conversationId = normalizeConversationId(params.conversationId ?? null);
    if (conversationId === undefined) return false;
    const record = this.findHandoff(params.handoffId, params.senderTabId);
    if (!record) return false;
    record.conversationId = conversationId;
    try {
      await this.options.store.patch(record.pageTabId, { conversationId });
      return true;
    } catch {
      return false;
    }
  }

  /** 主界面显式返回悬浮聊天：只释放可证明由本次创建的配对，再展开原网页浮窗。 */
  async returnToWidget(
    params: WidgetSplitReturnParams,
    trustedWindowId: number | undefined,
  ): Promise<SplitReturnResult> {
    const capability = this.getCapability();
    if (!capability.supported) return { status: 'unsupported', capability };

    const pair = normalizePair(params.pair);
    if (!pair) return { status: 'unproven', capability, detail: 'invalid-pair' };
    if (trustedWindowId === undefined || pair.windowId !== trustedWindowId) {
      return { status: 'unproven', capability, detail: 'untrusted-window' };
    }
    if (params.senderTabId === undefined || params.senderTabId !== pair.chatTabId) {
      return { status: 'unproven', capability, detail: 'not-sender' };
    }
    if (!this.options.splitView.getRecord(pair)) {
      return { status: 'unproven', capability, detail: 'not-recorded' };
    }
    const conversationId = normalizeConversationId(params.conversationId ?? null);
    if (conversationId === undefined) {
      return { status: 'failed', capability, detail: 'invalid-conversation' };
    }

    const released = await this.options.splitView.exitPair(pair, trustedWindowId);
    if (released.status !== 'released') {
      const status =
        released.status === 'unproven'
          ? 'unproven'
          : released.status === 'unsupported'
            ? 'unsupported'
            : 'failed';
      return { status, capability, ...(released.detail ? { detail: released.detail } : {}) };
    }

    // 释放成功后清掉交接记录，避免后续重复返回或定位失效配对。
    const handoff = this.findHandoffByPair(pair);
    if (handoff) this.clearHandoff(handoff);
    // 用户可能在主界面切到另一个会话：返回只展开当前选中会话的浮窗。
    const { record: updated, closed } = await this.options.store.patchWithExclusiveClose(
      pair.pageTabId,
      { open: true, conversationId },
    );
    for (const other of closed) {
      this.options.notifyTab(other.tabId, toSnapshot(other), { reload: true });
    }
    this.options.notifyTab(pair.pageTabId, toSnapshot(updated), { reload: true });

    // 聚焦原网页后关闭本次分屏聊天标签，保证同一时刻只有一个可操作入口。
    await this.focusPageTab(pair.pageTabId, pair.windowId);
    await this.options.adapter.tabs.remove(pair.chatTabId).catch(() => {});
    return { status: 'returned', capability };
  }

  /**
   * 原网页悬浮球打开前判定：主界面仍存活则只聚焦聊天标签，否则打开浮窗。
   * 重复点击只做幂等聚焦或返回同一会话记录，不创建新配对或运行。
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
    const pair = await this.options.splitView.locateChatTab(pageTabId, trustedWindowId);
    if (pair) return { action: 'focus-main' };

    // 配对已失效（直接关闭聊天标签/浏览器解除分屏）：清理残留记录并回到浮窗。
    const stale = this.getHandoffByPage(pageTabId);
    if (stale) {
      const chatTab = await this.options.adapter.tabs
        .get(stale.chatTabId)
        .catch(() => null);
      if (chatTab && stale.createdChatTab) {
        await this.options.adapter.tabs.remove(stale.chatTabId).catch(() => {});
      }
      this.clearHandoff(stale);
    }
    const session = await this.options.store.get(pageTabId).catch(() => null);
    return {
      action: 'open',
      ...(session ? { session: toSnapshot(session) } : {}),
    };
  }

  /** 标签关闭时清理本进程的记录；不停止运行、不取消/批准任何请求。 */
  handleTabRemoved(tabId: number): void {
    this.options.splitView.handleTabRemoved(tabId);
    for (const record of [...this.handoffs.values()]) {
      if (record.chatTabId === tabId || record.pageTabId === tabId) {
        if (record.timer) clearTimeout(record.timer);
        record.resolveReady?.(false);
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

  private findHandoff(
    handoffId: string | undefined,
    senderTabId: number | undefined,
  ): HandoffRecord | undefined {
    if (isWidgetSessionId(handoffId)) {
      const direct = this.handoffs.get(handoffId);
      if (direct && (senderTabId === undefined || senderTabId === direct.chatTabId)) {
        return direct;
      }
    }
    if (senderTabId !== undefined) {
      const id = this.handoffByChat.get(senderTabId);
      if (id) return this.handoffs.get(id);
    }
    return undefined;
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

  private clearHandoff(record: HandoffRecord): void {
    if (record.timer) clearTimeout(record.timer);
    this.handoffs.delete(record.handoffId);
    this.pendingClaims.delete(record.handoffId);
    if (this.handoffByChat.get(record.chatTabId) === record.handoffId) {
      this.handoffByChat.delete(record.chatTabId);
    }
    if (this.handoffByPage.get(record.pageTabId) === record.handoffId) {
      this.handoffByPage.delete(record.pageTabId);
    }
  }

  private async dropHandoff(record: HandoffRecord): Promise<void> {
    this.clearHandoff(record);
    // 本次创建的聊天标签若仍在但配对已失效：仅清理本次创建项，不动用户已有配对。
    if (record.createdChatTab) {
      await this.options.adapter.tabs.remove(record.chatTabId).catch(() => {});
    }
  }

  private async releaseFailedHandoff(record: HandoffRecord): Promise<void> {
    this.clearHandoff(record);
    if (!record.canExit) return;
    const released = await this.options.splitView.exitPair(record.pair, record.windowId);
    if (released.status === 'released' && record.createdChatTab) {
      await this.options.adapter.tabs.remove(record.chatTabId).catch(() => {});
    }
  }

  private async focusPageTab(pageTabId: number, windowId: number): Promise<void> {
    await this.options.adapter.tabs.update(pageTabId, { active: true }).catch(() => undefined);
    await this.options.adapter.windows.update(windowId, { focused: true }).catch(() => undefined);
  }
}

/** 已记录配对信息在测试/协调器中的只读视图。 */
export type { SplitViewRecordInfo };

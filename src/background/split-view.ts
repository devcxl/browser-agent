import type { IBrowserAdapter } from '@/adapters/types';
import { extensionUrl } from '@/shared/extension-url';
import type { Tab } from '@/shared/types/browser';
import type {
  SplitViewCapability,
  SplitViewExitResult,
  SplitViewOpenResult,
  SplitViewPair,
} from '@/shared/types/split-view';
import type { PageTargetStatus } from '@/shared/types/page-target';
import { isOperablePageUrl } from '@/shared/page-target';
import type { PageTargets } from './page-targets';

type SplitAdapter = Pick<IBrowserAdapter, 'tabs' | 'splitView' | 'windows'>;

/** 后台记录只在本次扩展进程内有效；进程重启后无法证明配对由本次操作创建。 */
interface SplitRecord extends SplitViewPair {
  createdAt: number;
  /** 聊天标签是否由本扩展分屏操作新建；返回悬浮聊天时用于判断是否可关闭。 */
  createdChatTab: boolean;
}

export interface SplitViewRecordInfo extends SplitViewPair {
  createdAt: number;
  createdChatTab: boolean;
}

/** Chrome 未分屏时 splitViewId 为 -1；字段缺失（旧浏览器）同样视为未分屏。 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isSplitId(value: unknown): value is number {
  return isFiniteNumber(value) && value !== -1;
}

function normalizePair(value: unknown): SplitViewPair | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const numbers = ['splitViewId', 'windowId', 'pageTabId', 'chatTabId'] as const;
  if (numbers.some((key) => !isFiniteNumber(candidate[key]))) return null;
  return {
    splitViewId: candidate.splitViewId as number,
    windowId: candidate.windowId as number,
    pageTabId: candidate.pageTabId as number,
    chatTabId: candidate.chatTabId as number,
  };
}

/** 目标核验失败时可直接复用的状态子集（valid 已单独处理）。 */
type TargetFailureStatus = Exclude<PageTargetStatus, 'valid'>;

/**
 * 原生分屏的后台执行与核验。
 *
 * 只在运行时能力存在、目标标签有效且属于本连接窗口时尝试；创建后重新读取两侧标签，
 * 核验同窗口与 splitViewId 配对后才算成功。退出只解除本进程记录且仍匹配的配对，
 * 不关闭用户网页，也不拆用户自己的分屏或跨窗口寻找替代目标。
 */
export class SplitView {
  /** 按「窗口 + 原网页标签」记录本次扩展创建的配对。 */
  private readonly records = new Map<string, SplitRecord>();

  constructor(
    private readonly adapter: SplitAdapter,
    private readonly now: () => number = Date.now,
    /** 创建后等待浏览器同步 splitViewId 的间隔；测试可注入 no-op。 */
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  capability(): SplitViewCapability {
    return this.adapter.splitView.isSupported()
      ? { supported: true }
      : { supported: false, reason: 'unsupported' };
  }

  async open(targets: PageTargets, params?: { binding?: unknown }): Promise<SplitViewOpenResult> {
    const capability = this.capability();
    if (!capability.supported) return { status: 'unsupported', capability };

    const verification = await targets.verify({ binding: params?.binding });
    if (verification.status !== 'valid') {
      return { status: verification.status as TargetFailureStatus, capability };
    }

    const windowId = verification.binding.windowId;
    const pageTabId = verification.binding.tabId;
    const pageTab = await this.adapter.tabs.get(pageTabId).catch(() => null);
    if (!pageTab) return { status: 'missing', capability };
    // 核验与读取之间标签被移窗：仍按明确失效处理，不跨窗口创建。
    if (pageTab.windowId !== windowId) return { status: 'moved', capability };

    const callerTabId = targets.getCallerTabId();
    return this.openForPageTab(pageTab, {
      callerTabId,
      chatUrl: extensionUrl('sidepanel.html?split=1'),
    });
  }

  /**
   * 内嵌浮窗展开到主界面（#450）。
   *
   * 只按可信窗口里的原网页标签创建或复用配对；不依赖界面传入目标绑定，
   * 不拆用户已有分屏，也不在没有可核实标签时猜测窗口或网页。
   */
  async openForWidgetPage(
    pageTabId: number,
    options: { trustedWindowId?: number; handoffId: string },
  ): Promise<SplitViewOpenResult> {
    const capability = this.capability();
    if (!capability.supported) return { status: 'unsupported', capability };

    const pageTab = await this.adapter.tabs.get(pageTabId).catch(() => null);
    if (!pageTab || pageTab.id === undefined) return { status: 'missing', capability };
    if (
      options.trustedWindowId !== undefined &&
      pageTab.windowId !== options.trustedWindowId
    ) {
      return { status: 'untrustedWindow', capability };
    }
    if (!isOperablePageUrl(pageTab.url)) return { status: 'restricted', capability };

    const query = new URLSearchParams({ handoff: options.handoffId });
    return this.openForPageTab(pageTab, {
      chatUrl: `${extensionUrl('sidepanel.html?split=1')}&${query.toString()}`,
    });
  }

  /** 定位原网页当前配对中的扩展聊天标签；不新建、不配对、重复调用幂等。 */
  async locateChatTab(
    pageTabId: number,
    trustedWindowId?: number,
  ): Promise<SplitViewPair | null> {
    const pageTab = await this.adapter.tabs.get(pageTabId).catch(() => null);
    if (!pageTab || pageTab.id === undefined) return null;
    if (trustedWindowId !== undefined && pageTab.windowId !== trustedWindowId) return null;
    const key = this.recordKey(pageTab.windowId, pageTabId);
    if (!isSplitId(pageTab.splitViewId)) {
      this.records.delete(key);
      return null;
    }
    const peer = await this.findPeerChatTab(pageTab);
    if (!peer || peer.id === undefined) {
      this.records.delete(key);
      return null;
    }
    const pair: SplitViewPair = {
      splitViewId: pageTab.splitViewId as number,
      windowId: pageTab.windowId,
      pageTabId,
      chatTabId: peer.id,
    };
    const record = this.records.get(key);
    if (
      record &&
      (record.splitViewId !== pair.splitViewId || record.chatTabId !== pair.chatTabId)
    ) {
      this.records.delete(key);
    }
    try {
      await this.adapter.tabs.update(pair.chatTabId, { active: true });
      await this.adapter.windows
        .update(pair.windowId, { focused: true })
        .catch(() => undefined);
    } catch {
      // 聚焦失败仍确认配对仍存活：不回退去打开第二份浮窗，避免出现两个操作入口。
    }
    return pair;
  }

  /** 读取本次扩展记录的配对信息；用于判断返回时能否安全关闭聊天标签。 */
  getRecord(pair: SplitViewPair): SplitViewRecordInfo | null {
    const record = this.records.get(this.recordKey(pair.windowId, pair.pageTabId));
    if (
      !record ||
      record.splitViewId !== pair.splitViewId ||
      record.chatTabId !== pair.chatTabId
    ) {
      return null;
    }
    return { ...record };
  }

  /**
   * 读取实时标签，核验配对仍由本扩展聊天标签与指定原网页同窗口并排。
   * 仅用于后台提交交接/返回前复核，不改变任何记录或用户布局。
   */
  async verifyLivePair(
    pair: SplitViewPair,
    trustedWindowId?: number,
  ): Promise<boolean> {
    if (trustedWindowId !== undefined && trustedWindowId !== pair.windowId) return false;
    const [pageTab, chatTab] = await Promise.all([
      this.adapter.tabs.get(pair.pageTabId).catch(() => null),
      this.adapter.tabs.get(pair.chatTabId).catch(() => null),
    ]);
    if (!pageTab || !chatTab) return false;
    if (pageTab.id !== pair.pageTabId || chatTab.id !== pair.chatTabId) return false;
    if (pageTab.windowId !== pair.windowId || chatTab.windowId !== pair.windowId) return false;
    if (!isSplitId(pageTab.splitViewId) || pageTab.splitViewId !== pair.splitViewId) return false;
    if (chatTab.splitViewId !== pair.splitViewId) return false;
    return this.isChatTab(chatTab);
  }

  /** 标签关闭时清理记录，避免后续定位或返回命中失效配对。 */
  handleTabRemoved(tabId: number): void {
    for (const [key, record] of [...this.records.entries()]) {
      if (record.pageTabId === tabId || record.chatTabId === tabId) this.records.delete(key);
    }
  }

  private async openForPageTab(
    pageTab: Tab,
    options: { callerTabId?: number; chatUrl: string },
  ): Promise<SplitViewOpenResult> {
    const capability = this.capability();
    if (pageTab.id === undefined) return { status: 'missing', capability };

    const pageTabId = pageTab.id;
    const existing = await this.findMatchingPair(pageTab);
    if (existing) {
      const record = this.records.get(this.recordKey(existing.windowId, existing.pageTabId));
      const canExit =
        record !== undefined &&
        record.splitViewId === existing.splitViewId &&
        record.chatTabId === existing.chatTabId;
      return { status: 'paired', capability, pair: existing, canExit };
    }
    // 原网页已在其他分屏中：保持用户布局，不拆组也不跨窗口找替代。
    if (isSplitId(pageTab.splitViewId)) return { status: 'occupied', capability };

    let chatTabId: number | undefined;
    let createdNewChatTab = false;

    try {
      if (options.callerTabId !== undefined) {
        const caller = await this.adapter.tabs.get(options.callerTabId).catch(() => null);
        if (caller?.id !== undefined && this.isChatTab(caller)) {
          // 当前聊天标签已参与任何分屏：拒绝创建第二个配对/聊天标签，不拆用户布局。
          if (isSplitId(caller.splitViewId)) {
            return { status: 'occupied', capability, detail: 'chat-tab-split' };
          }
          // 只复用未参与分屏的同窗口扩展标签；其他情况不原地组对。
          if (caller.windowId === pageTab.windowId) {
            chatTabId = caller.id;
          }
        }
      }

      if (chatTabId !== undefined) {
        // 工具栏标签/扩展页自身可以原地组成分屏，不新建第二个聊天视图。
        await this.adapter.splitView.createSplit([chatTabId, pageTabId]);
      } else {
        const created = await this.adapter.splitView.createPaired(
          options.chatUrl,
          pageTabId,
          pageTab.index,
        );
        chatTabId = created.id;
        createdNewChatTab = true;
      }

      if (chatTabId === undefined) {
        return { status: 'failed', capability, detail: 'missing-chat-tab' };
      }

      const pair = await this.readVerifiedPair(pageTabId, chatTabId);
      if (!pair) {
        // 只清理本次新建且未能配对成功的扩展标签；原网页与用户标签一律不动。
        if (createdNewChatTab) {
          await this.adapter.tabs.remove(chatTabId).catch(() => {});
        }
        return { status: 'failed', capability, detail: 'pair-unverified' };
      }

      this.records.set(this.recordKey(pair.windowId, pair.pageTabId), {
        ...pair,
        createdAt: this.now(),
        createdChatTab: createdNewChatTab,
      });
      return { status: 'created', capability, pair, canExit: true };
    } catch {
      return { status: 'failed', capability, detail: 'create-rejected' };
    }
  }

  async exit(targets: PageTargets, params?: { pair?: unknown }): Promise<SplitViewExitResult> {
    const capability = this.capability();
    if (!capability.supported) return { status: 'unsupported', capability };

    const pair = normalizePair(params?.pair);
    if (!pair) return { status: 'unproven', capability, detail: 'invalid-pair' };

    return this.exitPair(pair, targets.getTrustedWindowId());
  }

  /** 后台协调器在已核实窗口后解除配对；只处理本进程记录且仍匹配的配对。 */
  async exitPair(
    pair: SplitViewPair,
    trustedWindowId: number | undefined,
  ): Promise<SplitViewExitResult> {
    const capability = this.capability();
    if (!capability.supported) return { status: 'unsupported', capability };
    if (trustedWindowId === undefined || pair.windowId !== trustedWindowId) {
      return { status: 'unproven', capability, detail: 'untrusted-window' };
    }

    const record = this.records.get(this.recordKey(pair.windowId, pair.pageTabId));
    if (!record || record.splitViewId !== pair.splitViewId || record.chatTabId !== pair.chatTabId) {
      // 没有本次创建的记录，或用户改动了配对：不解除任何分屏。
      return { status: 'unproven', capability, detail: 'not-recorded' };
    }

    const [pageTab, chatTab] = await Promise.all([
      this.adapter.tabs.get(record.pageTabId).catch(() => null),
      this.adapter.tabs.get(record.chatTabId).catch(() => null),
    ]);
    if (!pageTab || !chatTab) {
      this.records.delete(this.recordKey(pair.windowId, pair.pageTabId));
      return { status: 'unproven', capability, detail: 'pair-missing' };
    }
    if (
      pageTab.windowId !== record.windowId ||
      chatTab.windowId !== record.windowId ||
      pageTab.splitViewId !== record.splitViewId ||
      chatTab.splitViewId !== record.splitViewId ||
      !this.isChatTab(chatTab)
    ) {
      return { status: 'unproven', capability, detail: 'pair-stale' };
    }

    try {
      await this.adapter.splitView.unsplit(record.splitViewId);
    } catch {
      // 解除失败保留记录，允许用户重试；不关闭任何标签作为补偿。
      return { status: 'failed', capability, detail: 'unsplit-rejected' };
    }

    this.records.delete(this.recordKey(pair.windowId, pair.pageTabId));
    return { status: 'released', capability };
  }

  /** 只把「原网页 + 本扩展聊天标签」视为可复用的正确组合。 */
  private async findMatchingPair(pageTab: Tab): Promise<SplitViewPair | null> {
    if (pageTab.id === undefined || !isSplitId(pageTab.splitViewId)) return null;
    const peer = await this.findPeerChatTab(pageTab);
    if (peer?.id === undefined) return null;
    return {
      splitViewId: pageTab.splitViewId,
      windowId: pageTab.windowId,
      pageTabId: pageTab.id,
      chatTabId: peer.id,
    };
  }

  /** 查找同窗口、同分屏组的另一侧标签；只把扩展聊天页视为正确配对。 */
  private async findPeerChatTab(pageTab: Tab): Promise<Tab | null> {
    const tabs = await this.adapter.tabs.query({ windowId: pageTab.windowId });
    const peers = tabs.filter(
      (tab) =>
        tab.id !== undefined && tab.id !== pageTab.id && tab.splitViewId === pageTab.splitViewId,
    );
    return peers.find((tab) => this.isChatTab(tab)) ?? null;
  }

  /** 创建后重新读取两侧标签：必须同窗口、同 splitViewId 且 id 完整。 */
  private async readVerifiedPair(
    pageTabId: number,
    chatTabId: number,
  ): Promise<SplitViewPair | null> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [pageTab, chatTab] = await Promise.all([
        this.adapter.tabs.get(pageTabId).catch(() => null),
        this.adapter.tabs.get(chatTabId).catch(() => null),
      ]);
      if (
        pageTab &&
        chatTab &&
        pageTab.id !== undefined &&
        chatTab.id !== undefined &&
        pageTab.windowId === chatTab.windowId &&
        isSplitId(pageTab.splitViewId) &&
        pageTab.splitViewId === chatTab.splitViewId
      ) {
        return {
          splitViewId: pageTab.splitViewId,
          windowId: pageTab.windowId,
          pageTabId: pageTab.id,
          chatTabId: chatTab.id,
        };
      }
      if (attempt < 2) await this.wait(120);
    }
    return null;
  }

  private isChatTab(tab: Tab): boolean {
    if (typeof tab.url !== 'string') return false;
    return tab.url.startsWith(extensionUrl('sidepanel.html'));
  }

  private recordKey(windowId: number, pageTabId: number): string {
    return `${windowId}:${pageTabId}`;
  }
}

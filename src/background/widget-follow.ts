/**
 * 前台新标签跟随（#449）。
 *
 * 只处理一种明确场景：当前任务通过 `tab_open` 新开并切到前台的标签，
 * 在加载完成、仍在前台、页面可展示且原标签仍承载同一会话时，
 * 把该会话的浮窗展示（会话、草稿与开合状态）迁到新标签；原标签只留球。
 *
 * 明确不触发迁移：
 * - 后台打开（active=false）的标签，之后手动切过去也不补触发；
 * - 用户自己打开链接、仅激活已有标签；
 * - 用户在加载完成前已切走（新标签不再 active）；
 * - 受限页、被黑名单/禁用浮窗的页面；
 * - 原标签来源无法核实，或目标标签已有其他会话/已展开面板；
 * - 主界面（非内嵌浮窗）控制运行时不额外迁移/展开浮窗。
 *
 * 迁移只改浮窗展示位置，不复制会话、不改变网页操作目标或任何授权。
 */

import type { Tab } from '@/shared/types/browser';
import type { FloatingButtonSettings } from '@/shared/types/storage';
import type { WidgetTabSessionSnapshot } from '@/shared/widget-session';
import { isOperablePageUrl } from '@/shared/page-target';
import { shouldMount } from '@/content/floating-widget/blacklist';
import type { WidgetTabSessionRecord, WidgetTabSessionStore } from './widget-session';

export interface WidgetFollowTabInfo {
  id?: number;
  windowId?: number;
  url?: string;
  title?: string;
  active?: boolean;
  status?: Tab['status'];
}

export interface WidgetFollowTabs {
  get(tabId: number): Promise<WidgetFollowTabInfo>;
}

export interface OpenedTaskTabInfo {
  runId: string;
  conversationId: string;
  tabId: number;
  windowId?: number;
  url?: string;
  title?: string;
  /** 创建时是否要求前台激活（tab_open active 缺省为 true） */
  active: boolean;
  /** 承载当前会话展示的页面标签（内嵌浮窗外层标签） */
  sourceTabId?: number;
  /** 当前控制界面是否为内嵌浮窗；主界面控制时不迁移/不额外展开 */
  sourceEmbedded: boolean;
}

export interface WidgetFollowStats {
  pending: number;
  migrated: number;
  cancelled: number;
  ignored: number;
}

interface PendingMigration {
  runId: string;
  conversationId: string;
  targetTabId: number;
  targetWindowId?: number;
  sourceTabId: number;
  createdAt: number;
}

export interface WidgetFollowOptions {
  store: WidgetTabSessionStore;
  tabs: WidgetFollowTabs;
  /** 读取浮窗禁用/黑名单配置；缺省视为允许展示 */
  getSettings?: () => Promise<Pick<FloatingButtonSettings, 'enabled' | 'blacklist'> | undefined>;
  /** 通知某标签的 content script 应用最新展示状态（只含会话 ID/开合/令牌） */
  notifyTab: (tabId: number, session: WidgetTabSessionSnapshot) => void;
  now?: () => number;
}

function toSnapshot(record: WidgetTabSessionRecord): WidgetTabSessionSnapshot {
  return {
    token: record.token,
    conversationId: record.conversationId,
    open: record.open,
  };
}

export class WidgetFollowController {
  private readonly pending = new Map<number, PendingMigration>();
  private readonly stats: WidgetFollowStats = {
    pending: 0,
    migrated: 0,
    cancelled: 0,
    ignored: 0,
  };
  private readonly now: () => number;

  constructor(private readonly options: WidgetFollowOptions) {
    this.now = options.now ?? Date.now;
  }

  getStats(): WidgetFollowStats {
    return { ...this.stats, pending: this.pending.size };
  }

  /**
   * 记录本任务新开标签。仅当前台打开且来源为内嵌浮窗时进入待交接；
   * 其余情况直接忽略（后台打开后再激活不补触发）。
   */
  handleOpenedTab(info: OpenedTaskTabInfo): void {
    if (!info.active || !info.sourceEmbedded || info.sourceTabId === undefined) {
      this.stats.ignored += 1;
      return;
    }
    if (!Number.isFinite(info.tabId) || info.tabId === info.sourceTabId) {
      this.stats.ignored += 1;
      return;
    }
    this.pending.set(info.tabId, {
      runId: info.runId,
      conversationId: info.conversationId,
      targetTabId: info.tabId,
      ...(info.windowId !== undefined ? { targetWindowId: info.windowId } : {}),
      sourceTabId: info.sourceTabId,
      createdAt: this.now(),
    });
  }

  /** 标签关闭时清理待交接记录（迁移不可再进行） */
  handleTabRemoved(tabId: number): void {
    if (this.pending.delete(tabId)) this.stats.cancelled += 1;
  }

  /**
   * 监听加载完成事件；核验当前仍在前台、可展示且来源/目标身份成立后迁移展示。
   * 任何一项不成立都取消，不回退到原标签，也不自动补触发。
   */
  async handleTabUpdated(tabId: number, changeInfo?: { status?: string }): Promise<boolean> {
    const pending = this.pending.get(tabId);
    if (!pending) return false;
    if (changeInfo?.status && changeInfo.status !== 'complete') return false;

    // 先移除待交接，避免多次 complete 事件重复迁移
    this.pending.delete(tabId);

    let live: WidgetFollowTabInfo;
    try {
      live = await this.options.tabs.get(tabId);
    } catch {
      this.stats.cancelled += 1;
      return false;
    }

    if (
      (typeof live.id === 'number' && live.id !== tabId) ||
      (live.status && live.status !== 'complete')
    ) {
      this.stats.cancelled += 1;
      return false;
    }
    // 用户在加载完成前切走：取消且不再补触发
    if (live.active !== true) {
      this.stats.cancelled += 1;
      return false;
    }
    if (
      pending.targetWindowId !== undefined &&
      typeof live.windowId === 'number' &&
      live.windowId !== pending.targetWindowId
    ) {
      this.stats.cancelled += 1;
      return false;
    }
    if (!isOperablePageUrl(live.url)) {
      this.stats.cancelled += 1;
      return false;
    }
    if (this.options.getSettings) {
      try {
        const settings = await this.options.getSettings();
        if (settings) {
          const hostname = new URL(live.url!).hostname;
          if (!hostname || !shouldMount(settings, hostname)) {
            this.stats.cancelled += 1;
            return false;
          }
        }
      } catch {
        // 读取配置失败时保守不迁移
        this.stats.cancelled += 1;
        return false;
      }
    }

    // 原标签仍承载同一会话，才允许把展示迁走；不覆盖其他会话
    let source: WidgetTabSessionRecord | null;
    try {
      source = await this.options.store.get(pending.sourceTabId);
    } catch {
      this.stats.cancelled += 1;
      return false;
    }
    if (!source || source.conversationId !== pending.conversationId) {
      this.stats.cancelled += 1;
      return false;
    }

    const transferred = await this.options.store.transfer({
      fromTabId: pending.sourceTabId,
      toTabId: tabId,
      conversationId: pending.conversationId,
    });
    if (!transferred.migrated || !transferred.source || !transferred.target) {
      this.stats.cancelled += 1;
      return false;
    }

    this.stats.migrated += 1;
    this.options.notifyTab(transferred.source.tabId, toSnapshot(transferred.source));
    this.options.notifyTab(transferred.target.tabId, toSnapshot(transferred.target));
    return true;
  }
}

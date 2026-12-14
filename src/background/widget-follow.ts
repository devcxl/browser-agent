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
 * - 用户在加载完成前已切走（onActivated/onFocusChanged 立即取消）；
 * - 受限页、被黑名单/禁用浮窗的页面；
 * - 原标签来源/控制端代次无法核实，目标 content script 不可接收；
 * - 目标标签已有其他会话/已展开面板；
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
  /** 事件发生时当前操作端代次；最终迁移前需复核仍匹配 */
  controlEpoch?: number;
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
  controlEpoch?: number;
  createdAt: number;
}

export interface WidgetFollowControlCheck {
  runId: string;
  conversationId: string;
  targetTabId: number;
  sourceTabId: number;
  controlEpoch?: number;
}

export interface WidgetFollowOptions {
  store: WidgetTabSessionStore;
  tabs: WidgetFollowTabs;
  /** 读取浮窗禁用/黑名单配置；缺省视为允许展示；抛错视为读取失败并取消 */
  getSettings?: () => Promise<Pick<FloatingButtonSettings, 'enabled' | 'blacklist'> | undefined>;
  /** 迁移前探测目标 content script 可接收/可挂载；缺省不探测 */
  canDisplayTab?: (tabId: number) => Promise<boolean>;
  /** 迁移前复核控制端代次/来源仍成立；缺省不校验 */
  verifyControl?: (info: WidgetFollowControlCheck) => boolean | Promise<boolean>;
  /** 同一会话是否已有存活的已交接主界面；有则取消迁移，避免双入口 */
  hasActiveMain?: (conversationId: string) => boolean | Promise<boolean>;
  /** 通知某标签的 content script 应用最新展示状态（只含会话 ID/开合/令牌） */
  notifyTab: (
    tabId: number,
    session: WidgetTabSessionSnapshot,
    options?: { reload?: boolean },
  ) => void;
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
   * 登记时标签可能已经加载完成（onUpdated complete 早于登记）：主动探测一次。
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
    const pending: PendingMigration = {
      runId: info.runId,
      conversationId: info.conversationId,
      targetTabId: info.tabId,
      ...(info.windowId !== undefined ? { targetWindowId: info.windowId } : {}),
      sourceTabId: info.sourceTabId,
      ...(info.controlEpoch !== undefined ? { controlEpoch: info.controlEpoch } : {}),
      createdAt: this.now(),
    };
    this.pending.set(info.tabId, pending);
    void this.finalizeIfAlreadyComplete(pending);
  }

  /** 标签关闭时清理待交接记录（迁移不可再进行） */
  handleTabRemoved(tabId: number): void {
    if (this.pending.delete(tabId)) this.stats.cancelled += 1;
  }

  /** 加载完成前用户切到其他标签：立即取消对应待交接，之后切回不补触发 */
  handleTabActivated(activeInfo: { tabId: number; windowId?: number }): void {
    for (const [tabId, pending] of [...this.pending.entries()]) {
      if (pending.targetTabId === activeInfo.tabId) continue;
      if (
        pending.targetWindowId === undefined ||
        activeInfo.windowId === undefined ||
        pending.targetWindowId === activeInfo.windowId
      ) {
        this.pending.delete(tabId);
        this.stats.cancelled += 1;
      }
    }
  }

  /** 窗口失焦或切到其他窗口：加载完成前离开目标窗口，取消待交接 */
  handleWindowFocusChanged(windowId: number): void {
    for (const [tabId, pending] of [...this.pending.entries()]) {
      if (
        windowId < 0 ||
        pending.targetWindowId === undefined ||
        pending.targetWindowId !== windowId
      ) {
        this.pending.delete(tabId);
        this.stats.cancelled += 1;
      }
    }
  }

  /**
   * 监听加载完成事件；无 status 的更新一律忽略，未登记标签忽略。
   */
  async handleTabUpdated(tabId: number, changeInfo?: { status?: string }): Promise<boolean> {
    if (changeInfo?.status !== 'complete') return false;
    const pending = this.pending.get(tabId);
    if (!pending) return false;
    // 先移除待交接，避免多次 complete 事件重复迁移
    this.pending.delete(tabId);
    return this.finalizeMigration(tabId, pending);
  }

  private async finalizeIfAlreadyComplete(pending: PendingMigration): Promise<void> {
    let live: WidgetFollowTabInfo;
    try {
      live = await this.options.tabs.get(pending.targetTabId);
    } catch {
      // 登记时读取失败不抢先取消：等待后续 onUpdated complete 再核验
      return;
    }
    if (this.pending.get(pending.targetTabId) !== pending) return;
    if (live.status !== 'complete') return;
    this.pending.delete(pending.targetTabId);
    await this.finalizeMigration(pending.targetTabId, pending, live);
  }

  private cancel(pending: PendingMigration): false {
    this.stats.cancelled += 1;
    // 若已被其他事件移除 pending，不重复计数由调用方保证
    void pending;
    return false;
  }

  private async finalizeMigration(
    tabId: number,
    pending: PendingMigration,
    prefetchedLive?: WidgetFollowTabInfo,
  ): Promise<boolean> {
    let live = prefetchedLive;
    if (!live) {
      try {
        live = await this.options.tabs.get(tabId);
      } catch {
        this.stats.cancelled += 1;
        return false;
      }
    }

    if (
      (typeof live.id === 'number' && live.id !== tabId) ||
      live.status !== 'complete'
    ) {
      return this.cancel(pending);
    }
    // 用户在加载完成前切走：取消且不再补触发
    if (live.active !== true) {
      return this.cancel(pending);
    }
    if (
      pending.targetWindowId !== undefined &&
      typeof live.windowId === 'number' &&
      live.windowId !== pending.targetWindowId
    ) {
      return this.cancel(pending);
    }
    if (!isOperablePageUrl(live.url)) {
      return this.cancel(pending);
    }
    if (this.options.getSettings) {
      try {
        const settings = await this.options.getSettings();
        if (settings) {
          const hostname = new URL(live.url!).hostname;
          if (!hostname || !shouldMount(settings, hostname)) {
            return this.cancel(pending);
          }
        }
      } catch {
        // 读取配置失败时保守不迁移
        return this.cancel(pending);
      }
    }

    // 迁移前确认目标 content script 可接收/可挂载；失败取消且不迁移
    if (this.options.canDisplayTab) {
      try {
        if (!(await this.options.canDisplayTab(tabId))) {
          return this.cancel(pending);
        }
      } catch {
        return this.cancel(pending);
      }
    }

    // 该会话若已有存活的已交接主界面：不再迁移浮窗，避免出现第二入口
    if (this.options.hasActiveMain) {
      try {
        if (await this.options.hasActiveMain(pending.conversationId)) {
          return this.cancel(pending);
        }
      } catch {
        return this.cancel(pending);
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
      return this.cancel(pending);
    }

    // 最终迁移前复核控制端代次/来源未变化（接管/断线转移/运行结束都会取消）
    if (this.options.verifyControl) {
      if (pending.controlEpoch === undefined) {
        return this.cancel(pending);
      }
      try {
        const stillValid = await this.options.verifyControl({
          runId: pending.runId,
          conversationId: pending.conversationId,
          targetTabId: tabId,
          sourceTabId: pending.sourceTabId,
          controlEpoch: pending.controlEpoch,
        });
        if (!stillValid) return this.cancel(pending);
      } catch {
        return this.cancel(pending);
      }
    }

    const transferred = await this.options.store.transfer({
      fromTabId: pending.sourceTabId,
      toTabId: tabId,
      conversationId: pending.conversationId,
    });
    if (!transferred.migrated || !transferred.source || !transferred.target) {
      return this.cancel(pending);
    }

    this.stats.migrated += 1;
    // 原页被收起：标记其 iframe 下次打开必须重载，避免旧草稿覆盖新标签上的编辑。
    this.options.notifyTab(transferred.source.tabId, toSnapshot(transferred.source), {
      reload: true,
    });
    this.options.notifyTab(transferred.target.tabId, toSnapshot(transferred.target));
    return true;
  }
}

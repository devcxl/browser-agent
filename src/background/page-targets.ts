import type { IBrowserAdapter } from '@/adapters/types';
import type { Tab } from '@/shared/types/browser';
import type {
  PageTargetBinding,
  PageTargetCandidatesResult,
  PageTargetFocusResult,
  PageTargetPageInfo,
  PageTargetTabCheck,
  PageTargetTabsResult,
  PageTargetVerification,
} from '@/shared/types/page-target';
import { isOperablePageUrl, toPageTargetPageInfo } from '@/shared/page-target';
import { resolveSiteFromUrl } from '@/shared/site';

type TargetAdapter = Pick<IBrowserAdapter, 'tabs' | 'windows'>;

/** RPC 参数来自扩展页，仍需按不可信输入收窄，避免把畸形值当成合法目标。 */
function normalizeBinding(value: unknown): PageTargetBinding {
  if (!value || typeof value !== 'object') throw new Error('页面目标参数无效');
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.windowId !== 'number' ||
    !Number.isFinite(candidate.windowId) ||
    typeof candidate.tabId !== 'number' ||
    !Number.isFinite(candidate.tabId) ||
    typeof candidate.url !== 'string'
  ) {
    throw new Error('页面目标参数无效');
  }
  return {
    windowId: candidate.windowId,
    tabId: candidate.tabId,
    url: candidate.url,
    ...(typeof candidate.title === 'string' ? { title: candidate.title } : {}),
    boundAt: typeof candidate.boundAt === 'number' ? candidate.boundAt : Date.now(),
  };
}

function normalizeWindowId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * 网页操作目标的后台核验。
 *
 * 选页只读当前窗口的标签，定位只激活已核验的标签；两者都不创建/导航标签，
 * 也不会在目标失效后寻找同域替代页或重开旧网址。
 */
export class PageTargets {
  /** 本连接固定的可信发起窗口；无 sender.tab 时由首次 registerWindow 固定。 */
  private trustedWindowId?: number;

  constructor(
    private readonly adapter: TargetAdapter,
    trustedWindowId?: number,
    /**
     * 发起连接所在的扩展标签（工具栏标签页或内嵌 iframe 的宿主标签）。
     * 只有它确实属于可信窗口且仍是扩展界面时，分屏才会复用该标签而不是新建。
     */
    private readonly callerTabId?: number,
  ) {
    this.trustedWindowId = trustedWindowId;
  }

  /** 供原生分屏复用当前扩展标签；无标签上下文（Chrome 侧栏）时为 undefined。 */
  getCallerTabId(): number | undefined {
    return this.callerTabId;
  }

  /** 后台分屏操作只能作用于本连接已固定的窗口。 */
  getTrustedWindowId(): number | undefined {
    return this.trustedWindowId;
  }

  /**
   * 固定发起窗口：sender.tab 可直接固定；无 sender.tab 的扩展页面只允许本连接首次登记。
   * 后续任何不同窗口（包括 target 参数里的 windowId）一律拒绝。
   */
  async registerWindow(params?: { windowId?: unknown }): Promise<{ windowId: number }> {
    const windowId = normalizeWindowId(params?.windowId);
    if (windowId === undefined) throw new Error('缺少发起窗口');
    if (this.trustedWindowId !== undefined && this.trustedWindowId !== windowId) {
      throw new Error('本连接已绑定其他发起窗口');
    }
    try {
      await this.adapter.windows.get(windowId);
    } catch {
      throw new Error('发起窗口不存在');
    }
    this.trustedWindowId = windowId;
    return { windowId };
  }

  private requireWindow(): number {
    if (this.trustedWindowId === undefined) throw new Error('尚未登记发起窗口');
    return this.trustedWindowId;
  }

  async listCandidates(params?: { windowId?: unknown }): Promise<PageTargetCandidatesResult> {
    const trustedWindowId = this.requireWindow();
    const requestedWindowId = normalizeWindowId(params?.windowId);
    if (requestedWindowId !== undefined && requestedWindowId !== trustedWindowId) {
      throw new Error('选页窗口不是本连接的发起来源窗口');
    }

    const tabs = await this.adapter.tabs.query({ windowId: trustedWindowId });
    const pages = tabs
      .map(toPageTargetPageInfo)
      .filter((page): page is PageTargetPageInfo => page !== null);
    const activePage = pages.find((page) => page.active) ?? null;

    return {
      windowId: trustedWindowId,
      activePage,
      candidates: pages.filter((page) => page.operable),
    };
  }

  async verify(params?: { binding?: unknown }): Promise<PageTargetVerification> {
    const binding = normalizeBinding(params?.binding);
    const trustedWindowId = this.requireWindow();
    if (binding.windowId !== trustedWindowId) {
      return { status: 'untrustedWindow', binding };
    }

    let tab: Tab;
    try {
      tab = await this.adapter.tabs.get(binding.tabId);
    } catch {
      return { status: 'missing', binding };
    }

    const page = toPageTargetPageInfo(tab);
    if (!page) return { status: 'missing', binding };
    // binding.windowId 已等于本连接可信窗口；标签移窗时仍是明确失效，而不是跨窗授权。
    if (page.windowId !== binding.windowId) return { status: 'moved', binding, tab: page };
    if (!page.operable) return { status: 'restricted', binding, tab: page };

    // 同标签页 HTTP(S) 跳转到另一个站点后旧审批/站点策略不再适用。
    const expectedSite = resolveSiteFromUrl(binding.url);
    const currentSite = resolveSiteFromUrl(page.url);
    if (!expectedSite || !currentSite || expectedSite.key !== currentSite.key) {
      return { status: 'navigated', binding, tab: page };
    }

    return {
      status: 'valid',
      binding: {
        ...binding,
        url: page.url,
        ...(page.title ? { title: page.title } : { title: binding.title }),
      },
      tab: page,
    };
  }

  async focus(params?: { binding?: unknown }): Promise<PageTargetFocusResult> {
    const verification = await this.verify(params);
    if (verification.status !== 'valid') {
      return { success: false, status: verification.status };
    }

    const { tabId, windowId } = verification.binding;
    await this.adapter.tabs.update(tabId, { active: true });
    try {
      await this.adapter.windows.update(windowId, { focused: true });
    } catch {
      // 窗口聚焦失败不影响标签已激活；Firefox 未授予 windows 权限时走这里。
    }
    return { success: true, status: 'valid' };
  }

  /** 批量读取标签实时身份；只返回本连接发起窗口内的标签。 */
  async verifyTabs(params?: { tabIds?: unknown }): Promise<PageTargetTabsResult> {
    const trustedWindowId = this.requireWindow();
    const rawIds = Array.isArray(params?.tabIds) ? params.tabIds : [];
    const tabIds = [
      ...new Set(
        rawIds.filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
      ),
    ].slice(0, 50);

    const tabs: PageTargetTabCheck[] = [];
    for (const tabId of tabIds) {
      let tab: Tab;
      try {
        tab = await this.adapter.tabs.get(tabId);
      } catch {
        tabs.push({ tabId, status: 'missing' });
        continue;
      }
      const page = toPageTargetPageInfo(tab);
      if (!page) {
        tabs.push({ tabId, status: 'missing' });
      } else if (page.windowId !== trustedWindowId) {
        tabs.push({ tabId, status: 'untrustedWindow' });
      } else if (!page.operable) {
        tabs.push({ tabId, status: 'restricted', page });
      } else {
        tabs.push({ tabId, status: 'valid', page });
      }
    }
    return { tabs };
  }

  /** 内容脚本执行前再次确认标签存在且是可操作网页。 */
  async assertOperable(tabId: number): Promise<void> {
    const trustedWindowId = this.requireWindow();
    let tab: Tab;
    try {
      tab = await this.adapter.tabs.get(tabId);
    } catch {
      throw new Error(`目标标签页 ${tabId} 不存在`);
    }
    if (tab.windowId !== trustedWindowId) {
      throw new Error(`目标标签页 ${tabId} 不属于本连接的发起来源窗口`);
    }
    if (!isOperablePageUrl(tab.url)) {
      throw new Error(`目标标签页 ${tabId} 不是可操作的网页`);
    }
  }
}

import type { IBrowserAdapter } from '@/adapters/types';
import type { Tab } from '@/shared/types/browser';
import type {
  PageTargetBinding,
  PageTargetCandidatesResult,
  PageTargetFocusResult,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';
import { isOperablePageUrl, toPageTargetPageInfo } from '@/shared/page-target';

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
  constructor(private readonly adapter: TargetAdapter) {}

  async listCandidates(params?: { windowId?: unknown }): Promise<PageTargetCandidatesResult> {
    let windowId = normalizeWindowId(params?.windowId);
    if (windowId === undefined) {
      const activeTabs = await this.adapter.tabs.query({ active: true, currentWindow: true });
      windowId = normalizeWindowId(activeTabs[0]?.windowId);
    }

    const tabs =
      windowId !== undefined
        ? await this.adapter.tabs.query({ windowId })
        : await this.adapter.tabs.query({ currentWindow: true });
    windowId ??= normalizeWindowId(tabs[0]?.windowId);

    const pages = tabs
      .map(toPageTargetPageInfo)
      .filter((page): page is PageTargetPageInfo => page !== null);
    const activePage = pages.find((page) => page.active) ?? null;

    return {
      windowId: windowId ?? null,
      activePage,
      candidates: pages.filter((page) => page.operable),
    };
  }

  async verify(params?: { binding?: unknown }): Promise<PageTargetVerification> {
    const binding = normalizeBinding(params?.binding);

    let tab: Tab;
    try {
      tab = await this.adapter.tabs.get(binding.tabId);
    } catch {
      return { status: 'missing', binding };
    }

    const page = toPageTargetPageInfo(tab);
    if (!page) return { status: 'missing', binding };
    if (page.windowId !== binding.windowId) return { status: 'moved', binding, tab: page };
    if (!page.operable) return { status: 'restricted', binding, tab: page };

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

  /** 内容脚本执行前再次确认标签存在且是可操作网页。 */
  async assertOperable(tabId: number): Promise<void> {
    let tab: Tab;
    try {
      tab = await this.adapter.tabs.get(tabId);
    } catch {
      throw new Error(`目标标签页 ${tabId} 不存在`);
    }
    if (!isOperablePageUrl(tab.url)) {
      throw new Error(`目标标签页 ${tabId} 不是可操作的网页`);
    }
  }
}

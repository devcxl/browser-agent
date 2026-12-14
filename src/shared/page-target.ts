import type { Tab } from './types/browser';
import type { PageTargetPageInfo } from './types/page-target';

/**
 * 页面操作目标只接受普通 http(s) 网页。
 *
 * 扩展页、浏览器内部页、about:blank、file: 等都不保证有可用的内容脚本；
 * 把它们当作目标会让“看似选中”变成无法核实或越权操作，因此直接排除。
 */
export function isOperablePageUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** 把浏览器标签映射成低敏页面信息；没有数值 id 的标签不构成目标。 */
export function toPageTargetPageInfo(tab: Tab): PageTargetPageInfo | null {
  if (typeof tab.id !== 'number' || !Number.isFinite(tab.id)) return null;
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    title: tab.title ?? '',
    url: tab.url ?? '',
    active: tab.active === true,
    operable: isOperablePageUrl(tab.url),
  };
}

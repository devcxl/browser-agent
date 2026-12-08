import { EXPERT_API_DOMAINS } from './types/storage';
import type { ExpertApiDomain } from './types/storage';

export type BrowserType = 'chrome' | 'firefox';

/** 只有 Chromium 提供实现/权限的 Expert 域；Firefox 不注册对应工具，也不显示开关。 */
const CHROME_ONLY_EXPERT_DOMAINS: ReadonlySet<ExpertApiDomain> = new Set([
  'debugger',
  'declarativeNetRequest',
]);

export function isExpertDomainSupported(
  domain: ExpertApiDomain,
  browserType: BrowserType,
): boolean {
  return browserType === 'chrome' || !CHROME_ONLY_EXPERT_DOMAINS.has(domain);
}

/** 当前浏览器可用的 Expert 域；README 的 Expert 列表应与之一致。 */
export function getSupportedExpertDomains(browserType: BrowserType): ExpertApiDomain[] {
  return EXPERT_API_DOMAINS.filter((domain) => isExpertDomainSupported(domain, browserType));
}

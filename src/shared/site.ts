import { parse } from 'tldts';

/**
 * 站点解析结果。
 * - http(s)：key 为 eTLD+1（含私有后缀，如 user.github.io）；
 * - localhost / IP / 非 http(s)：key 为精确 origin（非 http(s) 无 origin 时用原始 URL）。
 */
export interface SiteContext {
  key: string;
  host: string;
  origin: string;
  scheme: string;
}

/** 从 URL 解析站点；无效 URL 返回 undefined（调用方按 fail closed 处理）。 */
export function resolveSiteFromUrl(rawUrl: string | undefined): SiteContext | undefined {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }

  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  const host = url.hostname.toLowerCase();
  const origin = url.origin;

  if (scheme !== 'http' && scheme !== 'https') {
    return { key: origin === 'null' ? rawUrl : origin, host, origin, scheme };
  }

  const parsed = parse(host, { allowPrivateDomains: true });
  const isLocal = host === 'localhost' || host.endsWith('.localhost') || parsed.isIp === true;
  const key = isLocal ? origin : (parsed.domain ?? host);

  return { key, host, origin, scheme };
}

/**
 * 解析 cookies 类动作的目标站点：`url` 优先，其次 `domain`。
 * 只接受参数里显式给出的目标，不回退到标签页，避免把「全浏览器 Cookie 读取」批准成某个站点；
 * 公共后缀（com / co.uk）一律拒绝，localhost 与 IP 例外；返回 undefined 由调用方 fail closed。
 */
export function resolveCookieSiteFromParams(
  params: Record<string, unknown> | undefined,
): SiteContext | undefined {
  const rawUrl = params?.url;
  const rawDomain = params?.domain;
  const hasUrl = typeof rawUrl === 'string';
  const hasDomain = typeof rawDomain === 'string' && rawDomain.trim().length > 0;

  const urlSite = hasUrl ? resolveCookieUrlSite(rawUrl) : undefined;
  if (hasUrl && !urlSite) return undefined;
  const domainSite = hasDomain ? resolveCookieDomainSite(rawDomain) : undefined;
  if (hasDomain && !domainSite) return undefined;

  // url 与 domain 同时存在时，二者必须指向同一 Cookie 作用域，否则实际读取范围可能超出批准范围。
  // localhost/IP 用精确 host 比较，避免 scheme/端口差异造成误判。
  if (urlSite && domainSite && cookieScopeKey(urlSite) !== cookieScopeKey(domainSite)) {
    return undefined;
  }
  return urlSite ?? domainSite;
}

function cookieScopeKey(site: SiteContext): string {
  const parsed = parse(site.host, { allowPrivateDomains: true });
  const isLocalHost =
    site.host === 'localhost' || site.host.endsWith('.localhost') || parsed.isIp === true;
  return isLocalHost ? site.host : site.key;
}

function resolveCookieUrlSite(url: string): SiteContext | undefined {
  const site = resolveSiteFromUrl(url);
  if (!site) return undefined;
  if (site.scheme !== 'http' && site.scheme !== 'https') return undefined;
  return isRegistrableCookieHost(site.host) ? site : undefined;
}

function resolveCookieDomainSite(domain: string): SiteContext | undefined {
  const rawHost = domain.trim().replace(/^\.+/, '').toLowerCase();
  const site = resolveSiteFromUrl(`https://${rawHost}`);
  if (!site) return undefined;
  return isRegistrableCookieHost(site.host) ? site : undefined;
}

/** Cookie 目标必须是可注册域（eTLD+1）或 localhost/IP，禁止公共后缀与单标签主机。 */
function isRegistrableCookieHost(host: string): boolean {
  const parsed = parse(host, { allowPrivateDomains: true });
  if (parsed.isIp === true) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return parsed.domain != null;
}

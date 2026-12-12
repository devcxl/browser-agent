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

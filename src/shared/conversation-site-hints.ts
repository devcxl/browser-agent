import type { ConversationSiteHint } from './types/conversation';

/** 每个会话最多展示的站点线索数：只作识别辅助，不承载权限或分组语义。 */
export const MAX_CONVERSATION_SITE_HINTS = 3;

/** 标题只用于徽标与悬停提示，截断避免把整段页面标题写进会话记录。 */
const MAX_TITLE_LENGTH = 80;

const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/**
 * 归一化站点线索：host 只保留小写主机名，去掉 `www.` 前缀；
 * 路径、端口、协议或空白一律视为无效（返回 null），由调用方跳过。
 */
export function normalizeSiteHint(input: {
  host: string;
  title?: string;
}): ConversationSiteHint | null {
  if (!input || typeof input.host !== 'string') return null;
  const host = input.host
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (!HOST_PATTERN.test(host)) return null;

  const title = typeof input.title === 'string' ? input.title.trim() : '';
  return title ? { host, title: Array.from(title).slice(0, MAX_TITLE_LENGTH).join('') } : { host };
}

/** 从网页 URL 提取站点线索；扩展页、受限页与非法 URL 不产生线索。 */
export function siteHintFromUrl(url: string, title?: string): ConversationSiteHint | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return normalizeSiteHint({ host: parsed.hostname, title });
}

/** 读取旧记录时过滤损坏值、按 host 去重并保持顺序。 */
export function normalizeSiteHints(value: unknown): ConversationSiteHint[] {
  if (!Array.isArray(value)) return [];
  const result: ConversationSiteHint[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const hint = normalizeSiteHint(item as { host: string; title?: string });
    if (!hint || result.some((existing) => existing.host === hint.host)) continue;
    result.push(hint);
    if (result.length >= MAX_CONVERSATION_SITE_HINTS) break;
  }
  return result;
}

/** 新线索排在前面；同一 host 只保留最新标题。 */
export function mergeSiteHint(
  existing: unknown,
  hint: ConversationSiteHint,
): ConversationSiteHint[] {
  const normalized = normalizeSiteHints(existing);
  return [hint, ...normalized.filter((item) => item.host !== hint.host)].slice(
    0,
    MAX_CONVERSATION_SITE_HINTS,
  );
}

/** 徽标文字：优先取页面标题首字（中文站点更像图标），否则取 host 首字母。 */
export function siteHintBadgeText(hint: ConversationSiteHint): string {
  const source = hint.title?.trim() || hint.host;
  const first = Array.from(source)[0] ?? '?';
  return first.toUpperCase();
}

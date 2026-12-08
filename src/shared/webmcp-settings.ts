import type { WebMcpSettings } from './types/webmcp';

export const DEFAULT_WEBMCP_SETTINGS: WebMcpSettings = {
  enabled: false,
  allowedOrigins: [],
};

const MAX_ORIGINS = 50;

/** 归一化站点 origin；只接受 http/https，去掉路径与查询。 */
export function normalizeWebMcpOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function normalizeWebMcpSettings(value: unknown): WebMcpSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_WEBMCP_SETTINGS };
  }
  const raw = value as Record<string, unknown>;
  const origins: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.allowedOrigins)) {
    for (const entry of raw.allowedOrigins) {
      const origin = normalizeWebMcpOrigin(entry);
      if (!origin || seen.has(origin)) continue;
      seen.add(origin);
      origins.push(origin);
      if (origins.length >= MAX_ORIGINS) break;
    }
  }
  return {
    enabled: raw.enabled === true,
    allowedOrigins: origins,
  };
}

/** 站点是否已授权消费 WebMCP 工具。 */
export function isWebMcpOriginAllowed(
  settings: WebMcpSettings,
  origin: string | undefined,
): boolean {
  const normalized = normalizeWebMcpOrigin(origin);
  return normalized !== undefined && settings.allowedOrigins.includes(normalized);
}

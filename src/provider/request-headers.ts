/** 用于标识单次会话的 provider 请求头。 */
export const PROVIDER_SESSION_HEADER = 'x-session-id';

export interface ProviderRequestOptions {
  /** 会话 ID；聊天请求使用 conversationId，非会话请求可使用临时会话标识 */
  sessionId?: string;
}

/** 为没有会话上下文的 provider 请求生成临时会话标识。 */
export function createRequestSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 合并 provider 额外请求头并注入会话标识。
 * 忽略调用方自带的大小写变体，避免重复或覆盖运行时的 x-session-id。
 */
export function buildProviderRequestHeaders(
  extraHeaders: Record<string, string> | undefined,
  sessionId?: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(extraHeaders ?? {})) {
    if (key.toLowerCase() === PROVIDER_SESSION_HEADER) continue;
    headers[key] = value;
  }
  const normalized = sessionId?.trim();
  if (normalized) headers[PROVIDER_SESSION_HEADER] = normalized;
  return headers;
}

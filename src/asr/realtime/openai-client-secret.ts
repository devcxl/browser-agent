/**
 * OpenAI Realtime 短期客户端凭证。
 *
 * 长期 API Key 只在后台使用：`POST /v1/realtime/client_secrets` 换 `ek_…`，
 * 文档侧只拿短期 value 建 WebRTC，长期 key 不进入 UI/LLM 上下文。
 */

export const OPENAI_DEFAULT_ENDPOINT = 'https://api.openai.com/v1';
export const OPENAI_DEFAULT_TRANSCRIPTION_MODEL = 'gpt-live-transcribe';

export interface OpenAiClientSecret {
  value: string;
  /** 过期时间（epoch ms）；接口缺省时 undefined */
  expiresAt?: number;
}

export class OpenAiRealtimeError extends Error {
  constructor(
    readonly code:
      | 'missing-key'
      | 'unauthorized'
      | 'rate-limit'
      | 'unavailable'
      | 'http'
      | 'invalid-response'
      | 'webrtc-unsupported'
      | 'connection-failed'
      | 'server'
      | 'canceled',
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'OpenAiRealtimeError';
  }
}

export interface ExchangeClientSecretOptions {
  apiKey: string;
  endpoint?: string;
  model?: string;
  /** 测试注入 */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

function resolveSessionUrl(endpoint?: string): string {
  const base = (endpoint ?? OPENAI_DEFAULT_ENDPOINT).trim().replace(/\/+$/, '');
  return `${base}/realtime/client_secrets`;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error ?? 'unknown');
}

/**
 * 构造 client_secrets 请求体。transcription 会话关闭服务端 VAD，由客户端判断句尾后 commit。
 */
export function buildClientSecretRequest(model = OPENAI_DEFAULT_TRANSCRIPTION_MODEL) {
  return {
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24_000 },
          transcription: { model },
          turn_detection: null,
        },
      },
    },
  };
}

export async function exchangeOpenAiClientSecret({
  apiKey,
  endpoint,
  model,
  fetch: fetchImpl = fetch,
  timeoutMs = 15_000,
}: ExchangeClientSecretOptions): Promise<OpenAiClientSecret> {
  if (!apiKey) {
    throw new OpenAiRealtimeError('missing-key', '未配置 OpenAI API Key');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
  try {
    const response = await fetchImpl(resolveSessionUrl(endpoint), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildClientSecretRequest(model)),
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new OpenAiRealtimeError(
          'unauthorized',
          'OpenAI API Key 无效或无权使用 Realtime',
          response.status,
        );
      }
      if (response.status === 429) {
        throw new OpenAiRealtimeError(
          'rate-limit',
          'OpenAI Realtime 请求过于频繁',
          response.status,
        );
      }
      if (response.status >= 500) {
        throw new OpenAiRealtimeError(
          'unavailable',
          'OpenAI Realtime 服务暂时不可用',
          response.status,
        );
      }
      throw new OpenAiRealtimeError(
        'http',
        `换取 Realtime 短期凭证失败 (HTTP ${response.status})`,
        response.status,
      );
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new OpenAiRealtimeError('invalid-response', 'OpenAI 短期凭证响应不是合法 JSON');
    }
    const record = payload as {
      value?: unknown;
      expires_at?: unknown;
      client_secret?: { value?: unknown; expires_at?: unknown };
    } | null;
    const value = record?.value ?? record?.client_secret?.value;
    if (typeof value !== 'string' || !value) {
      throw new OpenAiRealtimeError('invalid-response', 'OpenAI 短期凭证响应缺少 value');
    }
    const rawExpires = record?.expires_at ?? record?.client_secret?.expires_at;
    const expiresAt =
      typeof rawExpires === 'number' && Number.isFinite(rawExpires)
        ? rawExpires < 10_000_000_000
          ? rawExpires * 1000
          : rawExpires
        : undefined;

    return { value, ...(expiresAt !== undefined ? { expiresAt } : {}) };
  } catch (error) {
    if (error instanceof OpenAiRealtimeError) throw error;
    throw new OpenAiRealtimeError('unavailable', errorMessage(error));
  } finally {
    clearTimeout(timer);
  }
}

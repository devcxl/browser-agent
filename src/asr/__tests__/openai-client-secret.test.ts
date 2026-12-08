import { describe, it, expect, vi } from 'vitest';
import {
  OPENAI_DEFAULT_ENDPOINT,
  OpenAiRealtimeError,
  buildClientSecretRequest,
  exchangeOpenAiClientSecret,
} from '../realtime/openai-client-secret';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('exchangeOpenAiClientSecret', () => {
  it('用长期 key 换取 ek_ 并解析秒级过期时间', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ value: 'ek_123', expires_at: 1_800_000_000 }),
    );

    const result = await exchangeOpenAiClientSecret({ apiKey: 'sk-long', fetch: fetchMock });

    expect(result).toEqual({ value: 'ek_123', expiresAt: 1_800_000_000_000 });
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe(`${OPENAI_DEFAULT_ENDPOINT}/realtime/client_secrets`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-long');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual(buildClientSecretRequest());
  });

  it('支持嵌套 client_secret 与毫秒级 expires_at', async () => {
    const result = await exchangeOpenAiClientSecret({
      apiKey: 'k',
      endpoint: 'https://proxy.test/v1/',
      model: 'custom-model',
      fetch: async () =>
        jsonResponse({ client_secret: { value: 'ek_nested', expires_at: 1_800_000_000_000 } }),
    });

    expect(result).toEqual({ value: 'ek_nested', expiresAt: 1_800_000_000_000 });
  });

  it('缺少过期时间时只返回值', async () => {
    const result = await exchangeOpenAiClientSecret({
      apiKey: 'k',
      fetch: async () => jsonResponse({ value: 'ek_only' }),
    });
    expect(result).toEqual({ value: 'ek_only' });
  });

  it('请求体关闭服务端 VAD 并带模型', () => {
    expect(buildClientSecretRequest('m')).toEqual({
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { model: 'm' },
            turn_detection: null,
          },
        },
      },
    });
  });

  it('缺少 API Key 时不发请求', async () => {
    const fetchMock = vi.fn();
    await expect(
      exchangeOpenAiClientSecret({ apiKey: '', fetch: fetchMock }),
    ).rejects.toMatchObject({ code: 'missing-key' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [429, 'rate-limit'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [400, 'http'],
  ] as const)('HTTP %i 映射为 %s', async (status, code) => {
    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: async () => jsonResponse({ error: 'x' }, status),
      }),
    ).rejects.toMatchObject({ code, status });
  });

  it('非 JSON 或缺少 value 时报 invalid-response', async () => {
    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: async () => new Response('nope', { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: async () => jsonResponse({ expires_at: 1 }),
      }),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: async () => jsonResponse({ value: '' }),
      }),
    ).rejects.toMatchObject({ code: 'invalid-response' });
  });

  it('网络错误包装为 unavailable', async () => {
    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: (async () => {
          throw 'offline';
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'unavailable', message: 'offline' });
  });

  it('OpenAiRealtimeError 名称可用于区分', () => {
    const error = new OpenAiRealtimeError('server', 'x');
    expect(error.name).toBe('OpenAiRealtimeError');
    expect(error.code).toBe('server');
  });

  it('过期时间非数字时忽略', async () => {
    const result = await exchangeOpenAiClientSecret({
      apiKey: 'k',
      fetch: async () => jsonResponse({ value: 'ek', expires_at: 'soon' }),
    });
    expect(result).toEqual({ value: 'ek' });
  });

  it('非标准错误对象安全降级', async () => {
    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: (async () => {
          throw { code: 1 };
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'unavailable', message: '[object Object]' });

    await expect(
      exchangeOpenAiClientSecret({
        apiKey: 'k',
        fetch: (async () => {
          throw { message: 42 };
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

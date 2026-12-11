import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { QWEN_ASR_ENDPOINT, QWEN_ASR_MODEL } from '@/shared/asr-defaults';
import {
  normalizeQwenLanguage,
  QWEN_ASR_MAX_BYTES,
  QWEN_ASR_MAX_SECONDS,
  QwenAsrError,
  QwenFileAdapter,
} from '../adapters/qwen-file';
import type { TranscodeResult } from '../audio/transcode';

function provider(overrides: Partial<AsrProviderConfig> = {}): AsrProviderConfig {
  return {
    id: 'qwen',
    name: 'Qwen',
    kind: 'file',
    type: 'qwen',
    apiKey: 'dashscope-key',
    ...overrides,
  };
}

function converted(overrides: Partial<TranscodeResult> = {}): TranscodeResult {
  return {
    blob: new Blob(['wav'], { type: 'audio/wav' }),
    durationSeconds: 1,
    sampleRate: 16_000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeAdapter(
  overrides: Partial<AsrProviderConfig> = {},
  deps: { fetch?: typeof fetch; transcode?: () => Promise<TranscodeResult> } = {},
) {
  const fetchMock = vi.fn(
    deps.fetch ?? (async () => jsonResponse({ choices: [{ message: { content: 'hello' } }] })),
  );
  const transcode = vi.fn(deps.transcode ?? (async () => converted()));
  const adapter = new QwenFileAdapter(provider(overrides), {
    fetch: fetchMock as unknown as typeof fetch,
    transcode,
  });
  return { adapter, fetchMock, transcode };
}

describe('QwenFileAdapter', () => {
  it('把 WAV 以 Base64 Data URI 发到官方 chat/completions', async () => {
    const { adapter, fetchMock, transcode } = makeAdapter();

    await expect(adapter.transcribeFile({ audio: new Blob(['webm']) })).resolves.toEqual({
      text: 'hello',
    });
    expect(transcode).toHaveBeenCalled();

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${QWEN_ASR_ENDPOINT}/chat/completions`);
    expect(init).toMatchObject({ method: 'POST' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer dashscope-key');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      stream: boolean;
      messages: Array<{ content: Array<{ type: string; input_audio: { data: string } }> }>;
    };
    expect(body.model).toBe(QWEN_ASR_MODEL);
    expect(body.stream).toBe(false);
    expect(body.messages[0]!.content[0]!.type).toBe('input_audio');
    expect(body.messages[0]!.content[0]!.input_audio.data).toMatch(
      /^data:audio\/wav;base64,[A-Za-z0-9+/=]+$/,
    );
  });

  it('支持自定义 model、endpoint 与语言归一化', async () => {
    const { adapter, fetchMock } = makeAdapter({
      endpoint: 'https://dashscope.test/compatible-mode/v1/chat/completions/',
      model: 'qwen3-asr-flash-custom',
      language: 'zh-CN',
    });

    await adapter.transcribeFile({ audio: new Blob(['x']) });

    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://dashscope.test/compatible-mode/v1/chat/completions',
    );
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body)) as {
      model: string;
      asr_options?: { language?: string };
    };
    expect(body.model).toBe('qwen3-asr-flash-custom');
    expect(body.asr_options).toEqual({ language: 'zh' });
  });

  it('归一化已知语言，丢弃未知语言', () => {
    expect(normalizeQwenLanguage('zh-CN')).toBe('zh');
    expect(normalizeQwenLanguage('yue-CN')).toBe('yue');
    expect(normalizeQwenLanguage('EN_us')).toBe('en');
    expect(normalizeQwenLanguage('xx-YY')).toBeUndefined();
    expect(normalizeQwenLanguage(undefined)).toBeUndefined();
  });

  it('缺少 API Key 时不转码也不发请求', async () => {
    const { adapter, fetchMock, transcode } = makeAdapter({ apiKey: '' });

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'missing-key',
    });
    expect(transcode).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('超过时长或大小限制时拒绝上传', async () => {
    const long = makeAdapter(
      {},
      { transcode: async () => converted({ durationSeconds: QWEN_ASR_MAX_SECONDS + 1 }) },
    );
    await expect(long.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-long',
    });
    expect(long.fetchMock).not.toHaveBeenCalled();

    const large = makeAdapter(
      {},
      { transcode: async () => converted({ blob: { size: QWEN_ASR_MAX_BYTES + 1 } as Blob }) },
    );
    await expect(large.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-large',
    });
    expect(large.fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'format'],
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [408, 'upload-timeout'],
    [413, 'audio-too-large'],
    [429, 'rate-limit'],
    [503, 'unavailable'],
    [504, 'unavailable'],
    [500, 'http'],
  ])('HTTP %i 映射为 %s', async (status, code) => {
    const { adapter } = makeAdapter({}, { fetch: async () => jsonResponse({}, status) });

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code,
    });
  });

  it('返回结构非法时抛 invalid-response', async () => {
    const { adapter } = makeAdapter(
      {},
      { fetch: async () => jsonResponse({ choices: [{ message: { content: 1 } }] }) },
    );

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('转码失败映射为 format', async () => {
    const { adapter } = makeAdapter(
      {},
      {
        transcode: async () => {
          throw new Error('decode failed');
        },
      },
    );

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
      message: 'decode failed',
    });
  });

  it('网络错误映射为 network', async () => {
    const { adapter } = makeAdapter(
      {},
      {
        fetch: async () => {
          throw new Error('offline');
        },
      },
    );

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toBeInstanceOf(
      QwenAsrError,
    );
    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'network',
    });
  });

  it('请求超时映射为 upload-timeout', async () => {
    vi.useFakeTimers();
    const { adapter } = makeAdapter(
      { timeoutMs: 100 },
      {
        fetch: (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      },
    );

    const promise = adapter.transcribeFile({ audio: new Blob(['x']) });
    const expectation = expect(promise).rejects.toMatchObject({ code: 'upload-timeout' });
    await vi.advanceTimersByTimeAsync(100);
    await expectation;
    vi.useRealTimers();
  });

  it('外部取消映射为 canceled', async () => {
    const { adapter, fetchMock } = makeAdapter(
      {},
      {
        fetch: (_url, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      },
    );
    const controller = new AbortController();
    const promise = adapter.transcribeFile({
      audio: new Blob(['x']),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    controller.abort();

    await expect(promise).rejects.toMatchObject({ code: 'canceled' });
  });
});

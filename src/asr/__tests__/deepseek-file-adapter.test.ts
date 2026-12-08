import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import {
  DEEPSEEK_DEFAULT_ENDPOINT,
  DEEPSEEK_MAX_BYTES,
  DeepSeekAsrError,
  DeepSeekFileAdapter,
} from '../adapters/deepseek-file';
import type { TranscodeResult } from '../audio/transcode';

function provider(overrides: Partial<AsrProviderConfig> = {}): AsrProviderConfig {
  return {
    id: 'ds',
    name: 'DeepSeek',
    kind: 'file',
    type: 'deepseek',
    apiKey: 'sk-test',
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
  const fetchMock = vi.fn(deps.fetch ?? (async () => jsonResponse({ text: 'hello' })));
  const transcode = vi.fn(deps.transcode ?? (async () => converted()));
  const adapter = new DeepSeekFileAdapter(provider(overrides), {
    fetch: fetchMock as unknown as typeof fetch,
    transcode,
  });
  return { adapter, fetchMock, transcode };
}

describe('DeepSeekFileAdapter', () => {
  it('转码后以 multipart 上传 file 字段并返回文本', async () => {
    const { adapter, fetchMock, transcode } = makeAdapter();

    await expect(adapter.transcribeFile({ audio: new Blob(['webm']) })).resolves.toEqual({
      text: 'hello',
    });
    expect(transcode).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${DEEPSEEK_DEFAULT_ENDPOINT}/tools/asr`);
    expect(init).toMatchObject({ method: 'POST' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get('file')).toBeInstanceOf(File);
    expect((form.get('file') as File).name).toBe('audio.wav');
    expect((form.get('file') as File).type).toBe('audio/wav');
    expect(form.get('language')).toBeNull();
  });

  it('支持 base endpoint 与已指向 /tools/asr 的 endpoint', async () => {
    const first = makeAdapter({ endpoint: 'https://proxy.test/v1/' });
    await first.adapter.transcribeFile({ audio: new Blob(['x']) });
    expect(first.fetchMock.mock.calls[0]![0]).toBe('https://proxy.test/v1/tools/asr');

    const second = makeAdapter({ endpoint: 'https://proxy.test/v1/tools/asr/' });
    await second.adapter.transcribeFile({ audio: new Blob(['x']) });
    expect(second.fetchMock.mock.calls[0]![0]).toBe('https://proxy.test/v1/tools/asr');
  });

  it('缺少 API Key 时不转码也不发请求', async () => {
    const { adapter, fetchMock, transcode } = makeAdapter({ apiKey: '' });
    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'missing-key',
    });
    expect(transcode).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('超过 120 秒或 8 MiB 时拒绝上传', async () => {
    const long = makeAdapter({}, { transcode: async () => converted({ durationSeconds: 121 }) });
    await expect(long.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-long',
    });
    expect(long.fetchMock).not.toHaveBeenCalled();

    const large = makeAdapter(
      {},
      {
        transcode: async () => converted({ blob: { size: DEEPSEEK_MAX_BYTES + 1 } as Blob }),
      },
    );
    await expect(large.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-large',
    });
    expect(large.fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'format'],
    [408, 'upload-timeout'],
    [413, 'audio-too-large'],
    [429, 'rate-limit'],
    [503, 'unavailable'],
    [504, 'unavailable'],
    [500, 'http'],
  ])('HTTP %i 映射为 %s', async (status, code) => {
    const { adapter } = makeAdapter(
      {},
      { fetch: async () => jsonResponse({ error: 'x' }, status) },
    );
    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code,
      status,
    });
  });

  it('非 JSON 响应或缺少 text 时报 invalid-response', async () => {
    const badJson = makeAdapter(
      {},
      {
        fetch: async () =>
          new Response('not json', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
      },
    );
    await expect(badJson.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'invalid-response',
    });

    const noText = makeAdapter({}, { fetch: async () => jsonResponse({ duration_ms: 1 }) });
    await expect(noText.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('转码失败包装为 format，DeepSeekAsrError 原样抛出', async () => {
    const failed = makeAdapter(
      {},
      {
        transcode: async () => {
          throw new Error('decode failed');
        },
      },
    );
    await expect(failed.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
      message: 'decode failed',
    });

    const custom = makeAdapter(
      {},
      {
        transcode: async () => {
          throw new DeepSeekAsrError('audio-too-long', 'too long');
        },
      },
    );
    await expect(custom.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-long',
    });
  });

  it('网络错误与外部取消传递到 signal', async () => {
    const network = makeAdapter(
      {},
      {
        fetch: (async () => {
          throw new Error('offline');
        }) as unknown as typeof fetch,
      },
    );
    await expect(network.adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'network',
      message: 'offline',
    });

    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const aborted = makeAdapter(
      {},
      {
        fetch: (async (_url: string, init: RequestInit) => {
          expect((init.signal as AbortSignal).aborted).toBe(true);
          return jsonResponse({ text: 'x' });
        }) as unknown as typeof fetch,
      },
    );
    await aborted.adapter.transcribeFile({
      audio: new Blob(['x']),
      signal: controller.signal,
    });
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { DOUBAO_ASR_ENDPOINT, DOUBAO_ASR_MODEL } from '@/shared/asr-defaults';
import { DOUBAO_MAX_BYTES, DoubaoAsrError, DoubaoFileAdapter } from '../adapters/doubao-file';
import type { TranscodeResult } from '../audio/transcode';

function provider(overrides: Partial<AsrProviderConfig> = {}): AsrProviderConfig {
  return {
    id: 'doubao',
    name: 'Doubao',
    kind: 'file',
    type: 'doubao',
    apiKey: 'ark-key',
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
  const adapter = new DoubaoFileAdapter(provider(overrides), {
    fetch: fetchMock as unknown as typeof fetch,
    transcode,
  });
  return { adapter, fetchMock, transcode };
}

describe('DoubaoFileAdapter', () => {
  it('转码后以 multipart 上传到方舟官方转写端点', async () => {
    const { adapter, fetchMock, transcode } = makeAdapter();

    await expect(adapter.transcribeFile({ audio: new Blob(['webm']) })).resolves.toEqual({
      text: 'hello',
    });
    expect(transcode).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${DOUBAO_ASR_ENDPOINT}/audio/transcriptions`);
    expect(init).toMatchObject({ method: 'POST' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer ark-key');
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get('file')).toBeInstanceOf(File);
    expect((form.get('file') as File).name).toBe('audio.wav');
    expect((form.get('file') as File).type).toBe('audio/wav');
    expect(form.get('model')).toBe(DOUBAO_ASR_MODEL);
  });

  it('支持自定义 model 与已指向 /audio/transcriptions 的 endpoint', async () => {
    const { adapter, fetchMock } = makeAdapter({
      endpoint: 'https://ark.test/api/v3/audio/transcriptions/',
      model: 'ep-asr',
    });

    await adapter.transcribeFile({ audio: new Blob(['x']) });

    expect(fetchMock.mock.calls[0]![0]).toBe('https://ark.test/api/v3/audio/transcriptions');
    const form = (fetchMock.mock.calls[0]![1] as RequestInit).body as FormData;
    expect(form.get('model')).toBe('ep-asr');
  });

  it('缺少 API Key 时不转码也不发请求', async () => {
    const { adapter, fetchMock, transcode } = makeAdapter({ apiKey: '' });

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'missing-key',
    });
    expect(transcode).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('超过大小限制时拒绝上传', async () => {
    const { adapter, fetchMock } = makeAdapter(
      {},
      {
        transcode: async () => converted({ blob: { size: DOUBAO_MAX_BYTES + 1 } as Blob }),
      },
    );

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-large',
    });
    expect(fetchMock).not.toHaveBeenCalled();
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
    const { adapter } = makeAdapter({}, { fetch: async () => jsonResponse({ text: 1 }) });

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
      DoubaoAsrError,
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

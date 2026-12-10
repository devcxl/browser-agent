import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AsrTranscriptionClient, type AsrTranscriptionConfig } from '../transcription-client';
import { transcribe } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';

vi.mock('ai', () => ({
  transcribe: vi.fn(),
}));

vi.mock('@ai-sdk/openai', () => ({
  createOpenAI: vi.fn(),
}));

const mockTranscribe = vi.mocked(transcribe);
const mockCreateOpenAI = vi.mocked(createOpenAI);

function makeConfig(overrides: Partial<AsrTranscriptionConfig> = {}): AsrTranscriptionConfig {
  return {
    endpoint: 'https://api.test.com',
    apiKey: 'sk-test-key',
    model: 'whisper-1',
    ...overrides,
  };
}

function makeAudioBlob(): Blob {
  return new Blob(['fake-audio-data'], { type: 'audio/webm' });
}

function mockFetchPending() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(
    (_url, init) =>
      new Promise<Response>((_, reject) => {
        const signal = init?.signal as AbortSignal;
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
}

function mockTranscribePending() {
  mockTranscribe.mockImplementation(
    (({ abortSignal }: { abortSignal?: AbortSignal }) =>
      new Promise((_, reject) => {
        if (!abortSignal) return;
        if (abortSignal.aborted) {
          reject(abortSignal.reason);
          return;
        }
        abortSignal.addEventListener('abort', () => reject(abortSignal.reason), { once: true });
      })) as never,
  );
}

function mockTranscribeOk(text: string) {
  mockTranscribe.mockResolvedValue({ text } as never);
}

describe('AsrTranscriptionClient', () => {
  let client: AsrTranscriptionClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new AsrTranscriptionClient(makeConfig());
    mockCreateOpenAI.mockReturnValue({
      transcription: vi.fn().mockReturnValue({}),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('调用 AI SDK transcribe() 并返回文本', async () => {
    mockTranscribeOk('Hello from SDK');

    await expect(client.transcribe(makeAudioBlob())).resolves.toBe('Hello from SDK');
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
  });

  it('传递 Uint8Array 音频与 AbortSignal', async () => {
    mockTranscribeOk('ok');

    await client.transcribe(makeAudioBlob());

    const callArgs = mockTranscribe.mock.calls[0]![0];
    expect(callArgs.model).toBeDefined();
    expect(callArgs.audio).toBeInstanceOf(Uint8Array);
    expect(callArgs.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('把 endpoint / apiKey / headers 交给 createOpenAI', async () => {
    mockTranscribeOk('ok');
    const sdkClient = new AsrTranscriptionClient(
      makeConfig({
        endpoint: 'https://custom.api.com',
        apiKey: 'sk-custom',
        extraHeaders: { 'X-Custom': 'val' },
      }),
    );

    await sdkClient.transcribe(makeAudioBlob());

    expect(mockCreateOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'sk-custom',
        baseURL: 'https://custom.api.com',
        headers: { 'X-Custom': 'val' },
      }),
    );
  });

  it('传递模型名给 transcription()', async () => {
    mockTranscribeOk('ok');
    await new AsrTranscriptionClient(makeConfig({ model: 'whisper-3' })).transcribe(
      makeAudioBlob(),
    );

    const provider = mockCreateOpenAI.mock.results[0]?.value as never as {
      transcription: ReturnType<typeof vi.fn>;
    };
    expect(provider.transcription).toHaveBeenCalledWith('whisper-3');
  });

  it('缺少模型时拒绝', async () => {
    await expect(
      new AsrTranscriptionClient(makeConfig({ model: '' })).transcribe(makeAudioBlob()),
    ).rejects.toThrow('未配置 ASR 识别模型');
  });

  it('超时中止请求', async () => {
    vi.useFakeTimers();
    mockTranscribePending();

    const promise = new AsrTranscriptionClient(makeConfig({ timeoutMs: 100 })).transcribe(
      makeAudioBlob(),
    );
    vi.advanceTimersByTime(100);

    await expect(promise).rejects.toThrow('请求超时');
    vi.useRealTimers();
  });

  it('外部 AbortSignal 已中止时立即取消', async () => {
    mockTranscribePending();
    const controller = new AbortController();
    controller.abort(new Error('stop now'));

    await expect(client.transcribe(makeAudioBlob(), controller.signal)).rejects.toThrow(
      /stop now/,
    );
  });

  it('外部 AbortSignal 中止请求', async () => {
    mockTranscribePending();
    const controller = new AbortController();

    const promise = client.transcribe(makeAudioBlob(), controller.signal);
    controller.abort();

    await expect(promise).rejects.toThrow(/aborted/i);
  });

  it('保留 AI SDK 错误', async () => {
    mockTranscribe.mockRejectedValue(new Error('SDK transcription failed'));

    await expect(client.transcribe(makeAudioBlob())).rejects.toThrow('SDK transcription failed');
  });

  it('checkHealth 成功返回 true', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));

    await expect(client.checkHealth()).resolves.toBe(true);
    expect(fetchSpy.mock.calls[0]![0]).toBe('https://api.test.com/models');
    expect(fetchSpy.mock.calls[0]![1]).toMatchObject({
      method: 'GET',
      headers: { Authorization: 'Bearer sk-test-key' },
    });
  });

  it('checkHealth 缺 base 时不发起 fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const bare = new AsrTranscriptionClient(makeConfig({ endpoint: undefined }));

    await expect(bare.checkHealth()).resolves.toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('checkHealth 归一化尾斜杠且不重复 /v1 前缀', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));

    await new AsrTranscriptionClient(makeConfig({ endpoint: 'https://api.test.com///' })).checkHealth();
    expect(fetchSpy.mock.calls[0]![0]).toBe('https://api.test.com/models');

    await new AsrTranscriptionClient(
      makeConfig({ endpoint: 'https://api.test.com/v1' }),
    ).checkHealth();
    expect(fetchSpy.mock.calls[1]![0]).toBe('https://api.test.com/v1/models');
  });

  it('checkHealth 空 Key 不带 Authorization，401 返回 false', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(
      new AsrTranscriptionClient(makeConfig({ apiKey: '' })).checkHealth(),
    ).resolves.toBe(true);
    const init = fetchSpy.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();

    await expect(client.checkHealth()).resolves.toBe(false);
  });

  it('checkHealth 超时返回 false', async () => {
    vi.useFakeTimers();
    mockFetchPending();

    const promise = client.checkHealth();
    vi.advanceTimersByTime(10_000);

    await expect(promise).resolves.toBe(false);
    vi.useRealTimers();
  });
});

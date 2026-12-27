import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '@/shared/types';

const h = vi.hoisted(() => ({
  streamText: vi.fn(),
  createLanguageModel: vi.fn(),
  isApiCallError: vi.fn(),
}));

vi.mock('ai', () => ({
  streamText: h.streamText,
  APICallError: { isInstance: h.isApiCallError },
}));

vi.mock('../language-model', () => ({
  createLanguageModel: h.createLanguageModel,
}));

import { testProviderConnection } from '../connection-test';

function makeConfig(): ProviderConfig {
  return {
    id: 'test-provider',
    name: 'Test',
    npm: '@ai-sdk/openai-compatible',
    api: 'https://host/v1',
    apiKey: 'sk-secret',
    isLocal: false,
  };
}

function mockStream(
  partsFactory: (options: { abortSignal: AbortSignal }) => AsyncIterable<unknown>,
) {
  h.streamText.mockImplementation((options: { abortSignal: AbortSignal }) => ({
    fullStream: partsFactory(options),
  }));
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

describe('testProviderConnection 分支覆盖', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.isApiCallError.mockReturnValue(false);
    h.createLanguageModel.mockResolvedValue({ modelId: 'mock-model' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('modelId 为 undefined 时返回 missing-model 且不创建模型', async () => {
    const result = await testProviderConnection(makeConfig(), undefined);

    expect(result).toEqual({ ok: false, reason: 'missing-model' });
    expect(h.createLanguageModel).not.toHaveBeenCalled();
    expect(h.streamText).not.toHaveBeenCalled();
  });

  it('超时后收到 error part 归类为 timeout', async () => {
    mockStream(({ abortSignal }) =>
      (async function* () {
        await waitForAbort(abortSignal);
        yield { type: 'error', error: new Error('late failure') };
      })(),
    );

    const result = await testProviderConnection(makeConfig(), 'model', { timeoutMs: 5 });

    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });

  it('非超时状态收到 abort part 归类为 request-failed', async () => {
    mockStream(() =>
      (async function* () {
        yield { type: 'abort' };
      })(),
    );

    const result = await testProviderConnection(makeConfig(), 'model');

    expect(result).toEqual({ ok: false, reason: 'request-failed' });
  });

  it('流完整结束但计时器已超时仍返回 timeout', async () => {
    mockStream(({ abortSignal }) =>
      (async function* () {
        yield { type: 'text-delta', text: 'OK' };
        await waitForAbort(abortSignal);
        yield { type: 'finish', finishReason: 'stop' };
      })(),
    );

    const result = await testProviderConnection(makeConfig(), 'model', { timeoutMs: 5 });

    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });

  it('流正常结束但 finishReason 非 stop/length 返回 request-failed', async () => {
    mockStream(() =>
      (async function* () {
        yield { type: 'text-delta', text: 'OK' };
        yield { type: 'finish', finishReason: 'other' };
      })(),
    );

    const result = await testProviderConnection(makeConfig(), 'model');

    expect(result).toEqual({ ok: false, reason: 'request-failed' });
  });

  it('流未产生 finish 时返回 request-failed', async () => {
    mockStream(() =>
      (async function* () {
        yield { type: 'text-delta', text: 'OK' };
      })(),
    );

    const result = await testProviderConnection(makeConfig(), 'model');

    expect(result).toEqual({ ok: false, reason: 'request-failed' });
  });

  it('error part 携带 API 错误时按状态码分类', async () => {
    h.isApiCallError.mockReturnValue(true);
    const apiError = { statusCode: 403 };
    mockStream(() =>
      (async function* () {
        yield { type: 'error', error: apiError };
      })(),
    );

    const auth = await testProviderConnection(makeConfig(), 'model');
    expect(auth).toEqual({ ok: false, reason: 'auth' });

    h.isApiCallError.mockReturnValue(false);
    mockStream(() =>
      (async function* () {
        yield { type: 'error', error: new Error('plain') };
      })(),
    );
    const failed = await testProviderConnection(makeConfig(), 'model');
    expect(failed).toEqual({ ok: false, reason: 'request-failed' });
  });

  it('createLanguageModel 拒绝时折叠为 request-failed', async () => {
    h.createLanguageModel.mockRejectedValue(new Error('model init failed'));

    const result = await testProviderConnection(makeConfig(), 'model');

    expect(result).toEqual({ ok: false, reason: 'request-failed' });
  });

  it('createLanguageModel 在超时后才拒绝时归类为 timeout', async () => {
    h.createLanguageModel.mockImplementation(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 30));
      throw new Error('late init');
    });

    const result = await testProviderConnection(makeConfig(), 'model', { timeoutMs: 5 });

    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { DeepSeekFileAdapter } from '../adapters/deepseek-file';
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

describe('DeepSeekFileAdapter 分支覆盖', () => {
  it('未注入 transcode 时使用默认转码函数（缺 key 提前返回）', async () => {
    const adapter = new DeepSeekFileAdapter(provider({ apiKey: '' }));

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'missing-key',
    });
  });

  it('未注入 transcode 且存在 key 时调用默认转码，失败归一化为 format', async () => {
    const adapter = new DeepSeekFileAdapter(provider());

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
    });
  });

  it('转码抛出的非标准错误正确归一化消息', async () => {
    const withMessageObject = new DeepSeekFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw { message: 42 };
      },
    });
    await expect(
      withMessageObject.transcribeFile({ audio: new Blob(['x']) }),
    ).rejects.toMatchObject({ code: 'format', message: '[object Object]' });

    const withString = new DeepSeekFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw 'boom';
      },
    });
    await expect(withString.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
      message: 'boom',
    });

    const withUndefined = new DeepSeekFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw undefined;
      },
    });
    await expect(withUndefined.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
      message: 'unknown',
    });
  });

  it('未取消的 signal 会注册中止监听并正常完成', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal?.aborted).toBe(false);
      return jsonResponse({ text: 'hello' });
    });
    const adapter = new DeepSeekFileAdapter(provider(), {
      fetch: fetchMock as unknown as typeof fetch,
      transcode: async () => converted(),
    });

    await expect(
      adapter.transcribeFile({ audio: new Blob(['x']), signal: controller.signal }),
    ).resolves.toEqual({ text: 'hello' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

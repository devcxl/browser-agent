import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { DoubaoAsrError, DoubaoFileAdapter } from '../adapters/doubao-file';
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

describe('DoubaoFileAdapter 分支覆盖', () => {
  it('未注入 transcode 时使用默认转码函数（缺 key 提前返回）', async () => {
    const adapter = new DoubaoFileAdapter(provider({ apiKey: '' }));

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'missing-key',
    });
  });

  it('未注入 transcode 且存在 key 时调用默认转码，失败归一化为 format', async () => {
    const adapter = new DoubaoFileAdapter(provider());

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
    });
  });

  it('转码抛出的非标准错误正确归一化消息', async () => {
    const withMessageObject = new DoubaoFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw { message: 42 };
      },
    });
    await expect(
      withMessageObject.transcribeFile({ audio: new Blob(['x']) }),
    ).rejects.toMatchObject({ code: 'format', message: '[object Object]' });

    const withString = new DoubaoFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw 'boom';
      },
    });
    await expect(withString.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
      message: 'boom',
    });

    const withUndefined = new DoubaoFileAdapter(provider(), {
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

  it('转码抛出 DoubaoAsrError 时原样透传', async () => {
    const original = new DoubaoAsrError('format', 'custom failure');
    const adapter = new DoubaoFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw original;
      },
    });

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toBe(original);
  });

  it('调用前已取消的 signal 会立即中止请求并映射为 canceled', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop now'));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal?.aborted).toBe(true);
      throw new Error('aborted');
    });
    const adapter = new DoubaoFileAdapter(provider(), {
      fetch: fetchMock as unknown as typeof fetch,
      transcode: async () => converted(),
    });

    await expect(
      adapter.transcribeFile({ audio: new Blob(['x']), signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'canceled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

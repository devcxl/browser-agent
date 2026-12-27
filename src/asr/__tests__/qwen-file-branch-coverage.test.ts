import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { QwenAsrError, QwenFileAdapter } from '../adapters/qwen-file';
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

describe('QwenFileAdapter 分支覆盖', () => {
  it('未注入 transcode 时使用默认转码函数（缺 key 提前返回）', async () => {
    const adapter = new QwenFileAdapter(provider({ apiKey: '' }));

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'missing-key',
    });
  });

  it('未注入 transcode 且存在 key 时调用默认转码，失败归一化为 format', async () => {
    const adapter = new QwenFileAdapter(provider());

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
    });
  });

  it('转码抛出的非标准错误正确归一化消息', async () => {
    const withMessageObject = new QwenFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw { message: 42 };
      },
    });
    await expect(
      withMessageObject.transcribeFile({ audio: new Blob(['x']) }),
    ).rejects.toMatchObject({ code: 'format', message: '[object Object]' });

    const withString = new QwenFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw 'boom';
      },
    });
    await expect(withString.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'format',
      message: 'boom',
    });

    const withUndefined = new QwenFileAdapter(provider(), {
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

  it('转码抛出 QwenAsrError 时原样透传', async () => {
    const original = new QwenAsrError('format', 'custom failure');
    const adapter = new QwenFileAdapter(provider(), {
      fetch: vi.fn() as unknown as typeof fetch,
      transcode: async () => {
        throw original;
      },
    });

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toBe(original);
  });

  it('Base64 后超过上限时拒绝上传', async () => {
    const bytes = new Uint8Array(8 * 1024 * 1024);
    const blob = {
      size: bytes.byteLength,
      arrayBuffer: async () => bytes.buffer,
    } as unknown as Blob;
    const fetchMock = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: 'ok' } }] }),
    );
    const adapter = new QwenFileAdapter(provider(), {
      fetch: fetchMock as unknown as typeof fetch,
      transcode: async () => converted({ blob }),
    });

    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toMatchObject({
      code: 'audio-too-large',
      message: '音频 Base64 后超过 10 MiB',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('调用前已取消的 signal 会立即中止请求并映射为 canceled', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop now'));
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal?.aborted).toBe(true);
      throw new Error('aborted');
    });
    const adapter = new QwenFileAdapter(provider(), {
      fetch: fetchMock as unknown as typeof fetch,
      transcode: async () => converted(),
    });

    await expect(
      adapter.transcribeFile({ audio: new Blob(['x']), signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'canceled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

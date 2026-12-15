import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import type { TranscodeResult } from '../audio/transcode';
import { DeepSeekFileAdapter } from '../adapters/deepseek-file';
import { DoubaoFileAdapter } from '../adapters/doubao-file';
import { QwenFileAdapter } from '../adapters/qwen-file';

const converted: TranscodeResult = {
  blob: new Blob(['wav'], { type: 'audio/wav' }),
  durationSeconds: 1,
  sampleRate: 16_000,
};

function provider(type: AsrProviderConfig['type'], endpoint: string): AsrProviderConfig {
  return {
    id: `${type}-id`,
    name: type,
    kind: 'file',
    type,
    endpoint,
    apiKey: 'sk-test',
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ASR 适配器默认 fetch 绑定', () => {
  it.each([
    [
      'deepseek',
      () =>
        new DeepSeekFileAdapter(provider('deepseek', 'https://deepseek.test/v1'), {
          transcode: async () => converted,
        }),
      { text: 'deepseek-ok' },
    ],
    [
      'doubao',
      () =>
        new DoubaoFileAdapter(provider('doubao', 'https://doubao.test/v1'), {
          transcode: async () => converted,
        }),
      { text: 'doubao-ok' },
    ],
    [
      'qwen',
      () =>
        new QwenFileAdapter(provider('qwen', 'https://qwen.test/v1'), {
          transcode: async () => converted,
        }),
      { choices: [{ message: { content: 'qwen-ok' } }] },
    ],
  ])(
    '%s 默认 fetch 以全局对象 this 调用，避免浏览器 Illegal invocation',
    async (_type, createAdapter, payload) => {
      const calls: Array<{ thisArg: unknown; url: string }> = [];
      const strictFetch = function (
        this: unknown,
        input: RequestInfo | URL,
        _init?: RequestInit,
      ): Promise<Response> {
        calls.push({ thisArg: this, url: String(input) });
        if (this !== globalThis) {
          return Promise.reject(new TypeError('Illegal invocation'));
        }
        return Promise.resolve(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      };
      vi.stubGlobal('fetch', strictFetch);
      const adapter = createAdapter();

      await expect(adapter.transcribeFile({ audio: new Blob(['audio']) })).resolves.toEqual({
        text: expect.stringMatching(/-ok$/),
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.thisArg).toBe(globalThis);
    },
  );
});

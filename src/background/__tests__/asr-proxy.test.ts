import { describe, it, expect, vi } from 'vitest';
import type { AsrSettings } from '@/shared/types/asr';
import { AsrProxy } from '../asr-proxy';

function settings(overrides: Partial<AsrSettings> = {}): AsrSettings {
  return {
    defaultEngine: 'provider',
    providers: [
      {
        id: 'oai',
        name: 'OpenAI Realtime',
        kind: 'streaming',
        type: 'openai-realtime',
        apiKey: 'sk-long',
        endpoint: 'https://proxy.test/v1',
        model: 'gpt-live-transcribe',
        timeoutMs: 5000,
      },
    ],
    providerId: 'oai',
    ...overrides,
  };
}

function makeProxy(overrides: Partial<AsrSettings> = {}) {
  const exchange = vi.fn(async () => ({ value: 'ek_123', expiresAt: 123 }));
  const proxy = new AsrProxy({
    getSettings: async () => settings(overrides),
    exchange,
  });
  return { proxy, exchange };
}

describe('AsrProxy.openAiClientSecret', () => {
  it('用后台配置换取短期凭证并返回模型，不泄露长期 key', async () => {
    const { proxy, exchange } = makeProxy();

    await expect(proxy.openAiClientSecret({ providerId: 'oai' })).resolves.toEqual({
      value: 'ek_123',
      expiresAt: 123,
      model: 'gpt-live-transcribe',
    });
    expect(exchange).toHaveBeenCalledWith({
      apiKey: 'sk-long',
      endpoint: 'https://proxy.test/v1',
      model: 'gpt-live-transcribe',
      timeoutMs: 5000,
    });
  });

  it('缺省模型使用 gpt-live-transcribe', async () => {
    const { proxy } = makeProxy({
      providers: [
        {
          id: 'oai',
          name: 'OpenAI',
          kind: 'streaming',
          type: 'openai-realtime',
          apiKey: 'k',
        },
      ],
    });
    await expect(proxy.openAiClientSecret({ providerId: 'oai' })).resolves.toMatchObject({
      model: 'gpt-live-transcribe',
    });
  });

  it('拒绝缺失/未知/类型不符的 Provider', async () => {
    const { proxy } = makeProxy();
    await expect(proxy.openAiClientSecret({})).rejects.toMatchObject({
      code: 'invalid-response',
    });
    await expect(proxy.openAiClientSecret({ providerId: 'nope' })).rejects.toMatchObject({
      code: 'invalid-response',
    });

    const wrong = makeProxy({
      providers: [{ id: 'ds', name: 'DeepSeek', kind: 'file', type: 'deepseek', apiKey: 'k' }],
    });
    await expect(wrong.proxy.openAiClientSecret({ providerId: 'ds' })).rejects.toMatchObject({
      code: 'invalid-response',
    });
  });

  it('缺少长期 Key 时拒绝', async () => {
    const { proxy, exchange } = makeProxy({
      providers: [{ id: 'oai', name: 'OpenAI', kind: 'streaming', type: 'openai-realtime' }],
    });
    await expect(proxy.openAiClientSecret({ providerId: 'oai' })).rejects.toMatchObject({
      code: 'missing-key',
    });
    expect(exchange).not.toHaveBeenCalled();
  });

  it('换取失败向上抛出', async () => {
    const proxy = new AsrProxy({
      getSettings: async () => settings(),
      exchange: async () => {
        throw new Error('upstream down');
      },
    });
    await expect(proxy.openAiClientSecret({ providerId: 'oai' })).rejects.toThrow('upstream down');
  });
});

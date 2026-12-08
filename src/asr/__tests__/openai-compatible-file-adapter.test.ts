import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import type { ProviderConfig } from '@/shared/types';
import { DeepSeekFileAdapter } from '../adapters/deepseek-file';
import { OpenAiCompatibleFileAdapter } from '../adapters/openai-compatible-file';
import { createAsrAdapter } from '../index';

const provider: AsrProviderConfig = {
  id: 'a1',
  name: 'OpenAI-compatible',
  kind: 'file',
  type: 'openai-compatible',
  endpoint: 'https://api.test/v1',
  apiKey: 'sk-test',
  model: 'whisper-1',
  timeoutMs: 5000,
};

describe('OpenAiCompatibleFileAdapter', () => {
  it('把 ASR 配置映射为 SttClient 配置并返回文本', async () => {
    const transcribe = vi.fn().mockResolvedValue('hello world');
    const adapter = new OpenAiCompatibleFileAdapter(provider, transcribe);
    const audio = new Blob(['audio']);

    const result = await adapter.transcribeFile({ audio });

    expect(result).toEqual({ text: 'hello world' });
    expect(adapter.capabilities).toEqual({ interimResults: false, streaming: false });
    expect(adapter.kind).toBe('file');
    expect(transcribe).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'a1',
        name: 'OpenAI-compatible',
        apiKey: 'sk-test',
        isLocal: false,
        api: 'https://api.test/v1',
        endpoint: 'https://api.test/v1',
        sttModel: 'whisper-1',
        timeoutMs: 5000,
      } satisfies Partial<ProviderConfig>),
      audio,
      undefined,
    );
  });

  it('没有 endpoint/timeout 时不传对应字段', async () => {
    const transcribe = vi.fn().mockResolvedValue('x');
    const adapter = new OpenAiCompatibleFileAdapter(
      { ...provider, endpoint: undefined, timeoutMs: undefined },
      transcribe,
    );

    await adapter.transcribeFile({ audio: new Blob(['a']) });

    const config = transcribe.mock.calls[0]![0] as Record<string, unknown>;
    expect(config).not.toHaveProperty('api');
    expect(config).not.toHaveProperty('endpoint');
    expect(config).not.toHaveProperty('timeoutMs');
  });

  it('缺少模型时拒绝', async () => {
    const adapter = new OpenAiCompatibleFileAdapter({ ...provider, model: undefined }, vi.fn());
    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toThrow(
      '未配置 ASR 模型',
    );
  });

  it('工厂只创建已实现的适配器', () => {
    expect(createAsrAdapter(provider)).toBeInstanceOf(OpenAiCompatibleFileAdapter);
    expect(createAsrAdapter({ ...provider, type: 'deepseek' })).toBeInstanceOf(
      DeepSeekFileAdapter,
    );
    expect(
      createAsrAdapter({ ...provider, type: 'openai-realtime', kind: 'streaming' }),
    ).toBeNull();
  });
});

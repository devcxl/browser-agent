import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { DeepSeekFileAdapter } from '../adapters/deepseek-file';
import { DoubaoFileAdapter } from '../adapters/doubao-file';
import { OpenAiCompatibleFileAdapter } from '../adapters/openai-compatible-file';
import { QwenFileAdapter } from '../adapters/qwen-file';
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
  it('把 ASR 配置直接交给转写函数并返回文本', async () => {
    const transcribe = vi.fn().mockResolvedValue('hello world');
    const adapter = new OpenAiCompatibleFileAdapter(provider, transcribe);
    const audio = new Blob(['audio']);

    const result = await adapter.transcribeFile({ audio });

    expect(result).toEqual({ text: 'hello world' });
    expect(adapter.capabilities).toEqual({ interimResults: false, streaming: false });
    expect(adapter.kind).toBe('file');
    expect(transcribe).toHaveBeenCalledWith(provider, audio, undefined);
  });

  it('缺少模型时拒绝', async () => {
    const adapter = new OpenAiCompatibleFileAdapter({ ...provider, model: undefined }, vi.fn());
    await expect(adapter.transcribeFile({ audio: new Blob(['x']) })).rejects.toThrow(
      '未配置 ASR 模型',
    );
  });

  it('工厂只创建已实现的适配器', () => {
    expect(createAsrAdapter(provider)).toBeInstanceOf(OpenAiCompatibleFileAdapter);
    expect(createAsrAdapter({ ...provider, type: 'deepseek' })).toBeInstanceOf(DeepSeekFileAdapter);
    expect(createAsrAdapter({ ...provider, type: 'doubao' })).toBeInstanceOf(DoubaoFileAdapter);
    expect(createAsrAdapter({ ...provider, type: 'qwen' })).toBeInstanceOf(QwenFileAdapter);
    expect(
      createAsrAdapter({ ...provider, type: 'openai-realtime', kind: 'streaming' }),
    ).toBeNull();
  });
});

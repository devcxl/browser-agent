import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';

const ctor = vi.hoisted(() => vi.fn());

vi.mock('../transcription-client', () => ({
  AsrTranscriptionClient: class {
    transcribe = vi.fn().mockResolvedValue('mapped-text');
    constructor(config: unknown) {
      ctor(config);
    }
  },
}));

import { OpenAiCompatibleFileAdapter } from '../adapters/openai-compatible-file';

const provider: AsrProviderConfig = {
  id: 'a1',
  name: 'ASR',
  kind: 'file',
  type: 'openai-compatible',
  endpoint: 'https://asr.test/v1',
  apiKey: 'sk-asr',
  model: 'whisper-1',
  timeoutMs: 5000,
};

describe('OpenAiCompatibleFileAdapter default transcribe', () => {
  it('把 ASR 配置映射为转写客户端配置', async () => {
    const adapter = new OpenAiCompatibleFileAdapter(provider);

    await expect(adapter.transcribeFile({ audio: new Blob(['audio']) })).resolves.toEqual({
      text: 'mapped-text',
    });
    expect(ctor).toHaveBeenCalledWith({
      endpoint: 'https://asr.test/v1',
      apiKey: 'sk-asr',
      model: 'whisper-1',
      timeoutMs: 5000,
    });
  });

  it('缺省字段不传，避免客户端回退到默认端点', async () => {
    const adapter = new OpenAiCompatibleFileAdapter({
      ...provider,
      endpoint: undefined,
      apiKey: undefined,
      timeoutMs: undefined,
    });

    await adapter.transcribeFile({ audio: new Blob(['audio']) });

    expect(ctor).toHaveBeenCalledWith({ model: 'whisper-1' });
  });
});

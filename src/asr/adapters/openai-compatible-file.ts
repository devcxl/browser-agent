import type { AsrProviderConfig } from '@/shared/types/asr';
import { AsrTranscriptionClient } from '../transcription-client';
import type { AsrAdapter, AsrFileInput, AsrResult } from '../types';

export type TranscribeFn = (
  config: AsrProviderConfig,
  audio: Blob,
  signal?: AbortSignal,
) => Promise<string>;

const defaultTranscribe: TranscribeFn = (config, audio, signal) =>
  new AsrTranscriptionClient({
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    ...(config.model ? { model: config.model } : { model: '' }),
    ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
  }).transcribe(audio, signal);

/** OpenAI-compatible `/audio/transcriptions` 文件转写适配器。 */
export class OpenAiCompatibleFileAdapter implements AsrAdapter {
  readonly providerId: string;
  readonly kind = 'file';
  readonly capabilities = { interimResults: false, streaming: false };

  constructor(
    private readonly provider: AsrProviderConfig,
    private readonly transcribe: TranscribeFn = defaultTranscribe,
  ) {
    this.providerId = provider.id;
  }

  async transcribeFile({ audio, signal }: AsrFileInput): Promise<AsrResult> {
    if (!this.provider.model) {
      throw new Error('未配置 ASR 模型');
    }
    const text = await this.transcribe(this.provider, audio, signal);
    return { text };
  }
}

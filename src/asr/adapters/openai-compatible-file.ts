import { SttClient } from '@/provider/stt-client';
import type { ProviderConfig } from '@/shared/types';
import type { AsrProviderConfig } from '@/shared/types/asr';
import type { AsrAdapter, AsrFileInput, AsrResult } from '../types';

export type TranscribeFn = (
  config: ProviderConfig,
  audio: Blob,
  signal?: AbortSignal,
) => Promise<string>;

const defaultTranscribe: TranscribeFn = (config, audio, signal) =>
  new SttClient(config).transcribe(audio, signal);

/** OpenAI-compatible `/audio/transcriptions` 文件转写适配器（包装现有 SttClient）。 */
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
    const text = await this.transcribe(this.toProviderConfig(), audio, signal);
    return { text };
  }

  private toProviderConfig(): ProviderConfig {
    return {
      id: this.provider.id,
      name: this.provider.name,
      apiKey: this.provider.apiKey ?? '',
      isLocal: false,
      ...(this.provider.endpoint
        ? { api: this.provider.endpoint, endpoint: this.provider.endpoint }
        : {}),
      sttModel: this.provider.model,
      ...(this.provider.timeoutMs ? { timeoutMs: this.provider.timeoutMs } : {}),
    };
  }
}

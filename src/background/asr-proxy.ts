import type { AsrSettings } from '@/shared/types/asr';
import { ConfigStore } from '@/shared/storage';
import {
  OPENAI_DEFAULT_TRANSCRIPTION_MODEL,
  OpenAiRealtimeError,
  exchangeOpenAiClientSecret,
  type OpenAiClientSecret,
} from '@/asr/realtime/openai-client-secret';

export interface AsrProxyDeps {
  getSettings?: () => Promise<AsrSettings>;
  exchange?: typeof exchangeOpenAiClientSecret;
}

export interface OpenAiClientSecretResult extends OpenAiClientSecret {
  model: string;
}

/**
 * 后台 ASR 能力：长期 key 只在这里使用，前端只拿短期 `ek_…`。
 */
export class AsrProxy {
  private readonly getSettings: () => Promise<AsrSettings>;
  private readonly exchange: typeof exchangeOpenAiClientSecret;

  constructor(deps: AsrProxyDeps = {}) {
    this.getSettings = deps.getSettings ?? (() => ConfigStore.getInstance().get('asrSettings'));
    this.exchange = deps.exchange ?? exchangeOpenAiClientSecret;
  }

  async openAiClientSecret(params: { providerId?: unknown }): Promise<OpenAiClientSecretResult> {
    const providerId = params.providerId;
    if (typeof providerId !== 'string' || !providerId) {
      throw new OpenAiRealtimeError('invalid-response', '缺少 ASR Provider ID');
    }

    const settings = await this.getSettings();
    const provider = settings.providers.find((item) => item.id === providerId);
    if (!provider) {
      throw new OpenAiRealtimeError('invalid-response', '未找到指定的 ASR Provider');
    }
    if (provider.type !== 'openai-realtime') {
      throw new OpenAiRealtimeError('invalid-response', '该 Provider 不是 OpenAI Realtime 类型');
    }
    if (!provider.apiKey) {
      throw new OpenAiRealtimeError('missing-key', '未配置 OpenAI API Key');
    }

    const model = provider.model ?? OPENAI_DEFAULT_TRANSCRIPTION_MODEL;
    const secret = await this.exchange({
      apiKey: provider.apiKey,
      ...(provider.endpoint ? { endpoint: provider.endpoint } : {}),
      model,
      ...(provider.timeoutMs ? { timeoutMs: provider.timeoutMs } : {}),
    });

    return { ...secret, model };
  }
}

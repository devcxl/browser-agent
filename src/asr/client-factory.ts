import type { IJsonRpcClient } from '@/shared/types';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { OpenAiRealtimeAdapter, type OpenAiEphemeralKey } from './adapters/openai-realtime';

/**
 * 文档侧创建 OpenAI Realtime 适配器：长期 key 留在后台，这里只按 providerId
 * 请求短期凭证。sidepanel / 浮窗通过 `asr.openaiClientSecret` RPC 获取。
 */
export function createOpenAiRealtimeAdapter(
  provider: AsrProviderConfig,
  rpc: IJsonRpcClient,
): OpenAiRealtimeAdapter {
  return new OpenAiRealtimeAdapter(provider, {
    getEphemeralKey: () =>
      rpc.request('asr.openaiClientSecret', {
        providerId: provider.id,
      }) as Promise<OpenAiEphemeralKey>,
  });
}

import { isLocalEndpoint } from '@/shared/policy';
import type { ProviderConfig } from '@/shared/types/llm';

/**
 * 归一化 Provider 配置：补齐 `isLocal`（旧配置没有该字段时按端点判定）。
 *
 * 旧版 `isLocalTrusted` / `legacyLocalTrusted` 已无运行时消费者，不再派生。
 */
export function normalizeProviderConfig(provider: ProviderConfig): ProviderConfig {
  const endpoint = provider.api?.trim() || provider.endpoint?.trim() || '';
  const isLocal =
    typeof provider.isLocal === 'boolean' ? provider.isLocal : isLocalEndpoint(endpoint);
  return { ...provider, isLocal };
}

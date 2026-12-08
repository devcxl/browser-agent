import { isLocalEndpoint } from '@/shared/policy';
import type { ProviderConfig } from '@/shared/types/llm';

/**
 * 归一化 Provider 配置：
 * - 补齐 `isLocal`（旧配置没有该字段时按端点判定）；
 * - 旧 `isLocalTrusted` 只在远程端点保留为一次性迁移提示，不再直接生效。
 */
export function normalizeProviderConfig(provider: ProviderConfig): ProviderConfig {
  const raw = provider as Partial<ProviderConfig>;
  const endpoint = provider.api?.trim() || provider.endpoint?.trim() || '';
  const isLocal = typeof raw.isLocal === 'boolean' ? raw.isLocal : isLocalEndpoint(endpoint);
  const legacyLocalTrusted =
    !isLocal &&
    (raw.legacyLocalTrusted === true ||
      (raw.isLocalTrusted === true && typeof raw.isLocal !== 'boolean'));

  return {
    ...provider,
    isLocal,
    ...(legacyLocalTrusted ? { legacyLocalTrusted: true } : {}),
  };
}

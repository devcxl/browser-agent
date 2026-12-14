import { isLocalEndpoint } from '@/shared/policy';
import type { ProviderConfig } from '@/shared/types/llm';

/**
 * 判断 Provider 端点是否是可用于请求的 HTTP(S) 地址。
 *
 * - 只接受 http/https：拒绝 file/javascript/data 等协议；
 * - 允许 localhost / 私网 HTTP 与自定义路径、端口、查询串；
 * - 拒绝在 URL 中携带用户名或密码，避免把凭据写进配置与错误提示。
 */
export function isValidProviderEndpoint(endpoint?: string): boolean {
  const value = endpoint?.trim();
  if (!value) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (!url.hostname) return false;
  if (url.username || url.password) return false;
  return true;
}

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

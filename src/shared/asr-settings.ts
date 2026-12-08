import type { ProviderConfig } from './types/llm';
import type { AsrProviderConfig, AsrProviderType, AsrSettings } from './types/asr';

export const DEFAULT_ASR_SETTINGS: AsrSettings = {
  defaultEngine: 'browser',
  providers: [],
};

const FILE_TYPES = new Set<AsrProviderType>(['openai-compatible', 'deepseek']);
const STREAMING_TYPES = new Set<AsrProviderType>([
  'openai-realtime',
  'doubao-realtime',
  'qwen-realtime',
]);

export function asrProviderKind(type: AsrProviderType): 'file' | 'streaming' {
  return FILE_TYPES.has(type) ? 'file' : 'streaming';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalTimeout(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return value;
}

function normalizeProvider(raw: unknown): AsrProviderConfig | null {
  if (!isRecord(raw)) return null;

  const id = optionalString(raw.id);
  const name = optionalString(raw.name);
  const type = optionalString(raw.type) as AsrProviderType | undefined;
  if (!id || !name || !type) return null;
  if (!FILE_TYPES.has(type) && !STREAMING_TYPES.has(type)) return null;

  return {
    id,
    name,
    type,
    kind: asrProviderKind(type),
    ...(optionalString(raw.endpoint) ? { endpoint: optionalString(raw.endpoint) } : {}),
    ...(optionalString(raw.apiKey) ? { apiKey: optionalString(raw.apiKey) } : {}),
    ...(optionalString(raw.model) ? { model: optionalString(raw.model) } : {}),
    ...(optionalString(raw.bridgeUrl) ? { bridgeUrl: optionalString(raw.bridgeUrl) } : {}),
    ...(optionalString(raw.language) ? { language: optionalString(raw.language) } : {}),
    ...(optionalTimeout(raw.timeoutMs) ? { timeoutMs: optionalTimeout(raw.timeoutMs) } : {}),
    ...(optionalString(raw.legacyProviderId)
      ? { legacyProviderId: optionalString(raw.legacyProviderId) }
      : {}),
  };
}

/** 归一化本地/导入的 ASR 设置；未知或损坏的 Provider 条目直接丢弃。 */
export function normalizeAsrSettings(value: unknown): AsrSettings {
  if (!isRecord(value)) return { ...DEFAULT_ASR_SETTINGS };

  const rawProviders = Array.isArray(value.providers) ? value.providers : [];
  const providers: AsrProviderConfig[] = [];
  const seen = new Set<string>();
  for (const raw of rawProviders) {
    const provider = normalizeProvider(raw);
    if (!provider || seen.has(provider.id)) continue;
    seen.add(provider.id);
    providers.push(provider);
  }

  const requestedProviderId = optionalString(value.providerId);
  const providerId = providers.some((provider) => provider.id === requestedProviderId)
    ? requestedProviderId
    : providers[0]?.id;
  const defaultEngine = value.defaultEngine === 'provider' && providerId ? 'provider' : 'browser';

  return {
    defaultEngine,
    ...(providerId ? { providerId } : {}),
    providers,
    ...(typeof value.browserOnlineConsent === 'boolean'
      ? { browserOnlineConsent: value.browserOnlineConsent }
      : {}),
    ...(value.legacyMigrated === true ? { legacyMigrated: true } : {}),
  };
}

/**
 * 把旧聊天 Provider 的 sttModel 迁移为独立的 OpenAI-compatible 文件转写 Provider。
 *
 * - 已有 ASR Provider 或已迁移过时不重复迁移；
 * - 迁移后默认引擎设为 provider，保持旧用户“已有转写配置”的行为；
 * - 用户删除迁移结果后不会再自动恢复（legacyMigrated 标记）。
 */
export function migrateLegacyAsrSettings(
  providers: ProviderConfig[],
  stored: unknown,
): AsrSettings {
  const base = normalizeAsrSettings(stored);
  if (base.legacyMigrated) return base;

  if (base.providers.length > 0) {
    return { ...base, legacyMigrated: true };
  }

  const legacy = providers.filter(
    (provider) => typeof provider.sttModel === 'string' && provider.sttModel.trim().length > 0,
  );
  if (legacy.length === 0) {
    return { ...base, legacyMigrated: true };
  }

  const migrated: AsrProviderConfig[] = legacy.map((provider) => ({
    id: `legacy-${provider.id}`,
    name: `${provider.name} · ${provider.sttModel}`,
    kind: 'file',
    type: 'openai-compatible',
    ...((provider.api ?? provider.endpoint) ? { endpoint: provider.api ?? provider.endpoint } : {}),
    ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
    model: provider.sttModel,
    ...(provider.timeoutMs ? { timeoutMs: provider.timeoutMs } : {}),
    legacyProviderId: provider.id,
  }));

  return {
    ...base,
    defaultEngine: 'provider',
    providerId: migrated[0]!.id,
    providers: migrated,
    legacyMigrated: true,
  };
}

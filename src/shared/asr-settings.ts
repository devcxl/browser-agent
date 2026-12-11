import type { AsrProviderConfig, AsrProviderType, AsrSettings } from './types/asr';
import {
  DOUBAO_ASR_ENDPOINT,
  DOUBAO_ASR_MODEL,
  QWEN_ASR_ENDPOINT,
  QWEN_ASR_MODEL,
} from './asr-defaults';

/**
 * 旧聊天 Provider 中与语音相关的字段。
 * 新配置不再包含这些字段；保留窄接口只为一次性迁移旧数据。
 */
export interface LegacyChatProvider {
  id: string;
  name: string;
  apiKey?: string;
  api?: string;
  endpoint?: string;
  timeoutMs?: number;
  sttModel?: string;
}

export const DEFAULT_ASR_SETTINGS: AsrSettings = {
  defaultEngine: 'browser',
  providers: [],
};

const FILE_TYPES = new Set<AsrProviderType>(['openai-compatible', 'deepseek', 'doubao', 'qwen']);
const STREAMING_TYPES = new Set<AsrProviderType>(['openai-realtime']);

/** 旧版自托管桥接类型 → 官方直连类型。 */
const LEGACY_BRIDGE_TYPES: Record<
  string,
  { type: 'doubao' | 'qwen'; endpoint: string; model: string }
> = {
  'doubao-realtime': {
    type: 'doubao',
    endpoint: DOUBAO_ASR_ENDPOINT,
    model: DOUBAO_ASR_MODEL,
  },
  'qwen-realtime': {
    type: 'qwen',
    endpoint: QWEN_ASR_ENDPOINT,
    model: QWEN_ASR_MODEL,
  },
};

/** 配置完整性检查；返回缺失/非法字段，供设置页即时提示。 */
export type AsrConfigIssue = 'name' | 'endpoint' | 'model' | 'apiKey';

export function validateAsrProvider(provider: AsrProviderConfig): AsrConfigIssue[] {
  const issues: AsrConfigIssue[] = [];
  if (!provider.name.trim()) issues.push('name');

  // 官方云服务都需要 API Key；端点/模型有内置默认值。
  if (provider.type === 'deepseek') {
    if (!provider.apiKey) issues.push('apiKey');
    return issues;
  }
  if (provider.type === 'doubao' || provider.type === 'qwen') {
    if (!provider.apiKey) issues.push('apiKey');
    return issues;
  }
  if (provider.type === 'openai-realtime') {
    if (!provider.apiKey) issues.push('apiKey');
    return issues;
  }
  // OpenAI-compatible：endpoint 与 model 必填；本地服务可以不填 key
  if (!provider.endpoint) issues.push('endpoint');
  if (!provider.model) issues.push('model');
  return issues;
}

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
  const rawType = optionalString(raw.type);
  if (!id || !name || !rawType) return null;

  const legacy = LEGACY_BRIDGE_TYPES[rawType];
  const type = (legacy?.type ?? rawType) as AsrProviderType;
  if (!FILE_TYPES.has(type) && !STREAMING_TYPES.has(type)) return null;

  const endpoint = legacy ? legacy.endpoint : optionalString(raw.endpoint);
  const model = legacy ? legacy.model : optionalString(raw.model);

  return {
    id,
    name,
    type,
    kind: asrProviderKind(type),
    ...(endpoint ? { endpoint } : {}),
    ...(optionalString(raw.apiKey) ? { apiKey: optionalString(raw.apiKey) } : {}),
    ...(model ? { model } : {}),
    ...(optionalString(raw.language) ? { language: optionalString(raw.language) } : {}),
    ...(optionalTimeout(raw.timeoutMs) ? { timeoutMs: optionalTimeout(raw.timeoutMs) } : {}),
    ...(optionalString(raw.legacyProviderId)
      ? { legacyProviderId: optionalString(raw.legacyProviderId) }
      : {}),
    ...(legacy || raw.legacyBridge === true ? { legacyBridge: true as const } : {}),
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
  providers: LegacyChatProvider[],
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

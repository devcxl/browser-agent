import type { ProviderConfig } from '@/shared/types';
import { isValidProviderEndpoint, normalizeProviderConfig } from '@/provider/provider-config';
import { isProviderModelValid } from './provider-readiness';

/** Provider 普通配置成组校验的失败项（按表单字段归类） */
export type ProviderDraftIssue =
  'name' | 'endpoint' | 'no-model' | 'duplicate-model' | 'invalid-model';

/** 失败项对应的 i18n key（只描述字段，不回显地址或密钥） */
export const PROVIDER_DRAFT_ISSUE_KEY: Record<ProviderDraftIssue, string> = {
  name: 'settings.provider.validation.name',
  endpoint: 'settings.provider.validation.endpoint',
  'no-model': 'settings.provider.quick.noModels',
  'duplicate-model': 'settings.provider.wizard.models.duplicateId',
  'invalid-model': 'settings.provider.wizard.validation.modelInvalid',
};

/**
 * 已有 Provider 的普通配置自动保存前的成组校验：
 * 名称、HTTP(S) 端点与模型配置必须同时有效，避免用半成品覆盖可用配置。
 */
export function validateProviderDraft(provider: ProviderConfig): ProviderDraftIssue | null {
  if (!provider.name?.trim()) return 'name';

  const endpoint = provider.api?.trim() || provider.endpoint?.trim();
  if (!isValidProviderEndpoint(endpoint)) return 'endpoint';

  const models = Object.values(provider.models ?? {});
  if (models.length === 0) return 'no-model';

  const ids = models.map((model) => model.id?.trim() ?? '');
  if (ids.some((id) => !id)) return 'invalid-model';
  if (new Set(ids).size !== ids.length) return 'duplicate-model';
  if (!models.every(isProviderModelValid)) return 'invalid-model';

  return null;
}

/** 自动保存前整理 Provider 快照：统一端点、模型索引与默认模型 */
export function prepareProviderForSave(provider: ProviderConfig): ProviderConfig {
  const endpoint = (provider.api ?? provider.endpoint ?? '').trim();
  const models = Object.values(provider.models ?? {});
  const normalizedModels = Object.fromEntries(models.map((model) => [model.id, model]));
  const defaultModelId = normalizedModels[provider.defaultModelId ?? '']
    ? provider.defaultModelId
    : models[0]?.id;

  return normalizeProviderConfig({
    ...provider,
    name: provider.name.trim(),
    api: endpoint,
    endpoint,
    models: normalizedModels,
    defaultModelId,
  });
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ProviderConfig, ProviderModelConfig } from '@/shared/types';
import { ProviderCatalog, type CatalogProvider } from '@/provider/provider-catalog';
import { isValidProviderEndpoint, normalizeProviderConfig } from '@/provider/provider-config';
import { createDiscoveredModel, discoverModelIds } from '@/provider/presets';
import { isLocalEndpoint } from '@/shared/policy';
import { useI18n } from '../i18n/useI18n';
import { isProviderModelValid } from '../provider-readiness';
import type { ProviderWizardStep } from '../provider-readiness';
import {
  PROVIDER_DRAFT_ISSUE_KEY,
  prepareProviderForSave,
  validateProviderDraft,
} from '../provider-draft';
import { cn } from '../utils';
import { SettingsCheckbox, SettingsInput } from './SettingsControls';
import { ProviderModelsStep } from './ProviderModelsStep';
import { SettingsSaveStatus, useAutoSaveDraft } from './settings/auto-save';

interface Props {
  provider?: ProviderConfig;
  onSave: (provider: ProviderConfig) => void;
  onClose: () => void;
  initialStep?: ProviderWizardStep;
  /** 编辑已有 Provider 时自动保存普通配置；新建向导保持显式保存 */
  onAutoSave?: (provider: ProviderConfig) => Promise<void> | void;
}

type Step = 'template' | 'connection' | 'models';

function createCustomDraft(): ProviderConfig {
  return {
    id: crypto.randomUUID(),
    name: '',
    npm: '@ai-sdk/openai-compatible',
    api: '',
    models: {},
    apiKey: '',
    isLocal: false,
  };
}

function createDraft(template: CatalogProvider): ProviderConfig {
  return {
    id: crypto.randomUUID(),
    name: template.name,
    sourceProviderId: template.id,
    npm: template.npm,
    api: template.api,
    models: structuredClone(template.models),
    defaultModelId: Object.values(template.models)[0]?.id,
    apiKey: '',
    isLocal: isLocalEndpoint(template.api),
  };
}

/** 编辑态统一使用 api 字段，并兼容旧配置只填 endpoint 的情况 */
function toEditableDraft(provider: ProviderConfig): ProviderConfig {
  const endpoint = provider.api?.trim() || provider.endpoint?.trim() || '';
  return normalizeProviderConfig({
    ...structuredClone(provider),
    api: endpoint,
    endpoint,
  });
}

function emptyModel(): ProviderModelConfig {
  return createDiscoveredModel('');
}

export function ProviderWizard({ provider, onSave, onClose, initialStep, onAutoSave }: Props) {
  const { t } = useI18n();
  const defaultStep: Step = initialStep ?? (provider ? 'connection' : 'template');
  const [step, setStep] = useState<Step>(defaultStep);
  const [draft, setDraft] = useState<ProviderConfig>(
    provider ? toEditableDraft(provider) : createCustomDraft(),
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const onAutoSaveRef = useRef(onAutoSave);
  onAutoSaveRef.current = onAutoSave;
  const autosaveEnabled = Boolean(provider && onAutoSave);
  const [catalog, setCatalog] = useState<CatalogProvider[]>([]);
  const [search, setSearch] = useState('');
  const [discovering, setDiscovering] = useState(false);
  const [discoveryMessage, setDiscoveryMessage] = useState<React.ReactNode>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);

  const autosave = useAutoSaveDraft<ProviderConfig>({
    commit: async (next) => {
      const handler = onAutoSaveRef.current;
      if (!handler) return;
      await handler(prepareProviderForSave(next));
    },
    validate: (next) => {
      const issue = validateProviderDraft(next);
      return issue ? t(PROVIDER_DRAFT_ISSUE_KEY[issue]) : null;
    },
  });

  useEffect(() => {
    ProviderCatalog.getInstance()
      .getProviderList()
      .then(async (entries) =>
        Promise.all(entries.map((entry) => ProviderCatalog.getInstance().getProvider(entry.id))),
      )
      .then((providers) =>
        setCatalog(providers.filter((item): item is CatalogProvider => item !== null)),
      )
      .catch(() => setCatalog([]));
  }, []);

  const filteredCatalog = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return catalog;
    return catalog.filter(
      (item) => item.name.toLowerCase().includes(query) || item.id.toLowerCase().includes(query),
    );
  }, [catalog, search]);

  const models = Object.values(draft.models ?? {});
  const hasDuplicateModelIds =
    new Set(models.map((model) => model.id.trim())).size !== models.length;
  const modelsValid =
    models.length > 0 && !hasDuplicateModelIds && models.every(isProviderModelValid);

  const selectTemplate = (template?: CatalogProvider) => {
    const next = template ? createDraft(template) : createCustomDraft();
    draftRef.current = next;
    setDraft(next);
    setStep('connection');
  };

  const scheduleAutosave = (next: ProviderConfig) => {
    if (autosaveEnabled) autosave.schedule(next);
  };

  const updateDraft = (patch: Partial<ProviderConfig>, schedule = autosaveEnabled) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    if (schedule) scheduleAutosave(next);
  };

  const updateModel = (oldId: string, patch: Partial<ProviderModelConfig>) => {
    const current = draftRef.current;
    const currentModel = current.models?.[oldId];
    if (!currentModel) return;
    const nextModel = { ...currentModel, ...patch };
    const next = { ...current, models: { ...current.models, [oldId]: nextModel } };
    draftRef.current = next;
    setDraft(next);
    scheduleAutosave(next);
  };

  const addModel = () => {
    const model = emptyModel();
    const key = crypto.randomUUID();
    const next = { ...draftRef.current, models: { ...draftRef.current.models, [key]: model } };
    draftRef.current = next;
    setDraft(next);
    // 新模型尚不完整：等用户填写后再触发成组校验保存
  };

  const removeModel = (id: string) => {
    const current = draftRef.current;
    const nextModels = { ...current.models };
    delete nextModels[id];
    const nextDefault =
      current.defaultModelId === id ? Object.values(nextModels)[0]?.id : current.defaultModelId;
    const next = { ...current, models: nextModels, defaultModelId: nextDefault };
    draftRef.current = next;
    setDraft(next);
    scheduleAutosave(next);
  };

  const discoverModels = async () => {
    const target = draftRef.current;
    if (!target.api) return;
    setDiscovering(true);
    setDiscoveryMessage(null);
    try {
      const ids = await discoverModelIds({
        api: target.api,
        apiKey: target.apiKey,
        extraHeaders: target.extraHeaders,
      });
      const nextModels = { ...draftRef.current.models };
      for (const id of ids) {
        nextModels[id] ??= createDiscoveredModel(id);
      }
      const next = { ...draftRef.current, models: nextModels };
      draftRef.current = next;
      setDraft(next);
      scheduleAutosave(next);
      setDiscoveryMessage(t('settings.provider.wizard.models.discovered', { count: ids.length }));
    } catch (error) {
      setDiscoveryMessage(
        t('settings.provider.wizard.models.discoverFailed', { message: (error as Error).message }),
      );
    } finally {
      setDiscovering(false);
    }
  };

  /** 连接字段失焦立即提交（端点无效时只提示，不写存储） */
  const commitAutosave = () => {
    if (!autosaveEnabled) return;
    void autosave.commit(draftRef.current);
  };

  const discardAutosave = () => {
    autosave.discard();
    const base = providerRef.current;
    if (base) {
      const next = toEditableDraft(base);
      draftRef.current = next;
      setDraft(next);
    }
    setValidationMessage(null);
  };

  const save = () => {
    if (!modelsValid) {
      setValidationMessage(
        hasDuplicateModelIds
          ? t('settings.provider.wizard.models.duplicateId')
          : t('settings.provider.wizard.validation.modelInvalid'),
      );
      return;
    }
    const normalizedModels = Object.fromEntries(models.map((model) => [model.id, model]));
    const defaultModelId = normalizedModels[draft.defaultModelId ?? '']
      ? draft.defaultModelId
      : models[0]?.id;
    onSave({ ...draft, models: normalizedModels, defaultModelId });
  };

  const steps: Array<{ id: Step; label: string }> = [
    { id: 'template', label: t('settings.provider.wizard.stepLabels.template') },
    { id: 'connection', label: t('settings.provider.wizard.stepLabels.connection') },
    { id: 'models', label: t('settings.provider.wizard.stepLabels.models') },
  ];

  return (
    <div data-testid="provider-wizard" className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={onClose} className="text-sm text-mute hover:text-ink">
          ← {t('settings.provider.wizard.back')}
        </button>
        <div className="flex gap-2 text-[11px] text-mute">
          {steps.map((item) => (
            <span key={item.id} className={cn(step === item.id && 'font-semibold text-primary')}>
              {item.label}
            </span>
          ))}
        </div>
      </div>

      {autosaveEnabled && (
        <SettingsSaveStatus
          state={autosave.state}
          error={autosave.error}
          onRetry={() => void autosave.retry()}
          onDiscard={discardAutosave}
          testId="provider-wizard-save-status"
        />
      )}

      {step === 'template' && (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              {t('settings.provider.wizard.template.title')}
            </h3>
            <p className="text-xs text-mute mt-1">
              {t('settings.provider.wizard.template.description')}
            </p>
          </div>
          <button
            type="button"
            data-testid="custom-template-button"
            onClick={() => selectTemplate()}
            className="w-full text-left border border-primary/40 rounded-xl px-3 py-3 hover:bg-primary/5"
          >
            <div className="text-sm font-medium text-ink">
              {t('settings.provider.wizard.template.useCustom')}
            </div>
            <div className="text-xs text-mute mt-1">
              {t('settings.provider.wizard.template.useCustomDesc')}
            </div>
          </button>
          <SettingsInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('settings.provider.wizard.template.searchPlaceholder')}
          />
          <div className="max-h-64 overflow-y-auto border border-hairline rounded-xl divide-y divide-hairline">
            {filteredCatalog.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTemplate(item)}
                className="w-full text-left px-3 py-2.5 hover:bg-surface-soft"
              >
                <div className="text-sm font-medium text-ink">{item.name}</div>
                <div className="text-xs text-mute">
                  {t('settings.provider.wizard.template.itemCount', {
                    count: Object.keys(item.models).length,
                    id: item.id,
                  })}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 'connection' && (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              {t('settings.provider.wizard.connection.title')}
            </h3>
            <p className="text-xs text-mute mt-1">
              {t('settings.provider.wizard.connection.description')}
            </p>
          </div>
          <label className="block text-sm text-mute">
            {t('settings.provider.wizard.connection.nameLabel')}
            <SettingsInput
              data-testid="provider-name-input"
              value={draft.name}
              onChange={(event) => updateDraft({ name: event.target.value })}
              onBlur={commitAutosave}
              placeholder={t('settings.provider.wizard.connection.namePlaceholder')}
              className="mt-1"
            />
          </label>
          <label className="block text-sm text-mute">
            {t('settings.provider.wizard.connection.endpointLabel')}
            <SettingsInput
              data-testid="provider-api-input"
              type="url"
              value={draft.api ?? ''}
              aria-invalid={
                Boolean(draft.api?.trim()) && !isValidProviderEndpoint(draft.api)
                  ? 'true'
                  : undefined
              }
              onChange={(event) =>
                updateDraft({ api: event.target.value, endpoint: event.target.value })
              }
              onBlur={commitAutosave}
              placeholder={t('settings.provider.wizard.connection.endpointPlaceholder')}
              className="mt-1"
            />
          </label>
          {Boolean(draft.api?.trim()) && !isValidProviderEndpoint(draft.api) && (
            <p role="alert" data-testid="provider-endpoint-error" className="text-xs text-danger">
              {t('settings.provider.validation.endpoint')}
            </p>
          )}
          <label className="block text-sm text-mute">
            {t('settings.provider.wizard.connection.apiKeyLabel')}
            <SettingsInput
              data-testid="provider-apikey-input"
              type="password"
              value={draft.apiKey}
              // 密钥只在失焦时提交，避免把半截密钥写进配置
              onChange={(event) => updateDraft({ apiKey: event.target.value }, false)}
              onBlur={commitAutosave}
              placeholder={t('settings.provider.wizard.connection.apiKeyPlaceholder')}
              className="mt-1"
            />
          </label>
          <div className="space-y-1">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-mute">
              <SettingsCheckbox
                checked={draft.isLocal}
                onChange={(event) => updateDraft({ isLocal: event.target.checked })}
              />
              {t('settings.provider.wizard.connection.localLabel')}
            </label>
            <span className="block text-xs text-mute">
              {t('settings.provider.wizard.connection.localDescription')}
            </span>
          </div>
          <div className="flex justify-between pt-2">
            <button
              type="button"
              onClick={() => (provider ? onClose() : setStep('template'))}
              className="px-3 py-2 text-sm text-mute hover:text-ink"
            >
              {t('settings.provider.wizard.connection.back')}
            </button>
            <button
              type="button"
              data-testid="provider-connection-next"
              disabled={
                !draft.name.trim() || !draft.api?.trim() || !isValidProviderEndpoint(draft.api)
              }
              onClick={() => setStep('models')}
              className="px-4 py-2 text-sm rounded-lg bg-primary text-on-primary disabled:bg-hairline-soft disabled:text-mute"
            >
              {t('settings.provider.wizard.connection.continue')}
            </button>
          </div>
        </div>
      )}

      {step === 'models' && (
        <ProviderModelsStep
          draft={draft}
          models={models}
          discovering={discovering}
          discoveryMessage={discoveryMessage}
          validationMessage={validationMessage}
          modelsValid={modelsValid}
          autosave={autosaveEnabled}
          onBack={() => setStep('connection')}
          onSave={save}
          onDiscoverModels={discoverModels}
          onAddModel={addModel}
          onUpdateDraft={updateDraft}
          onUpdateModel={updateModel}
          onRemoveModel={removeModel}
        />
      )}
    </div>
  );
}

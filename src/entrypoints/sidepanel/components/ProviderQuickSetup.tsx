import { useCallback, useMemo, useRef, useState } from 'react';
import type { ProviderConfig } from '@/shared/types';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';
import {
  PROVIDER_PRESETS,
  createProviderFromPreset,
  discoverModelIds,
  findPresetForProvider,
  mergeDiscoveredModels,
  type ProviderPreset,
} from '@/provider/presets';
import {
  PROVIDER_DRAFT_ISSUE_KEY,
  prepareProviderForSave,
  validateProviderDraft,
} from '../provider-draft';
import { SettingsInput, SettingsSelect } from './SettingsControls';
import { ProviderWizard } from './ProviderWizard';
import { SettingsSaveStatus, useAutoSaveDraft } from './settings/auto-save';

type Mode = 'preset' | 'connect' | 'advanced';

interface Props {
  /** 编辑已有 Provider；缺省为新增 */
  provider?: ProviderConfig;
  onSave: (provider: ProviderConfig) => void;
  onClose: () => void;
  /** 编辑已有 Provider 时自动保存普通配置；新建向导保持显式保存 */
  onAutoSave?: (provider: ProviderConfig) => Promise<void> | void;
  /** 测试注入：返回 `/models` 的模型 id 列表 */
  fetchModelIds?: (provider: ProviderConfig) => Promise<string[]>;
}

function cloneProvider(provider: ProviderConfig): ProviderConfig {
  return {
    ...provider,
    ...(provider.models
      ? {
          models: Object.fromEntries(
            Object.entries(provider.models).map(([key, model]) => [key, { ...model }]),
          ),
        }
      : {}),
  };
}

function customDraft(): ProviderConfig {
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

/**
 * 供应商快速配置：选供应商 → 填 Key → 选模型。
 *
 * 端点、上下文窗口、输出上限与工具能力来自内置预设；模型列表可刷新。
 * 自定义端点、models.dev 全量目录与逐模型参数仍在「高级配置」里。
 */
export function ProviderQuickSetup({
  provider,
  onSave,
  onClose,
  onAutoSave,
  fetchModelIds,
}: Props) {
  const { t } = useI18n();
  const initialPreset = provider ? findPresetForProvider(provider) : undefined;
  const [mode, setMode] = useState<Mode>(
    provider ? (initialPreset ? 'connect' : 'advanced') : 'preset',
  );
  const [preset, setPreset] = useState<ProviderPreset | undefined>(initialPreset);
  const [draft, setDraft] = useState<ProviderConfig | null>(() =>
    provider ? cloneProvider(provider) : null,
  );
  const draftRef = useRef<ProviderConfig | null>(draft);
  draftRef.current = draft;
  const autosaveEnabled = Boolean(provider && onAutoSave);
  const onAutoSaveRef = useRef(onAutoSave);
  onAutoSaveRef.current = onAutoSave;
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
  const [apiKey, setApiKey] = useState('');
  const [modelId, setModelId] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [openSelectId, setOpenSelectId] = useState<string | null>(null);
  const [advancedDraft, setAdvancedDraft] = useState<ProviderConfig | undefined>(provider);
  const [advancedReturn, setAdvancedReturn] = useState<Mode>('preset');
  const refreshSeqRef = useRef(0);

  const models = useMemo(() => Object.values(draft?.models ?? {}), [draft]);
  const effectiveModelId = draft?.models?.[modelId]
    ? modelId
    : draft?.defaultModelId && draft.models?.[draft.defaultModelId]
      ? draft.defaultModelId
      : (models[0]?.id ?? '');
  const modelOptions = models.map((model) => ({
    value: model.id,
    label: model.name || model.id,
  }));
  const hasStoredKey = Boolean(draft?.apiKey);
  const effectiveKey = apiKey.trim() || draft?.apiKey || '';
  const keyRequired = preset?.requiresKey ?? false;
  const canSave = Boolean(effectiveModelId) && (!keyRequired || Boolean(effectiveKey));

  /** 编辑已有 Provider：把当前可见配置整体提交，避免半截密钥或模型被写成新配置 */
  const commitAutosave = (overrides: Partial<ProviderConfig> = {}) => {
    const current = draftRef.current;
    if (!autosaveEnabled || !current) return;
    const next = {
      ...current,
      apiKey: effectiveKey,
      defaultModelId: effectiveModelId,
      ...overrides,
    };
    draftRef.current = next;
    setDraft(next);
    void autosave.commit(next);
  };

  const refreshModels = useCallback(
    async (target: ProviderConfig, quiet = false) => {
      if (!target.api?.trim()) {
        setMessage({
          type: 'error',
          text: t('settings.provider.quick.refreshFailed', { message: 'missing endpoint' }),
        });
        return;
      }
      const seq = refreshSeqRef.current + 1;
      refreshSeqRef.current = seq;
      setRefreshing(true);
      if (!quiet) setMessage(null);
      try {
        const ids = fetchModelIds ? await fetchModelIds(target) : await discoverModelIds(target);
        // 快速切换预设时丢弃过期响应，避免把别的供应商模型并进当前草稿。
        if (seq !== refreshSeqRef.current) return;
        const discovered = new Set(ids);
        const nextModels = mergeDiscoveredModels(target.models ?? {}, ids);
        const preferred = [target.defaultModelId, preset?.defaultModelId].find(
          (id): id is string =>
            typeof id === 'string' && discovered.has(id) && Boolean(nextModels[id]),
        );
        const nextDefault = preferred ?? Object.values(nextModels)[0]?.id ?? '';
        const current = draftRef.current;
        if (current) {
          const next = {
            ...current,
            models: nextModels,
            ...(nextDefault ? { defaultModelId: nextDefault } : {}),
          };
          draftRef.current = next;
          setDraft(next);
          if (autosaveEnabled) {
            void autosave.commit({ ...next, apiKey: effectiveKey });
          }
        }
        setModelId(nextDefault);
        setMessage({
          type: 'info',
          text: t('settings.provider.quick.refreshed', { count: ids.length }),
        });
      } catch (error) {
        if (seq !== refreshSeqRef.current) return;
        // 静默刷新只抑制成功提示；失败必须可见，否则本地服务未启动时只剩禁用的保存按钮。
        setMessage({
          type: 'error',
          text: t('settings.provider.quick.refreshFailed', {
            message: (error as Error).message,
          }),
        });
      } finally {
        if (seq === refreshSeqRef.current) setRefreshing(false);
      }
    },
    [autosave, autosaveEnabled, effectiveKey, fetchModelIds, preset?.defaultModelId, t],
  );

  const choosePreset = (next: ProviderPreset) => {
    const nextDraft = createProviderFromPreset(next, '');
    setPreset(next);
    setDraft(nextDraft);
    setApiKey('');
    setModelId(next.defaultModelId);
    setMessage(null);
    setMode('connect');
    // 本地服务没有内置模型，选中即尝试检测
    if (!next.requiresKey) void refreshModels(nextDraft, true);
  };

  const handleSave = () => {
    if (!draft) return;
    if (keyRequired && !effectiveKey) {
      setMessage({ type: 'error', text: t('settings.provider.quick.requireKey') });
      return;
    }
    if (!effectiveModelId) {
      setMessage({ type: 'error', text: t('settings.provider.quick.noModels') });
      return;
    }
    onSave({
      ...draft,
      apiKey: effectiveKey,
      defaultModelId: effectiveModelId,
    });
  };

  if (mode === 'advanced') {
    return (
      <ProviderWizard
        provider={advancedDraft}
        onSave={onSave}
        onAutoSave={onAutoSave}
        onClose={() => (provider && !initialPreset ? onClose() : setMode(advancedReturn))}
      />
    );
  }

  if (mode === 'preset' || !draft) {
    return (
      <div data-testid="quick-setup" className="space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-ink">{t('settings.provider.quick.title')}</h3>
          <p className="text-xs text-mute mt-1">{t('settings.provider.quick.description')}</p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {PROVIDER_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`quick-preset-${item.id}`}
              onClick={() => choosePreset(item)}
              className="text-left border border-hairline rounded-xl px-3 py-3 hover:border-primary/50 hover:bg-primary/5 transition-colors"
            >
              <div className="text-sm font-medium text-ink">{item.name}</div>
              <div className="text-[11px] text-mute mt-1 truncate">
                {item.models[0]?.name ?? t('settings.provider.quick.localModels')}
              </div>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            data-testid="quick-more"
            onClick={() => {
              setAdvancedDraft(undefined);
              setAdvancedReturn('preset');
              setMode('advanced');
            }}
            className="px-3 py-1.5 text-xs rounded-full border border-hairline text-mute hover:bg-surface-soft"
          >
            {t('settings.provider.quick.moreProviders')}
          </button>
          <button
            type="button"
            data-testid="quick-custom"
            onClick={() => {
              setAdvancedDraft(customDraft());
              setAdvancedReturn('preset');
              setMode('advanced');
            }}
            className="px-3 py-1.5 text-xs rounded-full border border-hairline text-mute hover:bg-surface-soft"
          >
            {t('settings.provider.quick.custom')}
          </button>
        </div>

        <div className="flex justify-end pt-1">
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-sm text-mute">
            {t('settings.provider.quick.close')}
          </button>
        </div>
      </div>
    );
  }

  const endpoint = draft?.api?.trim();
  return (
    <div data-testid="quick-setup" className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">{draft?.name || preset?.name}</h3>
          {endpoint && (
            <p className="text-[11px] text-mute mt-1 truncate">
              {t('settings.provider.quick.endpoint', { endpoint })}
            </p>
          )}
        </div>
        {!provider && (
          <button
            type="button"
            onClick={() => setMode('preset')}
            className="text-xs text-mute hover:text-ink shrink-0"
          >
            {t('settings.provider.quick.changeProvider')}
          </button>
        )}
      </div>

      {preset?.noteKey && (
        <p className="text-xs leading-relaxed text-mute rounded-lg bg-surface-soft px-3 py-2">
          {t(preset.noteKey)}
        </p>
      )}

      <label className="block text-sm text-mute">
        {preset?.requiresKey
          ? t('settings.provider.quick.keyLabel')
          : t('settings.provider.quick.keyOptionalLabel')}
        <SettingsInput
          data-testid="quick-apikey"
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          onBlur={() => commitAutosave()}
          placeholder={
            hasStoredKey
              ? t('settings.provider.quick.keyKeepPlaceholder')
              : t('settings.provider.quick.keyPlaceholder')
          }
          className="mt-1"
        />
      </label>

      <div className="flex items-center gap-3 text-xs">
        {preset?.keyUrl && (
          <a
            href={preset.keyUrl}
            target="_blank"
            rel="noreferrer"
            className="text-primary hover:underline"
          >
            {preset.requiresKey
              ? t('settings.provider.quick.getKey')
              : t('settings.provider.quick.download')}
          </a>
        )}
        {preset?.docsUrl && (
          <a
            href={preset.docsUrl}
            target="_blank"
            rel="noreferrer"
            className="text-mute hover:text-ink"
          >
            {t('settings.provider.quick.docs')}
          </a>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-end">
          <button
            type="button"
            data-testid="quick-refresh"
            onClick={() => void refreshModels({ ...draft, apiKey: effectiveKey })}
            disabled={refreshing}
            className="text-xs px-2 py-1 rounded-md border border-hairline text-mute hover:text-ink disabled:opacity-50"
          >
            {refreshing
              ? t('settings.provider.quick.refreshing')
              : t('settings.provider.quick.refresh')}
          </button>
        </div>
        {modelOptions.length > 0 ? (
          <SettingsSelect
            id="quick-model"
            label={t('settings.provider.quick.modelLabel')}
            value={effectiveModelId}
            options={modelOptions}
            onChange={(value) => {
              setModelId(value);
              commitAutosave({ defaultModelId: value });
            }}
            openSelectId={openSelectId}
            onOpenChange={setOpenSelectId}
          />
        ) : (
          <p className="text-xs text-mute">{t('settings.provider.quick.noModels')}</p>
        )}
      </div>

      {message && (
        <p className={cn('text-xs', message.type === 'error' ? 'text-danger' : 'text-success')}>
          {message.text}
        </p>
      )}

      {autosaveEnabled && (
        <SettingsSaveStatus
          state={autosave.state}
          error={autosave.error}
          onRetry={() => void autosave.retry()}
          onDiscard={() => {
            autosave.discard();
            if (provider) {
              const next = cloneProvider(provider);
              draftRef.current = next;
              setDraft(next);
            }
          }}
          testId="provider-quick-save-status"
        />
      )}

      <div className="flex items-center justify-between gap-3 pt-2">
        <button
          type="button"
          data-testid="quick-advanced"
          onClick={() => {
            // 把快速配置里新输入的 Key 一并带过去，避免高级配置保存旧 Key。
            setAdvancedDraft({ ...draft, apiKey: effectiveKey });
            setAdvancedReturn('connect');
            setMode('advanced');
          }}
          className="px-3 py-1.5 text-xs rounded-full border border-hairline text-mute hover:bg-surface-soft"
        >
          {t('settings.provider.quick.advanced')}
        </button>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-sm text-mute">
            {t('settings.provider.quick.close')}
          </button>
          {!autosaveEnabled && (
            <button
              type="button"
              data-testid="quick-save"
              onClick={handleSave}
              disabled={!canSave}
              className="px-4 py-1.5 text-sm rounded-lg bg-primary text-on-primary disabled:bg-hairline-soft disabled:text-mute"
            >
              {t('settings.provider.quick.save')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

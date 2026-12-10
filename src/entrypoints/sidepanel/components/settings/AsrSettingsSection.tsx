import { useCallback, useEffect, useState } from 'react';
import type { AsrProviderConfig, AsrProviderType, AsrSettings } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import {
  DEFAULT_ASR_SETTINGS,
  asrProviderKind,
  normalizeAsrSettings,
  validateAsrProvider,
  type AsrConfigIssue,
} from '@/shared/asr-settings';
import { asrErrorKey } from '@/shared/asr-error-messages';
import { ASR_PRESETS, type AsrPreset } from '@/asr/presets';
import type {
  BrowserSpeechAdapter,
  BrowserSpeechAvailability,
} from '@/asr/adapters/browser-native';
import { BrowserSpeechAdapter as SpeechAdapter } from '@/asr/adapters/browser-native';
import { useI18n } from '../../i18n/useI18n';
import { cn } from '../../utils';

type BrowserStatus = BrowserSpeechAvailability | 'unsupported';

const PROVIDER_TYPES: AsrProviderType[] = [
  'openai-compatible',
  'deepseek',
  'openai-realtime',
  'doubao-realtime',
  'qwen-realtime',
];

const TYPE_LABEL_KEY: Record<AsrProviderType, string> = {
  'openai-compatible': 'asr.types.openaiCompatible',
  deepseek: 'asr.types.deepseek',
  'openai-realtime': 'asr.types.openaiRealtime',
  'doubao-realtime': 'asr.types.doubaoRealtime',
  'qwen-realtime': 'asr.types.qwenRealtime',
};

const ISSUE_LABEL_KEY: Record<AsrConfigIssue, string> = {
  name: 'asr.issue.name',
  endpoint: 'asr.issue.endpoint',
  model: 'asr.issue.model',
  apiKey: 'asr.issue.apiKey',
  bridgeUrl: 'asr.issue.bridgeUrl',
};

const BRIDGE_TYPES = new Set<AsrProviderType>(['doubao-realtime', 'qwen-realtime']);

interface Draft {
  id?: string;
  name: string;
  type: AsrProviderType;
  endpoint: string;
  model: string;
  apiKey: string;
  bridgeUrl: string;
  language: string;
}

const EMPTY_DRAFT: Draft = {
  name: '',
  type: 'openai-compatible',
  endpoint: '',
  model: '',
  apiKey: '',
  bridgeUrl: '',
  language: '',
};

function toDraft(provider: AsrProviderConfig): Draft {
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    endpoint: provider.endpoint ?? '',
    model: provider.model ?? '',
    apiKey: '',
    bridgeUrl: provider.bridgeUrl ?? '',
    language: provider.language ?? '',
  };
}

function newProviderId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `asr-${random}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface AsrSettingsSectionProps {
  /** 测试注入；缺省使用真实 BrowserSpeechAdapter。 */
  browserAdapter?: BrowserSpeechAdapter;
}

/** 设置 → 语音识别：默认引擎、浏览器本机/在线选择、Provider 列表与桥接标注。 */
export function AsrSettingsSection({ browserAdapter }: AsrSettingsSectionProps = {}) {
  const { t } = useI18n();
  const [speech] = useState<BrowserSpeechAdapter>(() => browserAdapter ?? new SpeechAdapter());
  const [settings, setSettings] = useState<AsrSettings>(DEFAULT_ASR_SETTINGS);
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [choosingPreset, setChoosingPreset] = useState(false);
  const [draftPreset, setDraftPreset] = useState<AsrPreset | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [draftIssues, setDraftIssues] = useState<AsrConfigIssue[]>([]);
  const [testResults, setTestResults] = useState<Record<string, AsrConfigIssue[]>>({});

  const persist = useCallback(async (next: AsrSettings) => {
    const normalized = normalizeAsrSettings(next);
    setSettings(normalized);
    setError(null);
    try {
      await ConfigStore.getInstance().set('asrSettings', normalized);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  const refreshAvailability = useCallback(async () => {
    if (!speech.supported) {
      setStatus('unsupported');
      return;
    }
    setChecking(true);
    try {
      setStatus(await speech.checkAvailability());
    } catch (err) {
      setError(t(asrErrorKey((err as { code?: string }).code)));
      setStatus('unavailable');
    } finally {
      setChecking(false);
    }
  }, [speech, t]);

  useEffect(() => {
    let cancelled = false;
    ConfigStore.getInstance()
      .get<AsrSettings>('asrSettings')
      .then((value) => {
        if (!cancelled) setSettings(normalizeAsrSettings(value));
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void refreshAvailability();
  }, [refreshAvailability]);

  const handleInstall = async () => {
    setInstalling(true);
    setError(null);
    try {
      const result = await speech.installLanguagePack();
      if (!result.success) {
        setError(t(asrErrorKey(result.error?.code)));
      } else {
        await refreshAvailability();
      }
    } finally {
      setInstalling(false);
    }
  };

  const updateEngine = (engine: AsrSettings['defaultEngine']) => {
    void persist({ ...settings, defaultEngine: engine });
  };

  const updateConsent = (checked: boolean) => {
    void persist({ ...settings, browserOnlineConsent: checked });
  };

  const startAdd = () => {
    setEditing(null);
    setChoosingPreset(true);
    setDraftPreset(null);
    setDraftIssues([]);
  };

  const startFromPreset = (preset: AsrPreset) => {
    setChoosingPreset(false);
    setEditing('new');
    setDraftPreset(preset);
    setDraft({
      name: t(preset.nameKey),
      type: preset.type,
      endpoint: preset.endpoint ?? '',
      model: preset.model ?? '',
      apiKey: '',
      bridgeUrl: '',
      language: '',
    });
    setDraftIssues([]);
  };

  const startEdit = (provider: AsrProviderConfig) => {
    setChoosingPreset(false);
    setDraftPreset(null);
    setEditing(provider.id);
    setDraft(toDraft(provider));
    setDraftIssues([]);
  };

  const saveDraft = () => {
    const existing = settings.providers.find((provider) => provider.id === draft.id);
    const provider: AsrProviderConfig = {
      id: draft.id ?? newProviderId(),
      name: draft.name.trim(),
      kind: asrProviderKind(draft.type),
      type: draft.type,
      ...(draft.endpoint.trim() ? { endpoint: draft.endpoint.trim() } : {}),
      ...(draft.model.trim() ? { model: draft.model.trim() } : {}),
      ...(draft.bridgeUrl.trim() ? { bridgeUrl: draft.bridgeUrl.trim() } : {}),
      ...(draft.language.trim() ? { language: draft.language.trim() } : {}),
      ...(draft.apiKey.trim()
        ? { apiKey: draft.apiKey }
        : existing?.apiKey
          ? { apiKey: existing.apiKey }
          : {}),
    };
    const issues = validateAsrProvider(provider);
    setDraftIssues(issues);
    if (issues.length > 0) return;

    const providers = existing
      ? settings.providers.map((item) => (item.id === provider.id ? provider : item))
      : [...settings.providers, provider];
    void persist({
      ...settings,
      providers,
      providerId: settings.providerId ?? provider.id,
    });
    setEditing(null);
  };

  const removeProvider = (id: string) => {
    const providers = settings.providers.filter((provider) => provider.id !== id);
    void persist({
      ...settings,
      providers,
      ...(settings.providerId === id ? { providerId: providers[0]?.id } : {}),
    });
  };

  const testProvider = (provider: AsrProviderConfig) => {
    setTestResults((prev) => ({ ...prev, [provider.id]: validateAsrProvider(provider) }));
  };

  const statusText = (() => {
    switch (status) {
      case 'available':
        return t('asr.browserAvailable');
      case 'downloadable':
        return t('asr.browserDownloadable');
      case 'downloading':
        return t('asr.browserDownloading');
      case 'unavailable':
        return t('asr.browserUnavailable');
      case 'unsupported':
        return t('asr.browserUnsupported');
      default:
        return t('asr.browserChecking');
    }
  })();

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <h3 className="text-sm font-medium text-ink">{t('asr.title')}</h3>
        <p className="text-xs leading-relaxed text-mute">{t('asr.description')}</p>

        <label className="block text-xs font-medium text-mute" htmlFor="asr-engine">
          {t('asr.defaultEngine')}
        </label>
        <select
          id="asr-engine"
          data-testid="asr-engine"
          value={settings.defaultEngine}
          onChange={(event) => updateEngine(event.target.value as AsrSettings['defaultEngine'])}
          className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
        >
          <option value="browser">{t('asr.engine.browser')}</option>
          <option value="provider" disabled={settings.providers.length === 0}>
            {t('asr.engine.provider')}
          </option>
        </select>

        <div className="rounded-lg bg-surface-soft px-3 py-2 text-xs text-mute space-y-1">
          <p data-testid="asr-browser-status">
            {t('asr.browserStatus')}: {checking ? t('asr.browserChecking') : statusText}
          </p>
          <p>{t('asr.browserLocalHint')}</p>
          {status === 'downloadable' && (
            <button
              type="button"
              data-testid="asr-install-language"
              disabled={installing}
              onClick={() => void handleInstall()}
              className="rounded-md border border-hairline px-2.5 py-1 text-xs text-ink hover:bg-surface-card disabled:opacity-50"
            >
              {installing ? t('asr.installing') : t('asr.installLanguage')}
            </button>
          )}
          <button
            type="button"
            data-testid="asr-refresh-browser"
            onClick={() => void refreshAvailability()}
            className="rounded-md border border-hairline px-2.5 py-1 text-xs text-ink hover:bg-surface-card"
          >
            {t('asr.refresh')}
          </button>
        </div>

        <label className="flex items-start gap-2 text-xs text-mute">
          <input
            type="checkbox"
            data-testid="asr-online-consent"
            checked={settings.browserOnlineConsent === true}
            onChange={(event) => updateConsent(event.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <span>{t('asr.onlineConsent')}</span>
        </label>
      </div>

      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-ink">{t('asr.providers')}</h3>
          <button
            type="button"
            data-testid="asr-add-provider"
            onClick={startAdd}
            className="rounded-md border border-hairline px-2.5 py-1 text-xs text-mute hover:bg-surface-soft"
          >
            {t('asr.addProvider')}
          </button>
        </div>
        <p className="text-xs leading-relaxed text-mute">{t('asr.providersHint')}</p>

        {settings.providers.length === 0 ? (
          <p data-testid="asr-provider-empty" className="text-xs text-mute">
            {t('asr.providerEmpty')}
          </p>
        ) : (
          <ul className="space-y-2">
            {settings.providers.map((provider) => {
              const issues = testResults[provider.id];
              return (
                <li
                  key={provider.id}
                  data-testid={`asr-provider-${provider.id}`}
                  className="rounded-lg border border-hairline px-3 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm text-ink">{provider.name}</div>
                      <div className="text-[11px] text-mute">
                        {t(TYPE_LABEL_KEY[provider.type])}
                        {provider.model ? ` · ${provider.model}` : ''}
                        {provider.apiKey ? ` · ${t('asr.keyConfigured')}` : ''}
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        data-testid={`asr-test-${provider.id}`}
                        onClick={() => testProvider(provider)}
                        className="rounded-md border border-hairline px-2 py-1 text-[11px] text-mute hover:bg-surface-soft"
                      >
                        {t('asr.test')}
                      </button>
                      <button
                        type="button"
                        data-testid={`asr-edit-${provider.id}`}
                        onClick={() => startEdit(provider)}
                        className="rounded-md border border-hairline px-2 py-1 text-[11px] text-mute hover:bg-surface-soft"
                      >
                        {t('asr.edit')}
                      </button>
                      <button
                        type="button"
                        data-testid={`asr-remove-${provider.id}`}
                        onClick={() => removeProvider(provider.id)}
                        className="rounded-md border border-danger/30 px-2 py-1 text-[11px] text-danger hover:bg-red-50"
                      >
                        {t('asr.remove')}
                      </button>
                    </div>
                  </div>
                  {provider.endpoint && (
                    <div className="truncate font-mono text-[11px] text-mute">
                      {provider.endpoint}
                    </div>
                  )}
                  {BRIDGE_TYPES.has(provider.type) && (
                    <div className="text-[11px] text-warning">{t('asr.bridgeWarning')}</div>
                  )}
                  {issues &&
                    (issues.length === 0 ? (
                      <div
                        data-testid={`asr-test-result-${provider.id}`}
                        className="text-[11px] text-success"
                      >
                        {t('asr.configValid')}
                      </div>
                    ) : (
                      <div
                        data-testid={`asr-test-result-${provider.id}`}
                        className="text-[11px] text-danger"
                      >
                        {t('asr.configMissing')}:{' '}
                        {issues.map((issue) => t(ISSUE_LABEL_KEY[issue])).join('、')}
                      </div>
                    ))}
                </li>
              );
            })}
          </ul>
        )}

        {choosingPreset && (
          <div
            data-testid="asr-preset-picker"
            className="rounded-lg border border-hairline p-3 space-y-2"
          >
            <h4 className="text-xs font-medium text-ink">{t('asr.presets.title')}</h4>
            <p className="text-[11px] leading-relaxed text-mute">{t('asr.presets.description')}</p>
            <div className="grid grid-cols-2 gap-2">
              {ASR_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`asr-preset-${preset.id}`}
                  onClick={() => startFromPreset(preset)}
                  className="text-left rounded-lg border border-hairline px-2.5 py-2 hover:border-primary/50 hover:bg-primary/5"
                >
                  <div className="text-xs font-medium text-ink">{t(preset.nameKey)}</div>
                  <div className="mt-0.5 text-[10px] text-mute">
                    {t(TYPE_LABEL_KEY[preset.type])}
                    {preset.type !== 'openai-compatible' && preset.type !== 'deepseek'
                      ? ` · ${t('asr.presets.noDictation')}`
                      : ''}
                  </div>
                </button>
              ))}
            </div>
            <p className="text-[10px] leading-relaxed text-mute">
              {t('asr.presets.dictationHint')}
            </p>
            <button
              type="button"
              onClick={() => setChoosingPreset(false)}
              className="rounded-md px-2.5 py-1 text-[11px] text-mute hover:bg-surface-soft"
            >
              {t('common.cancel')}
            </button>
          </div>
        )}

        {editing !== null && (
          <div className="rounded-lg border border-hairline p-3 space-y-2">
            <h4 className="text-xs font-medium text-ink">
              {draft.id ? t('asr.editProvider') : t('asr.newProvider')}
            </h4>
            <input
              data-testid="asr-draft-name"
              aria-label={t('asr.field.name')}
              placeholder={t('asr.field.name')}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
            />
            <select
              data-testid="asr-draft-type"
              aria-label={t('asr.field.type')}
              value={draft.type}
              onChange={(event) => {
                // 手动改类型后清空原预设的端点/模型/桥接地址，避免把不匹配的配置保存出去。
                const type = event.target.value as AsrProviderType;
                setDraft({
                  ...draft,
                  type,
                  endpoint: '',
                  model: '',
                  ...(BRIDGE_TYPES.has(type) ? {} : { bridgeUrl: '' }),
                });
                setDraftPreset(null);
              }}
              className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
            >
              {PROVIDER_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(TYPE_LABEL_KEY[type])}
                </option>
              ))}
            </select>

            {draftPreset?.noteKey && (
              <p className="text-[11px] leading-relaxed text-warning">{t(draftPreset.noteKey)}</p>
            )}
            {(draftPreset?.keyUrl || draftPreset?.docsUrl) && (
              <div className="flex gap-3 text-[11px]">
                {draftPreset.keyUrl && (
                  <a
                    href={draftPreset.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary hover:underline"
                  >
                    {t('asr.getKey')}
                  </a>
                )}
                {draftPreset.docsUrl && (
                  <a
                    href={draftPreset.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-mute hover:text-ink"
                  >
                    {t('asr.docs')}
                  </a>
                )}
              </div>
            )}

            {BRIDGE_TYPES.has(draft.type) ? (
              <input
                data-testid="asr-draft-bridge"
                aria-label={t('asr.field.bridgeUrl')}
                placeholder="wss://bridge.example/asr"
                value={draft.bridgeUrl}
                onChange={(event) => setDraft({ ...draft, bridgeUrl: event.target.value })}
                className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 font-mono text-xs text-ink outline-none focus:border-primary"
              />
            ) : (
              <>
                <input
                  data-testid="asr-draft-key"
                  aria-label={t('asr.field.apiKey')}
                  type="password"
                  autoComplete="off"
                  placeholder={draft.id ? t('asr.keyKeepPlaceholder') : t('asr.field.apiKey')}
                  value={draft.apiKey}
                  onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
                  className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
                />
                {draftPreset && draft.type !== 'openai-compatible' ? (
                  <details data-testid="asr-draft-advanced">
                    <summary className="cursor-pointer text-[11px] text-mute">
                      {t('asr.advancedFields')}
                    </summary>
                    <div className="mt-2 space-y-2">
                      <input
                        data-testid="asr-draft-endpoint"
                        aria-label={t('asr.field.endpoint')}
                        placeholder={t('asr.field.endpoint')}
                        value={draft.endpoint}
                        onChange={(event) => setDraft({ ...draft, endpoint: event.target.value })}
                        className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
                      />
                      <input
                        data-testid="asr-draft-model"
                        aria-label={t('asr.field.model')}
                        placeholder={t('asr.field.model')}
                        value={draft.model}
                        onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                        className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
                      />
                    </div>
                  </details>
                ) : (
                  <>
                    <input
                      data-testid="asr-draft-endpoint"
                      aria-label={t('asr.field.endpoint')}
                      placeholder={t('asr.field.endpoint')}
                      value={draft.endpoint}
                      onChange={(event) => setDraft({ ...draft, endpoint: event.target.value })}
                      className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
                    />
                    <input
                      data-testid="asr-draft-model"
                      aria-label={t('asr.field.model')}
                      placeholder={t('asr.field.model')}
                      value={draft.model}
                      onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                      className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
                    />
                  </>
                )}
              </>
            )}
            <input
              data-testid="asr-draft-language"
              aria-label={t('asr.field.language')}
              placeholder={t('asr.field.language')}
              value={draft.language}
              onChange={(event) => setDraft({ ...draft, language: event.target.value })}
              className="w-full rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-sm text-ink outline-none focus:border-primary"
            />
            {BRIDGE_TYPES.has(draft.type) && (
              <p className="text-[11px] leading-relaxed text-warning">{t('asr.bridgeWarning')}</p>
            )}
            {draftIssues.length > 0 && (
              <p data-testid="asr-draft-issues" className="text-xs text-danger">
                {t('asr.configMissing')}:{' '}
                {draftIssues.map((issue) => t(ISSUE_LABEL_KEY[issue])).join('、')}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                data-testid="asr-draft-save"
                onClick={saveDraft}
                className="rounded-md bg-primary px-3 py-1.5 text-xs text-white hover:opacity-90"
              >
                {t('asr.save')}
              </button>
              <button
                type="button"
                data-testid="asr-draft-cancel"
                onClick={() => setEditing(null)}
                className="rounded-md border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" data-testid="asr-error" className="text-xs text-danger">
          {error}
        </p>
      )}
      <p className={cn('text-[11px] leading-relaxed text-mute')}>{t('asr.footerHint')}</p>
    </div>
  );
}

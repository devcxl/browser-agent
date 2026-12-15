import { useCallback, useEffect, useRef, useState } from 'react';
import type { JevSettings } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { useI18n } from '../../i18n/useI18n';
import { SettingsInput, SettingsSwitch } from '../SettingsControls';
import {
  SettingsItemSaveActions,
  SettingsSaveStatus,
  useManualSetting,
  type SettingsSaveState,
} from './manual-save';

/** Jev 可选决策层设置：本机 API Key、启停与数据披露。各项点击保存后才写入。 */
export function JevSettingsSection() {
  const { t } = useI18n();
  const [jevSettings, setJevSettings] = useState<JevSettings>({ enabled: false, apiKey: '' });
  const jevSettingsRef = useRef(jevSettings);
  jevSettingsRef.current = jevSettings;

  const persist = useCallback(async (next: JevSettings) => {
    await ConfigStore.getInstance().set('jevSettings', next);
    jevSettingsRef.current = next;
    setJevSettings(next);
  }, []);

  useEffect(() => {
    ConfigStore.getInstance()
      .get<JevSettings>('jevSettings')
      .then((settings) => {
        jevSettingsRef.current = settings;
        setJevSettings(settings);
      })
      .catch(() => {
        // 读取失败时保持空默认值；保存前会再次校验密钥
      });
  }, []);

  const apiKeyField = useManualSetting<string>({
    value: jevSettings.apiKey,
    normalize: (raw) => raw.trim(),
    // 留空视为未改动：既不清除已保存密钥，也不阻塞离开
    ignoreEmpty: true,
    commit: async (next) => {
      await persist({ ...jevSettingsRef.current, apiKey: next });
    },
  });

  const enabledField = useManualSetting<boolean>({
    value: jevSettings.enabled,
    commit: async (next) => {
      await persist({ ...jevSettingsRef.current, enabled: next });
    },
  });

  // 清除密钥是显式独立操作，点击后直接写入并保留失败重试入口
  const [clearState, setClearState] = useState<SettingsSaveState>('idle');
  const [clearError, setClearError] = useState<string | null>(null);
  const clearTargetRef = useRef<JevSettings | null>(null);

  const runClearApiKey = useCallback(async () => {
    const next = clearTargetRef.current ?? { enabled: false, apiKey: '' };
    clearTargetRef.current = next;
    setClearState('saving');
    setClearError(null);
    try {
      await persist(next);
      clearTargetRef.current = null;
      setClearState('saved');
    } catch {
      setClearState('error');
      setClearError(t('settings.save.failed'));
    }
  }, [persist, t]);

  const handleClearApiKey = () => {
    clearTargetRef.current = { enabled: false, apiKey: '' };
    void runClearApiKey();
  };

  return (
    <div className="max-w-xl space-y-4">
      <div>
        <h3 className="text-sm font-medium text-ink">{t('settings.jev.title')}</h3>
        <p className="mt-1 text-xs leading-relaxed text-mute">{t('settings.jev.description')}</p>
      </div>

      <label className="block">
        <span className="text-sm text-mute">{t('settings.jev.apiKey')}</span>
        <SettingsInput
          type="password"
          autoComplete="off"
          aria-label={t('settings.jev.apiKey')}
          data-testid="jev-api-key-input"
          placeholder={t('settings.jev.apiKeyPlaceholder')}
          className="mt-1"
          value={apiKeyField.value}
          onChange={(event) => apiKeyField.setValue(event.target.value)}
        />
      </label>
      <p className="text-xs leading-relaxed text-mute">{t('settings.jev.apiKeyHint')}</p>
      <SettingsItemSaveActions controller={apiKeyField} testId="jev-api-key" />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleClearApiKey}
          disabled={!jevSettings.apiKey || clearState === 'saving'}
          className="rounded-md border border-hairline px-3 py-1.5 text-sm text-mute hover:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('settings.jev.clearApiKey')}
        </button>
        <SettingsSaveStatus
          state={clearState}
          error={clearError}
          onRetry={() => void runClearApiKey()}
          onDiscard={() => {
            clearTargetRef.current = null;
            setClearState('idle');
            setClearError(null);
          }}
          testId="jev-clear-key-status"
        />
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <SettingsSwitch
            checked={enabledField.value}
            disabled={!jevSettings.apiKey}
            aria-label={t('settings.jev.enabled')}
            onClick={() => enabledField.setValue((value) => !value)}
          />
          <span className="text-sm font-medium text-ink">{t('settings.jev.enabled')}</span>
        </label>
        <SettingsItemSaveActions controller={enabledField} testId="jev-enabled" />
      </div>

      <p className="text-xs leading-relaxed text-mute">{t('settings.jev.dataDisclosure')}</p>
      <p className="rounded-lg bg-surface-soft px-3 py-2 text-xs leading-relaxed text-mute">
        {t('settings.jev.storageDisclosure')}
      </p>
    </div>
  );
}

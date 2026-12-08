import { useEffect, useState } from 'react';
import type { JevSettings } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { useI18n } from '../../i18n/useI18n';
import { SettingsInput, SettingsSwitch } from '../SettingsControls';

/** Jev 可选决策层设置：本机 API Key、启停与数据披露。 */
export function JevSettingsSection() {
  const { t } = useI18n();
  const [jevSettings, setJevSettings] = useState<JevSettings>({ enabled: false, apiKey: '' });
  const [jevApiKeyInput, setJevApiKeyInput] = useState('');
  const [jevSaveStatus, setJevSaveStatus] = useState<'saved' | 'error' | null>(null);

  useEffect(() => {
    ConfigStore.getInstance()
      .get<JevSettings>('jevSettings')
      .then((settings) => {
        setJevSettings(settings);
        setJevApiKeyInput(settings.apiKey);
      });
  }, []);

  const handleSaveApiKey = async () => {
    const apiKey = jevApiKeyInput.trim();
    if (!apiKey) return;

    const nextSettings = { ...jevSettings, apiKey };
    try {
      await ConfigStore.getInstance().set('jevSettings', nextSettings);
      setJevSettings(nextSettings);
      setJevApiKeyInput(apiKey);
      setJevSaveStatus('saved');
    } catch {
      setJevSaveStatus('error');
    }
  };

  const handleClearApiKey = async () => {
    const nextSettings = { enabled: false, apiKey: '' };
    try {
      await ConfigStore.getInstance().set('jevSettings', nextSettings);
      setJevSettings(nextSettings);
      setJevApiKeyInput('');
      setJevSaveStatus(null);
    } catch {
      setJevSaveStatus('error');
    }
  };

  const handleToggle = async () => {
    if (!jevSettings.apiKey) return;
    const nextSettings = { ...jevSettings, enabled: !jevSettings.enabled };
    try {
      await ConfigStore.getInstance().set('jevSettings', nextSettings);
      setJevSettings(nextSettings);
      setJevSaveStatus(null);
    } catch {
      setJevSaveStatus('error');
    }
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
          value={jevApiKeyInput}
          onChange={(event) => {
            setJevApiKeyInput(event.target.value);
            setJevSaveStatus(null);
          }}
          placeholder={t('settings.jev.apiKeyPlaceholder')}
          className="mt-1"
        />
      </label>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleSaveApiKey}
          disabled={!jevApiKeyInput.trim()}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-on-primary hover:bg-primary-active disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('settings.jev.saveApiKey')}
        </button>
        <button
          type="button"
          onClick={handleClearApiKey}
          disabled={!jevSettings.apiKey}
          className="rounded-md border border-hairline px-3 py-1.5 text-sm text-mute hover:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('settings.jev.clearApiKey')}
        </button>
      </div>

      <label className="flex items-center gap-2">
        <SettingsSwitch
          checked={jevSettings.enabled}
          disabled={!jevSettings.apiKey}
          aria-label={t('settings.jev.enabled')}
          onClick={handleToggle}
        />
        <span className="text-sm font-medium text-ink">{t('settings.jev.enabled')}</span>
      </label>

      <p className="text-xs leading-relaxed text-mute">{t('settings.jev.dataDisclosure')}</p>
      <p className="rounded-lg bg-surface-soft px-3 py-2 text-xs leading-relaxed text-mute">
        {t('settings.jev.storageDisclosure')}
      </p>
      {jevSaveStatus && (
        <p
          role="status"
          className={jevSaveStatus === 'saved' ? 'text-xs text-success' : 'text-xs text-danger'}
        >
          {t(jevSaveStatus === 'saved' ? 'settings.jev.saved' : 'settings.jev.saveFailed')}
        </p>
      )}
    </div>
  );
}

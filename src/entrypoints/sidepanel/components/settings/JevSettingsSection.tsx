import { useEffect, useRef, useState } from 'react';
import type { JevSettings } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { useI18n } from '../../i18n/useI18n';
import { SettingsInput, SettingsSwitch } from '../SettingsControls';
import { SettingsSaveStatus, useAutoSaveText, useSettingSave } from './auto-save';

/** Jev 可选决策层设置：本机 API Key、启停与数据披露。密钥停止输入或失焦后自动保存。 */
export function JevSettingsSection() {
  const { t } = useI18n();
  const saver = useSettingSave();
  const [jevSettings, setJevSettings] = useState<JevSettings>({ enabled: false, apiKey: '' });
  const jevSettingsRef = useRef(jevSettings);
  jevSettingsRef.current = jevSettings;

  /** 写入成功后同步本地状态；失败时抛给 saver 展示「未生效」 */
  const persist = async (next: JevSettings) => {
    await ConfigStore.getInstance().set('jevSettings', next);
    jevSettingsRef.current = next;
    setJevSettings(next);
  };

  useEffect(() => {
    ConfigStore.getInstance()
      .get<JevSettings>('jevSettings')
      .then((settings) => {
        jevSettingsRef.current = settings;
        setJevSettings(settings);
      })
      .catch(() => {
        // 读取失败时保持空默认值；写入前会再次校验密钥
      });
  }, []);

  const apiKeyField = useAutoSaveText({
    value: jevSettings.apiKey,
    saver,
    normalize: (raw) => raw.trim(),
    // 空输入不能覆盖已保存的密钥；清空密钥必须走独立的「清除」动作
    validate: (next) => (next ? null : t('settings.jev.apiKeyRequired')),
    commit: async (next) => {
      await persist({ ...jevSettingsRef.current, apiKey: next });
    },
  });

  const handleClearApiKey = () => {
    // 取消尚未提交的密钥草稿，避免清空后又被防抖写回
    apiKeyField.setValue('');
    void saver.save(async () => {
      await persist({ enabled: false, apiKey: '' });
    });
  };

  const handleToggle = () => {
    if (!jevSettingsRef.current.apiKey) return;
    void saver.save(async () => {
      await persist({
        ...jevSettingsRef.current,
        enabled: !jevSettingsRef.current.enabled,
      });
    });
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
          {...apiKeyField.inputProps}
        />
      </label>
      <p className="text-xs leading-relaxed text-mute">{t('settings.jev.apiKeyHint')}</p>

      <div className="flex flex-wrap items-center gap-2">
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

      <SettingsSaveStatus
        state={saver.state}
        error={saver.error}
        onRetry={() => void apiKeyField.retry()}
        onDiscard={() => {
          apiKeyField.reset();
          saver.discard();
        }}
        testId="jev-settings-save-status"
      />
    </div>
  );
}

import { useCallback, useState } from 'react';
import type { ExpertModeSettings } from '../../types';
import type { ExpertApiDomain } from '@/shared/types';
import { getSupportedExpertDomains } from '@/shared/capabilities';
import { getRequiredPermissions, requestPermissions } from '@/shared/permissions';
import { getAdapter } from '@/adapters';
import { useI18n } from '../../i18n/useI18n';
import { SettingsCheckbox } from '../SettingsControls';

interface Props {
  expertMode: ExpertModeSettings;
  onSaveExpertMode: (settings: ExpertModeSettings) => void;
}

/** Expert Mode：总开关 + 当前浏览器支持的 API 域；需要时请求可选权限。 */
export function ExpertSettingsSection({ expertMode, onSaveExpertMode }: Props) {
  const { t } = useI18n();
  const [permissionError, setPermissionError] = useState<string | null>(null);

  const handleToggleSwitch = useCallback(
    async (domain: ExpertApiDomain, enabled: boolean) => {
      if (enabled) {
        const required = getRequiredPermissions(domain);
        if (required.length > 0 && !(await requestPermissions(required))) {
          setPermissionError(t('settings.expert.permissionDenied', { domain }));
          return;
        }
      }
      setPermissionError(null);
      onSaveExpertMode({
        ...expertMode,
        switches: { ...expertMode.switches, [domain]: enabled },
      });
    },
    [expertMode, onSaveExpertMode, t],
  );

  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-center gap-2">
        <SettingsCheckbox
          checked={expertMode.enabled}
          onChange={(e) => onSaveExpertMode({ ...expertMode, enabled: e.target.checked })}
        />
        <span className="text-sm font-medium text-ink">{t('settings.expert.title')}</span>
      </label>
      {expertMode.enabled && (
        <div className="ml-5 space-y-2 border-l-2 border-hairline-strong pl-3">
          <p className="text-xs text-mute">{t('settings.expert.subSwitchHint')}</p>
          {getSupportedExpertDomains(getAdapter().browserType).map((domain) => (
            <label key={domain} className="flex cursor-pointer items-start gap-2 py-1">
              <SettingsCheckbox
                checked={expertMode.switches[domain] ?? false}
                onChange={(e) => {
                  void handleToggleSwitch(domain, e.target.checked);
                }}
                className="mt-0.5"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-ink">{domain}</span>
                <span className="block text-xs text-mute leading-tight">
                  {t(`settings.expert.domains.${domain}` as any)}
                </span>
              </span>
            </label>
          ))}
          {permissionError && (
            <p role="alert" className="text-xs text-danger">
              {permissionError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

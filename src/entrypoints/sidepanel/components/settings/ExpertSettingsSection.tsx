import { useCallback, useRef, useState, type RefObject } from 'react';
import type { ExpertModeSettings } from '../../types';
import type { ExpertApiDomain } from '@/shared/types';
import { getSupportedExpertDomains } from '@/shared/capabilities';
import { getRequiredPermissions, requestPermissions } from '@/shared/permissions';
import { getAdapter } from '@/adapters';
import { useI18n } from '../../i18n/useI18n';
import { SettingsCheckbox } from '../SettingsControls';
import { SettingsItemSaveActions, useManualSetting } from './manual-save';

interface Props {
  expertMode: ExpertModeSettings;
  onSaveExpertMode: (settings: ExpertModeSettings) => Promise<void> | void;
}

function ExpertDomainRow({
  domain,
  expertMode,
  expertModeRef,
  onSaveExpertMode,
  permissionDeniedMessage,
}: {
  domain: ExpertApiDomain;
  expertMode: ExpertModeSettings;
  expertModeRef: RefObject<ExpertModeSettings>;
  onSaveExpertMode: (settings: ExpertModeSettings) => Promise<void> | void;
  permissionDeniedMessage: string;
}) {
  const { t } = useI18n();
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const controller = useManualSetting<boolean>({
    value: expertMode.switches[domain] ?? false,
    commit: async (enabled) => {
      await onSaveExpertMode({
        ...expertModeRef.current,
        switches: { ...expertModeRef.current.switches, [domain]: enabled },
      });
    },
  });

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (controller.value) {
      const required = getRequiredPermissions(domain);
      if (required.length > 0 && !(await requestPermissions(required))) {
        setPermissionError(permissionDeniedMessage);
        return false;
      }
    }
    setPermissionError(null);
    return controller.save();
  }, [controller, domain, permissionDeniedMessage]);

  return (
    <div className="border-l-2 border-hairline-strong pl-3 py-1 space-y-1">
      <label className="flex cursor-pointer items-start gap-2">
        <SettingsCheckbox
          checked={controller.value}
          onChange={(event) => {
            setPermissionError(null);
            controller.setValue(event.target.checked);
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
      <SettingsItemSaveActions
        controller={{ ...controller, save: handleSave }}
        testId={`expert-domain-${domain}`}
      />
      {permissionError && (
        <p role="alert" className="text-xs text-danger">
          {permissionError}
        </p>
      )}
    </div>
  );
}

/** Expert Mode：总开关 + 当前浏览器支持的 API 域；各项手动保存，需要时请求可选权限。 */
export function ExpertSettingsSection({ expertMode, onSaveExpertMode }: Props) {
  const { t } = useI18n();
  const expertModeRef = useRef(expertMode);
  expertModeRef.current = expertMode;

  const master = useManualSetting<boolean>({
    value: expertMode.enabled,
    commit: async (next) => {
      await onSaveExpertMode({ ...expertModeRef.current, enabled: next });
    },
  });

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label className="flex cursor-pointer items-center gap-2">
          <SettingsCheckbox
            checked={master.value}
            onChange={(event) => master.setValue(event.target.checked)}
          />
          <span className="text-sm font-medium text-ink">{t('settings.expert.title')}</span>
        </label>
        <SettingsItemSaveActions controller={master} testId="expert-enabled" />
      </div>
      {expertMode.enabled && (
        <div className="ml-5 space-y-2">
          <p className="text-xs text-mute">{t('settings.expert.subSwitchHint')}</p>
          {getSupportedExpertDomains(getAdapter().browserType).map((domain) => (
            <ExpertDomainRow
              key={domain}
              domain={domain}
              expertMode={expertMode}
              expertModeRef={expertModeRef}
              onSaveExpertMode={onSaveExpertMode}
              permissionDeniedMessage={t('settings.expert.permissionDenied', { domain })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

import { useRef } from 'react';
import type { AgentSettings } from '../../types';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import { useI18n } from '../../i18n/useI18n';
import { SettingsTextarea, SettingsSwitch } from '../SettingsControls';
import { useManualSetting } from './manual-save';

interface Props {
  resetToken: number;
  agentSettings: AgentSettings;
  onSaveAgentSettings: (settings: AgentSettings) => Promise<void> | void;
  readOnlyMode: boolean;
  onSaveReadOnlyMode: (next: boolean) => Promise<void> | void;
}

/** Agent tab：只读模式、YOLO 模式、系统提示词与熔断说明。由分类 header 统一保存。 */
export function AgentSettingsSection({
  resetToken,
  agentSettings,
  onSaveAgentSettings,
  readOnlyMode,
  onSaveReadOnlyMode,
}: Props) {
  const { t } = useI18n();
  const agentSettingsRef = useRef(agentSettings);
  agentSettingsRef.current = agentSettings;
  const systemPrompt = useManualSetting<string>({
    value: agentSettings.systemPrompt,
    resetKey: resetToken,
    // 空串回退默认值，避免把空提示词写进运行配置
    normalize: (raw) => raw.trim() || DEFAULT_SYSTEM_PROMPT,
    commit: async (next) => {
      const nextSettings = { ...agentSettingsRef.current, systemPrompt: next };
      await onSaveAgentSettings(nextSettings);
      agentSettingsRef.current = nextSettings;
    },
  });

  const readOnly = useManualSetting<boolean>({
    value: readOnlyMode,
    commit: async (next) => {
      await onSaveReadOnlyMode(next);
    },
  });

  const yolo = useManualSetting<boolean>({
    value: agentSettings.yoloMode === true,
    commit: async (next) => {
      const nextSettings = { ...agentSettingsRef.current, yoloMode: next };
      await onSaveAgentSettings(nextSettings);
      agentSettingsRef.current = nextSettings;
    },
  });

  /** 恢复默认提示词只更新草稿，由用户点击保存后才写入 */
  const handleResetSystemPrompt = () => {
    systemPrompt.setValue(DEFAULT_SYSTEM_PROMPT);
  };

  return (
    <div className="max-w-xl space-y-4">
      <div
        data-testid="read-only-mode-card"
        className="rounded-xl border border-hairline p-3 space-y-2"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-ink">{t('settings.readOnly.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-mute">
              {t('settings.readOnly.description')}
            </p>
            <p
              data-testid="read-only-mode-scope"
              className="mt-1 text-xs leading-relaxed text-mute"
            >
              {t('settings.readOnly.scope')}
            </p>
          </div>
          <SettingsSwitch
            checked={readOnly.value}
            aria-label={t('settings.readOnly.toggle')}
            data-testid="read-only-mode-switch"
            onClick={() => readOnly.setValue((value) => !value)}
          />
        </div>
      </div>

      <div
        data-testid="yolo-mode-card"
        className="rounded-xl border border-danger/40 bg-danger/5 p-3 space-y-2"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-danger">{t('settings.yolo.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-mute">
              {t('settings.yolo.description')}
            </p>
          </div>
          <SettingsSwitch
            checked={yolo.value}
            aria-label={t('settings.yolo.toggle')}
            data-testid="yolo-mode-switch"
            onClick={() => yolo.setValue((value) => !value)}
          />
        </div>
        <p className="text-xs leading-relaxed text-danger">{t('settings.yolo.warning')}</p>
      </div>

      <label className="block">
        <span className="text-sm text-mute">{t('settings.agent.systemPrompt')}</span>
        <SettingsTextarea
          rows={4}
          aria-label={t('settings.agent.systemPrompt')}
          data-testid="agent-system-prompt-input"
          className="mt-1"
          value={systemPrompt.value}
          onChange={(event) => systemPrompt.setValue(event.target.value)}
        />
      </label>
      <p className="text-xs leading-relaxed text-mute">{t('settings.agent.systemPromptHint')}</p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleResetSystemPrompt}
          data-testid="agent-system-prompt-reset"
          className="rounded-md border border-hairline px-3 py-1.5 text-sm text-mute hover:bg-surface-soft"
        >
          {t('settings.agent.systemPromptReset')}
        </button>
      </div>

      <div
        data-testid="agent-circuit-breaker-info"
        className="space-y-2 rounded-xl border border-hairline p-3"
      >
        <h3 className="text-sm font-medium text-ink">{t('settings.agent.circuitBreakerTitle')}</h3>
        <p className="text-xs leading-relaxed text-mute">
          {t('settings.agent.circuitBreakerDesc')}
        </p>
        <p className="rounded-lg bg-surface-soft px-3 py-2 text-xs leading-relaxed text-mute">
          {t('settings.agent.circuitBreakerHint')}
        </p>
      </div>
    </div>
  );
}

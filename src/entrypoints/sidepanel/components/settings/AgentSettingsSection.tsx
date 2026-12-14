import { useEffect, useRef, useState } from 'react';
import type { AgentSettings } from '../../types';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import { useI18n } from '../../i18n/useI18n';
import { SettingsTextarea, SettingsSwitch } from '../SettingsControls';
import {
  SettingsSaveStatus,
  useAutoSaveText,
  useSettingSave,
  type SettingsSaveState,
} from './auto-save';

interface Props {
  resetToken: number;
  agentSettings: AgentSettings;
  onSaveAgentSettings: (settings: AgentSettings) => Promise<void> | void;
  readOnlyMode: boolean;
  onSaveReadOnlyMode: (next: boolean) => Promise<void> | void;
}

/** Agent tab：只读模式、系统提示词与熔断说明。系统提示词停止输入或失焦后自动保存。 */
export function AgentSettingsSection({
  resetToken,
  agentSettings,
  onSaveAgentSettings,
  readOnlyMode,
  onSaveReadOnlyMode,
}: Props) {
  const { t } = useI18n();
  const promptSaver = useSettingSave();
  const readOnlySaver = useSettingSave();
  const agentSettingsRef = useRef(agentSettings);
  agentSettingsRef.current = agentSettings;
  // 开关的乐观值：连续点击时基于最新意图取反，失败后回到 prop 中的上次有效值
  const [readOnlyDraft, setReadOnlyDraft] = useState(readOnlyMode);
  const readOnlyModeRef = useRef(readOnlyMode);
  readOnlyModeRef.current = readOnlyMode;
  useEffect(() => setReadOnlyDraft(readOnlyMode), [readOnlyMode]);

  const systemPrompt = useAutoSaveText({
    value: agentSettings.systemPrompt,
    resetKey: resetToken,
    saver: promptSaver,
    // 空串回退默认值，避免把空提示词写进运行配置
    normalize: (raw) => raw.trim() || DEFAULT_SYSTEM_PROMPT,
    commit: async (next) => {
      await onSaveAgentSettings({ ...agentSettingsRef.current, systemPrompt: next });
    },
  });

  const handleToggleReadOnly = () => {
    const next = !readOnlyDraft;
    setReadOnlyDraft(next);
    void readOnlySaver
      .save(async () => {
        await onSaveReadOnlyMode(next);
      })
      .then((ok) => {
        if (!ok) setReadOnlyDraft(readOnlyModeRef.current);
      });
  };

  /** 开关与提示词各自持有保存状态；任一失败都必须保持可见，不能被另一项成功掩盖 */
  const saveState: SettingsSaveState =
    promptSaver.state === 'error' || readOnlySaver.state === 'error'
      ? 'error'
      : promptSaver.state === 'saving' || readOnlySaver.state === 'saving'
        ? 'saving'
        : promptSaver.state === 'saved' || readOnlySaver.state === 'saved'
          ? 'saved'
          : 'idle';
  const saveError = promptSaver.error ?? readOnlySaver.error;

  /** 恢复默认系统提示词并立即保存（即使当前已保存值恰好是默认值也明确写回一次） */
  const handleResetSystemPrompt = () => {
    systemPrompt.setValue(DEFAULT_SYSTEM_PROMPT);
    void systemPrompt.commit({ force: true });
  };

  return (
    <div className="max-w-xl space-y-4">
      <div
        data-testid="read-only-mode-card"
        className="flex items-start justify-between gap-3 rounded-xl border border-hairline p-3"
      >
        <div>
          <h3 className="text-sm font-medium text-ink">{t('settings.readOnly.title')}</h3>
          <p className="mt-1 text-xs leading-relaxed text-mute">
            {t('settings.readOnly.description')}
          </p>
        </div>
        <SettingsSwitch
          checked={readOnlyDraft}
          aria-label={t('settings.readOnly.toggle')}
          data-testid="read-only-mode-switch"
          onClick={handleToggleReadOnly}
        />
      </div>

      <label className="block">
        <span className="text-sm text-mute">{t('settings.agent.systemPrompt')}</span>
        <SettingsTextarea
          rows={4}
          aria-label={t('settings.agent.systemPrompt')}
          data-testid="agent-system-prompt-input"
          className="mt-1"
          {...systemPrompt.inputProps}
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
        <SettingsSaveStatus
          state={saveState}
          error={saveError}
          onRetry={() => {
            void systemPrompt.retry();
            void readOnlySaver.retry();
          }}
          onDiscard={() => {
            systemPrompt.reset();
            promptSaver.discard();
            readOnlySaver.discard();
            setReadOnlyDraft(readOnlyModeRef.current);
          }}
          testId="agent-settings-save-status"
        />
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

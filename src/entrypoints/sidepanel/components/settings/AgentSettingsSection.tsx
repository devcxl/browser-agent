import { useEffect, useState } from 'react';
import type { AgentSettings } from '../../types';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import { useI18n } from '../../i18n/useI18n';
import { SettingsTextarea, SettingsSwitch } from '../SettingsControls';

interface Props {
  resetToken: number;
  agentSettings: AgentSettings;
  onSaveAgentSettings: (settings: AgentSettings) => void;
  readOnlyMode: boolean;
  onSaveReadOnlyMode: (next: boolean) => void;
}

/** Agent tab：只读模式、系统提示词草稿与熔断说明。 */
export function AgentSettingsSection({
  resetToken,
  agentSettings,
  onSaveAgentSettings,
  readOnlyMode,
  onSaveReadOnlyMode,
}: Props) {
  const { t } = useI18n();
  const [systemPromptInput, setSystemPromptInput] = useState(agentSettings.systemPrompt);
  const [systemPromptSaveStatus, setSystemPromptSaveStatus] = useState<'saved' | null>(null);

  // 面板每次「打开」都从已保存的 agentSettings 重建草稿：
  // SettingsPanel 常驻挂载、仅用 open 控制显隐，如果只在首次挂载初始化，
  // 用户编辑后关掉再打开会看到未保存的旧草稿。
  //
  // resetToken 由父级在 open 的上升沿递增；不直接依赖 agentSettings.systemPrompt：
  // 保存本身会更新 agentSettings，若把它放进依赖，保存后立刻重跑 effect 会把
  // 刚设好的「已保存」提示清掉，用户永远看不到保存成功。
  useEffect(() => {
    setSystemPromptInput(agentSettings.systemPrompt);
    setSystemPromptSaveStatus(null);
    // agentSettings.systemPrompt 故意不进依赖，见上面的说明
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetToken]);

  /** 保存自定义系统提示词；空串回退为默认值 */
  const handleSaveSystemPrompt = () => {
    const prompt = systemPromptInput.trim() || DEFAULT_SYSTEM_PROMPT;
    onSaveAgentSettings({ ...agentSettings, systemPrompt: prompt });
    setSystemPromptInput(prompt);
    setSystemPromptSaveStatus('saved');
  };

  /** 恢复默认系统提示词 */
  const handleResetSystemPrompt = () => {
    setSystemPromptInput(DEFAULT_SYSTEM_PROMPT);
    onSaveAgentSettings({ ...agentSettings, systemPrompt: DEFAULT_SYSTEM_PROMPT });
    setSystemPromptSaveStatus(null);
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
          checked={readOnlyMode}
          aria-label={t('settings.readOnly.toggle')}
          data-testid="read-only-mode-switch"
          onClick={() => onSaveReadOnlyMode(!readOnlyMode)}
        />
      </div>

      <label className="block">
        <span className="text-sm text-mute">{t('settings.agent.systemPrompt')}</span>
        <SettingsTextarea
          rows={4}
          aria-label={t('settings.agent.systemPrompt')}
          data-testid="agent-system-prompt-input"
          value={systemPromptInput}
          onChange={(event) => {
            setSystemPromptInput(event.target.value);
            setSystemPromptSaveStatus(null);
          }}
          className="mt-1"
        />
      </label>
      <p className="text-xs leading-relaxed text-mute">{t('settings.agent.systemPromptHint')}</p>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleSaveSystemPrompt}
          data-testid="agent-system-prompt-save"
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-on-primary hover:bg-primary-active"
        >
          {t('common_save')}
        </button>
        <button
          type="button"
          onClick={handleResetSystemPrompt}
          data-testid="agent-system-prompt-reset"
          className="rounded-md border border-hairline px-3 py-1.5 text-sm text-mute hover:bg-surface-soft"
        >
          {t('settings.agent.systemPromptReset')}
        </button>
        {systemPromptSaveStatus === 'saved' && (
          <span
            role="status"
            data-testid="agent-system-prompt-saved"
            className="text-xs text-success"
          >
            {t('settings.agent.systemPromptSaved')}
          </span>
        )}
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

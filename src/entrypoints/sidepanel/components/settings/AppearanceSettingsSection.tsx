import { useCallback, useEffect, useState } from 'react';
import type { ChatDetailLevel, UserPreferences } from '@/shared/types';
import { CHAT_DETAIL_LEVELS, DEFAULT_CHAT_DETAIL_LEVEL } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { DEFAULT_ACCENT_COLOR, normalizeAccentColor } from '@/shared/accent-palette';
import { useI18n } from '../../i18n/useI18n';
import { applyTheme } from '../../theme';
import { cn } from '../../utils';
import { SettingsSelect } from '../SettingsControls';

/** 外观 tab 的预设色板（首项与默认主色保持一致） */
const ACCENT_PRESETS = [
  DEFAULT_ACCENT_COLOR,
  '#be123c',
  '#7c3aed',
  '#2563eb',
  '#059669',
  '#b45309',
] as const;

/** 外观设置：主题与主色。状态自包含，避免 SettingsPanel 为每个 tab 保存草稿。 */
export function AppearanceSettingsSection() {
  const { t } = useI18n();
  const [theme, setTheme] = useState<UserPreferences['theme']>('system');
  const [accentColor, setAccentColor] = useState(DEFAULT_ACCENT_COLOR);
  const [detailLevel, setDetailLevel] = useState<ChatDetailLevel>(DEFAULT_CHAT_DETAIL_LEVEL);
  const [openSelectId, setOpenSelectId] = useState<string | null>(null);

  useEffect(() => {
    ConfigStore.getInstance()
      .get<UserPreferences>('preferences')
      .then((prefs) => {
        setTheme(prefs.theme ?? 'system');
        setAccentColor(normalizeAccentColor(prefs.accentColor));
        setDetailLevel(prefs.chatDetailLevel ?? DEFAULT_CHAT_DETAIL_LEVEL);
      });
  }, []);

  /** 统一偏好写入：读-改-写集中一处，避免两个 handler 各自复制 */
  const updatePreferences = useCallback(async (patch: Partial<UserPreferences>) => {
    const configStore = ConfigStore.getInstance();
    const preferences = await configStore.get<UserPreferences>('preferences');
    await configStore.set('preferences', { ...preferences, ...patch });
  }, []);

  const handleThemeChange = async (nextTheme: UserPreferences['theme']) => {
    setTheme(nextTheme);
    applyTheme(nextTheme, accentColor);
    await updatePreferences({ theme: nextTheme });
  };

  const handleAccentChange = async (nextColor: string) => {
    const normalized = normalizeAccentColor(nextColor);
    setAccentColor(normalized);
    applyTheme(theme, normalized);
    await updatePreferences({ accentColor: normalized });
  };

  const handleDetailLevelChange = async (nextLevel: ChatDetailLevel) => {
    setDetailLevel(nextLevel);
    await updatePreferences({ chatDetailLevel: nextLevel });
  };

  const detailLevelIndex = CHAT_DETAIL_LEVELS.indexOf(detailLevel);

  return (
    <div className="space-y-3">
      <div>
        <span className="text-sm font-medium text-ink">{t('settings.theme.label')}</span>
        <SettingsSelect
          id="settings-theme-select"
          label={t('settings.theme.label')}
          value={theme}
          options={[
            { value: 'system', label: t('settings.theme.system') },
            { value: 'light', label: t('settings.theme.light') },
            { value: 'dark', label: t('settings.theme.dark') },
          ]}
          onChange={(value) => handleThemeChange(value as UserPreferences['theme'])}
          openSelectId={openSelectId}
          onOpenChange={setOpenSelectId}
          className="mt-1"
        />
      </div>

      <div className="border-t border-hairline pt-3">
        <span className="text-sm font-medium text-ink">{t('settings.accent.label')}</span>
        <p className="mt-0.5 text-xs text-mute">{t('settings.accent.description')}</p>

        <div
          role="group"
          aria-label={t('settings.accent.label')}
          className="mt-2 flex flex-wrap items-center gap-2"
        >
          {ACCENT_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              data-testid={`accent-preset-${preset.slice(1)}`}
              aria-label={t('settings.accent.preset', { color: preset })}
              aria-pressed={accentColor === preset}
              onClick={() => handleAccentChange(preset)}
              className={cn(
                'size-7 rounded-full border border-hairline transition-transform hover:scale-110',
                accentColor === preset && 'ring-2 ring-primary ring-offset-2 ring-offset-canvas',
              )}
              style={{ backgroundColor: preset }}
            />
          ))}
        </div>

        <div className="mt-3 flex items-center gap-2">
          <input
            type="color"
            data-testid="accent-color-input"
            aria-label={t('settings.accent.custom')}
            value={accentColor}
            onChange={(e) => handleAccentChange(e.target.value)}
            className="h-8 w-10 cursor-pointer rounded border border-hairline bg-surface-card p-0.5"
          />
          <span className="text-xs text-mute">{t('settings.accent.current')}</span>
          <code
            data-testid="accent-color-value"
            className="rounded bg-surface-soft px-1.5 py-0.5 text-xs text-ink"
          >
            {accentColor}
          </code>
        </div>
      </div>

      <div className="border-t border-hairline pt-3">
        <span className="text-sm font-medium text-ink">{t('settings.detailLevel.label')}</span>
        <p className="mt-0.5 text-xs text-mute">{t('settings.detailLevel.description')}</p>

        <input
          type="range"
          data-testid="chat-detail-level-slider"
          aria-label={t('settings.detailLevel.label')}
          aria-valuetext={t(`settings.detailLevel.${detailLevel}`)}
          min={0}
          max={CHAT_DETAIL_LEVELS.length - 1}
          step={1}
          value={detailLevelIndex}
          onChange={(e) =>
            handleDetailLevelChange(CHAT_DETAIL_LEVELS[Number(e.target.value)] ?? detailLevel)
          }
          className="mt-2 w-full accent-primary"
        />

        <div className="mt-1 flex justify-between text-[11px] text-mute">
          {CHAT_DETAIL_LEVELS.map((level) => (
            <span key={level} className={cn(level === detailLevel && 'font-medium text-ink')}>
              {t(`settings.detailLevel.${level}`)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

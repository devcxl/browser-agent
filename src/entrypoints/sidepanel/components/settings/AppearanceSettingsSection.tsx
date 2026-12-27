import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatDetailLevel, UserPreferences } from '@/shared/types';
import {
  CHAT_COLUMN_WIDTH_STEP,
  CHAT_DETAIL_LEVELS,
  DEFAULT_CHAT_COLUMN_WIDTH,
  DEFAULT_CHAT_DETAIL_LEVEL,
  MAX_CHAT_COLUMN_WIDTH,
  MIN_CHAT_COLUMN_WIDTH,
  normalizeChatColumnWidth,
} from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { DEFAULT_ACCENT_COLOR, normalizeAccentColor } from '@/shared/accent-palette';
import { useI18n } from '../../i18n/useI18n';
import { applyTheme } from '../../theme';
import { cn } from '../../utils';
import { SettingsSelect } from '../SettingsControls';
import { useManualSetting } from './manual-save';

/** 外观 tab 的预设色板（首项与默认主色保持一致） */
const ACCENT_PRESETS = [
  DEFAULT_ACCENT_COLOR,
  '#be123c',
  '#7c3aed',
  '#2563eb',
  '#059669',
  '#b45309',
] as const;

/** 外观设置：主题、主色、对话详细度与聊天列宽均为本地草稿，由分类 header 统一保存。 */
export function AppearanceSettingsSection() {
  const { t } = useI18n();
  const [preferences, setPreferences] = useState<Partial<UserPreferences>>({});
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const [openSelectId, setOpenSelectId] = useState<string | null>(null);

  const replacePreferences = useCallback((next: Partial<UserPreferences>) => {
    preferencesRef.current = next;
    setPreferences(next);
  }, []);

  useEffect(() => {
    ConfigStore.getInstance()
      .get<UserPreferences>('preferences')
      .then((prefs) => {
        replacePreferences(prefs);
        applyTheme(
          prefs.theme ?? 'system',
          normalizeAccentColor(prefs.accentColor),
          prefs.chatColumnWidth ?? DEFAULT_CHAT_COLUMN_WIDTH,
        );
      })
      .catch(() => {
        // 读取失败时保持默认值；后续保存会重新读取存储并合并
      });
  }, [replacePreferences]);

  /** 写入时只覆盖本分类管理的字段，避免冲掉其他入口刚改的偏好 */
  const commitPreferences = useCallback(
    async (patch: Partial<UserPreferences>) => {
      const configStore = ConfigStore.getInstance();
      const current = await configStore.get<UserPreferences>('preferences');
      await configStore.set('preferences', {
        ...current,
        ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
        ...(patch.accentColor !== undefined
          ? { accentColor: normalizeAccentColor(patch.accentColor) }
          : {}),
        ...(patch.chatDetailLevel !== undefined ? { chatDetailLevel: patch.chatDetailLevel } : {}),
        ...(patch.chatColumnWidth !== undefined
          ? { chatColumnWidth: normalizeChatColumnWidth(patch.chatColumnWidth) }
          : {}),
      });
      const next = { ...preferencesRef.current, ...patch };
      replacePreferences(next);
      if (
        patch.theme !== undefined ||
        patch.accentColor !== undefined ||
        patch.chatColumnWidth !== undefined
      ) {
        applyTheme(
          next.theme ?? 'system',
          normalizeAccentColor(next.accentColor ?? DEFAULT_ACCENT_COLOR),
          next.chatColumnWidth ?? DEFAULT_CHAT_COLUMN_WIDTH,
        );
      }
    },
    [replacePreferences],
  );

  const theme = useManualSetting<UserPreferences['theme']>({
    value: preferences.theme ?? 'system',
    commit: (next) => commitPreferences({ theme: next }),
  });

  const accent = useManualSetting<string>({
    value: normalizeAccentColor(preferences.accentColor),
    normalize: normalizeAccentColor,
    commit: (next) => commitPreferences({ accentColor: next }),
  });

  const detailLevel = useManualSetting<ChatDetailLevel>({
    value: preferences.chatDetailLevel ?? DEFAULT_CHAT_DETAIL_LEVEL,
    commit: (next) => commitPreferences({ chatDetailLevel: next }),
  });

  const chatColumnWidth = useManualSetting<number>({
    value: preferences.chatColumnWidth ?? DEFAULT_CHAT_COLUMN_WIDTH,
    normalize: normalizeChatColumnWidth,
    commit: (next) => commitPreferences({ chatColumnWidth: next }),
  });

  const detailLevelIndex = CHAT_DETAIL_LEVELS.indexOf(detailLevel.value);

  return (
    <div className="space-y-3">
      <div>
        <span className="text-sm font-medium text-ink">{t('settings.theme.label')}</span>
        <SettingsSelect
          id="settings-theme-select"
          label={t('settings.theme.label')}
          value={theme.value}
          options={[
            { value: 'system', label: t('settings.theme.system') },
            { value: 'light', label: t('settings.theme.light') },
            { value: 'dark', label: t('settings.theme.dark') },
          ]}
          onChange={(value) => theme.setValue(value as UserPreferences['theme'])}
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
              aria-pressed={accent.value === preset}
              onClick={() => accent.setValue(preset)}
              className={cn(
                'size-7 rounded-full border border-hairline transition-transform hover:scale-110',
                accent.value === preset && 'ring-2 ring-primary ring-offset-2 ring-offset-canvas',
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
            value={accent.value}
            onChange={(e) => accent.setValue(e.target.value)}
            className="h-8 w-10 cursor-pointer rounded border border-hairline bg-surface-card p-0.5"
          />
          <span className="text-xs text-mute">{t('settings.accent.current')}</span>
          <code
            data-testid="accent-color-value"
            className="rounded bg-surface-soft px-1.5 py-0.5 text-xs text-ink"
          >
            {accent.value}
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
          aria-valuetext={t(`settings.detailLevel.${detailLevel.value}`)}
          min={0}
          max={CHAT_DETAIL_LEVELS.length - 1}
          step={1}
          value={detailLevelIndex}
          onChange={(e) =>
            detailLevel.setValue(CHAT_DETAIL_LEVELS[Number(e.target.value)] ?? detailLevel.value)
          }
          className="mt-2 w-full accent-primary"
        />

        <div className="mt-1 flex justify-between text-[11px] text-mute">
          {CHAT_DETAIL_LEVELS.map((level) => (
            <span key={level} className={cn(level === detailLevel.value && 'font-medium text-ink')}>
              {t(`settings.detailLevel.${level}`)}
            </span>
          ))}
        </div>
      </div>

      <div className="border-t border-hairline pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">
            {t('settings.chatColumnWidth.label')}
          </span>
          <code
            data-testid="chat-column-width-value"
            className="rounded bg-surface-soft px-1.5 py-0.5 text-xs text-ink"
          >
            {t('settings.chatColumnWidth.value', { width: chatColumnWidth.value })}
          </code>
        </div>
        <p className="mt-0.5 text-xs text-mute">{t('settings.chatColumnWidth.description')}</p>

        <input
          type="range"
          data-testid="chat-column-width-slider"
          aria-label={t('settings.chatColumnWidth.label')}
          aria-valuetext={t('settings.chatColumnWidth.value', { width: chatColumnWidth.value })}
          min={MIN_CHAT_COLUMN_WIDTH}
          max={MAX_CHAT_COLUMN_WIDTH}
          step={CHAT_COLUMN_WIDTH_STEP}
          value={chatColumnWidth.value}
          onChange={(e) => chatColumnWidth.setValue(Number(e.target.value))}
          className="mt-2 w-full accent-primary"
        />

        <div className="mt-1 flex justify-between text-[11px] text-mute">
          <span>{MIN_CHAT_COLUMN_WIDTH}px</span>
          <span>{MAX_CHAT_COLUMN_WIDTH}px</span>
        </div>
      </div>
    </div>
  );
}

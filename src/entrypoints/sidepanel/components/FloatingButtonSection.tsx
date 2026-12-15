import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { FloatingButtonSettings } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import {
  PANEL_WIDTH_DEFAULT,
  PANEL_WIDTH_MAX,
  PANEL_WIDTH_MIN,
  PANEL_WIDTH_STEP,
  clampPanelWidth,
} from '@/shared/panel-width';
import { SettingsSwitch } from './SettingsControls';
import { SettingsItemSaveActions, useManualSetting } from './settings/manual-save';
import { useI18n } from '../i18n/useI18n';

const DEFAULTS: FloatingButtonSettings = {
  enabled: true,
  position: null,
  blacklist: [],
  panelWidth: PANEL_WIDTH_DEFAULT,
};

/**
 * 浮动按钮配置区块。
 * 开关、面板宽度与黑名单均为本地草稿，逐项点击保存后才写入存储；
 * 重置位置是显式独立操作，点击即执行。
 */
export function FloatingButtonSection() {
  const { t } = useI18n();
  const configStore = useMemo(() => ConfigStore.getInstance(), []);
  const [stored, setStored] = useState<FloatingButtonSettings>(DEFAULTS);
  const storedRef = useRef<FloatingButtonSettings>(DEFAULTS);
  const [resetError, setResetError] = useState<string | null>(null);

  const replaceStored = useCallback((next: FloatingButtonSettings) => {
    storedRef.current = next;
    setStored(next);
  }, []);

  // 初始加载 + 订阅持久化变更（不覆盖正在编辑的本地草稿）
  useEffect(() => {
    configStore
      .get<FloatingButtonSettings>('floatingButtonSettings')
      .then((value: FloatingButtonSettings) => {
        if (value) replaceStored({ ...DEFAULTS, ...value });
      })
      .catch(() => {
        // 读取失败时保留默认值；保存仍可进行
      });
    return configStore.onChange((changes: Partial<import('@/shared/types').StorageSchema>) => {
      const raw = changes.floatingButtonSettings;
      if (raw !== undefined) {
        replaceStored({ ...DEFAULTS, ...(raw as FloatingButtonSettings) });
      }
    });
  }, [configStore, replaceStored]);

  const persistPatch = useCallback(
    async (patch: Partial<FloatingButtonSettings>) => {
      const current = await configStore.get<FloatingButtonSettings>('floatingButtonSettings');
      const next = { ...DEFAULTS, ...current, ...patch };
      await configStore.set('floatingButtonSettings', next);
      replaceStored(next);
    },
    [configStore, replaceStored],
  );

  const enabled = useManualSetting<boolean>({
    value: stored.enabled,
    commit: (next) => persistPatch({ enabled: next }),
  });

  const panelWidth = useManualSetting<number>({
    value: clampPanelWidth(stored.panelWidth),
    normalize: (next) => clampPanelWidth(next),
    commit: (next) => persistPatch({ panelWidth: next }),
  });

  const blacklist = useManualSetting<string[]>({
    value: stored.blacklist,
    commit: (next) => persistPatch({ blacklist: next }),
  });

  const handleRemoveFromBlacklist = useCallback(
    (hostname: string) => {
      blacklist.setValue((list) => list.filter((item) => item !== hostname));
    },
    [blacklist],
  );

  const handleResetPosition = useCallback(async () => {
    setResetError(null);
    try {
      await persistPatch({ position: null });
    } catch {
      setResetError(t('settings.save.failed'));
    }
  }, [persistPatch, t]);

  const currentWidth = clampPanelWidth(panelWidth.value);

  return (
    <div className="space-y-4" data-testid="floating-button-section">
      {/* ── 总开关 ───────────────────────────────────── */}
      <div className="border border-hairline rounded-xl px-3 py-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <span className="text-sm font-medium text-ink">
              {t('settings.floatingButton.enabled')}
            </span>
            <p className="text-xs text-mute mt-0.5">{t('settings.floatingButton.enabledDesc')}</p>
          </div>
          <SettingsSwitch
            checked={enabled.value}
            onClick={() => enabled.setValue((value) => !value)}
            aria-label={t('settings.floatingButton.enabled')}
          />
        </div>
        <SettingsItemSaveActions controller={enabled} testId="floating-enabled" />
      </div>

      {/* ── 面板宽度 ─────────────────────────────────── */}
      <div className="border border-hairline rounded-xl px-3 py-3 space-y-2">
        <div className="flex items-center justify-between mb-2">
          <label htmlFor="floating-panel-width" className="text-sm font-medium text-ink">
            {t('settings.floatingButton.panelWidth')}
          </label>
          <span className="text-xs text-mute tabular-nums" data-testid="panel-width-value">
            {t('settings.floatingButton.panelWidthValue', { width: currentWidth })}
          </span>
        </div>
        <input
          id="floating-panel-width"
          type="range"
          min={PANEL_WIDTH_MIN}
          max={PANEL_WIDTH_MAX}
          step={PANEL_WIDTH_STEP}
          value={currentWidth}
          onChange={(event) => panelWidth.setValue(Number(event.target.value))}
          aria-label={t('settings.floatingButton.panelWidth')}
          className="w-full accent-ink"
        />
        <p className="text-xs text-mute mt-1">{t('settings.floatingButton.panelWidthDesc')}</p>
        <SettingsItemSaveActions controller={panelWidth} testId="floating-panel-width" />
      </div>

      {/* ── 黑名单管理 ───────────────────────────────── */}
      <div className="border border-hairline rounded-xl px-3 py-3 space-y-2">
        <h4 className="text-sm font-medium text-ink mb-2">
          {t('settings.floatingButton.blacklist')}
        </h4>
        {blacklist.value.length === 0 ? (
          <p className="text-xs text-mute py-2 text-center">
            {t('settings.floatingButton.blacklistEmpty')}
          </p>
        ) : (
          <ul className="divide-y divide-hairline -mx-3">
            {blacklist.value.map((hostname) => (
              <li key={hostname} className="flex items-center justify-between px-3 py-2">
                <span className="text-sm text-ink truncate">{hostname}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveFromBlacklist(hostname)}
                  className="ml-3 shrink-0 px-2 py-1 text-xs rounded-md border border-danger/30 text-danger hover:bg-red-50 transition-colors"
                >
                  {t('settings.floatingButton.blacklistRemove')}
                </button>
              </li>
            ))}
          </ul>
        )}
        <SettingsItemSaveActions controller={blacklist} testId="floating-blacklist" />
      </div>

      {/* ── 位置重置 ─────────────────────────────────── */}
      <div className="border border-hairline rounded-xl px-3 py-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-ink">
            {t('settings.floatingButton.resetPosition')}
          </span>
          <button
            type="button"
            onClick={() => void handleResetPosition()}
            disabled={stored.position === null}
            className="px-3 py-1.5 text-xs rounded-md border border-hairline text-mute hover:bg-surface-soft disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {t('settings.floatingButton.resetPosition')}
          </button>
        </div>
        {resetError && (
          <p
            role="alert"
            data-testid="floating-reset-position-error"
            className="text-xs text-danger mt-2"
          >
            {resetError}
          </p>
        )}
      </div>
    </div>
  );
}

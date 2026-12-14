import type { Dispatch, SetStateAction } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useI18n } from '../i18n/useI18n';
import { EmbeddedHeader } from './EmbeddedHeader';

interface Props {
  isEmbedded: boolean;
  onEmbeddedClose: () => void;
  embeddedTitle?: string | null;
  embeddedHostname?: string | null;
  embeddedCanExpand?: boolean;
  onEmbeddedExpand?: () => void;
  isHome: boolean;
  activeTitle: string | null;
  hasActiveConversation: boolean;
  loading: boolean;
  exportMenuOpen: boolean;
  setExportMenuOpen: Dispatch<SetStateAction<boolean>>;
  onExport: (format: 'markdown' | 'json') => void;
  onOpenSettings: () => void;
  onOpenDrawer: () => void;
  onOpenVoiceMode?: () => void;
}

/** 顶栏：嵌入模式头部、抽屉/设置/导出菜单与运行进度条。 */
export function AppHeader({
  isEmbedded,
  onEmbeddedClose,
  embeddedTitle,
  embeddedHostname,
  embeddedCanExpand,
  onEmbeddedExpand,
  isHome,
  activeTitle,
  hasActiveConversation,
  loading,
  exportMenuOpen,
  setExportMenuOpen,
  onExport,
  onOpenSettings,
  onOpenDrawer,
  onOpenVoiceMode,
}: Props) {
  const { t } = useI18n();

  return (
    <>
      {/* 内嵌模式头部（标题栏 / 拖动 / 收起） */}
      {isEmbedded && (
        <EmbeddedHeader
          title={embeddedTitle}
          hostname={embeddedHostname}
          canExpand={embeddedCanExpand}
          onExpand={onEmbeddedExpand}
          onClose={onEmbeddedClose}
        />
      )}

      {/* 顶栏 */}
      <header className="h-10 border-b border-hairline bg-canvas flex items-center justify-between px-2 shrink-0">
        <button
          type="button"
          data-testid="drawer-toggle"
          onClick={onOpenDrawer}
          className="w-7 h-7 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
          title={t('sidebar.expand')}
        >
          <svg
            className="w-4 h-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        {!isEmbedded && (
          <span className="text-[13px] font-semibold text-ink tracking-wide truncate px-2">
            {isHome ? t('app.title') : (activeTitle ?? t('app.title'))}
          </span>
        )}
        <div className="flex items-center gap-0.5">
          {onOpenVoiceMode && (
            <button
              type="button"
              data-testid="voice-mode-button"
              onClick={onOpenVoiceMode}
              className="w-7 h-7 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
              title={t('voice.mode.open')}
              aria-label={t('voice.mode.open')}
            >
              <svg
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3zM19 10v2a7 7 0 01-14 0v-2M12 19v4M8 23h8"
                />
              </svg>
            </button>
          )}
          {hasActiveConversation && !isHome && (
            <div className="relative">
              <button
                type="button"
                data-testid="export-button"
                onClick={() => setExportMenuOpen((v) => !v)}
                className="w-7 h-7 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
                title={t('export_title')}
              >
                <svg
                  className="w-4 h-4"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 10v6m0 0l-3-3m3 3l3-3M3 17v2a2 2 0 002 2h14a2 2 0 002-2v-2M3 7V5a2 2 0 012-2h14a2 2 0 012 2v2"
                  />
                </svg>
              </button>
              <AnimatePresence>
                {exportMenuOpen && (
                  <motion.div
                    key="export-menu"
                    data-testid="export-menu"
                    className="absolute right-0 top-8 z-[70] w-40 rounded-lg border border-hairline bg-surface-card shadow-lg py-1"
                    initial={{ opacity: 0, scale: 0.95, y: -6 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{
                      opacity: 0,
                      scale: 0.97,
                      y: -4,
                      transition: { duration: 0.12, ease: 'easeIn' },
                    }}
                    transition={{ type: 'spring', stiffness: 500, damping: 34 }}
                    style={{ transformOrigin: 'top' }}
                  >
                    <button
                      type="button"
                      data-testid="export-markdown"
                      onClick={() => onExport('markdown')}
                      className="w-full text-left px-3 py-1.5 text-xs text-ink hover:bg-surface-soft"
                    >
                      {t('export_markdown')}
                    </button>
                    <button
                      type="button"
                      data-testid="export-json"
                      onClick={() => onExport('json')}
                      className="w-full text-left px-3 py-1.5 text-xs text-ink hover:bg-surface-soft"
                    >
                      {t('export_json')}
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
          <button
            type="button"
            data-testid="settings-button"
            onClick={onOpenSettings}
            className="w-7 h-7 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
            title={t('sidebar.settings')}
          >
            <svg
              className="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c-.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573-1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c.94-1.543.826-3.31 2.37-2.37a1.724 1.724 0 002.573 1.066z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
              />
            </svg>
          </button>
        </div>
      </header>

      {/* 加载进度条（顶栏下方） */}
      {loading && (
        <div className="h-0.5 bg-hairline overflow-hidden shrink-0">
          <div className="h-full bg-primary w-1/3 animate-progress" />
        </div>
      )}
    </>
  );
}

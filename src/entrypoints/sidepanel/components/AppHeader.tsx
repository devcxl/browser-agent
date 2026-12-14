import type { Dispatch, SetStateAction, ReactNode } from 'react';
import type { ComponentProps } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';
import { EmbeddedHeader } from './EmbeddedHeader';
import { ContextUsageRing } from './ContextUsageRing';
import { PageTargetSummary } from './PageTargetSummary';
import { SplitViewControl, type SplitViewControlProps } from './SplitViewControl';
import type { PageTargetBar } from './PageTargetBar';
import type { NavMode } from '../hooks/useNavMode';

interface Props {
  isEmbedded: boolean;
  onEmbeddedClose: () => void;
  /** chat：会话头部；settings：设置分类头部（只保留当前网页、定位与保存状态） */
  mode?: 'chat' | 'settings';
  /** 设置模式下的分类标题；缺省回退到「设置」 */
  settingsTitle?: string | null;
  /** 设置模式的固定保存状态（由保存协调器提供） */
  settingsActions?: ReactNode;
  embeddedTitle?: string | null;
  embeddedHostname?: string | null;
  embeddedCanExpand?: boolean;
  onEmbeddedExpand?: () => void;
  isHome: boolean;
  activeTitle: string | null;
  hasActiveConversation: boolean;
  loading: boolean;
  navMode: NavMode;
  onOpenDrawer: () => void;
  exportMenuOpen: boolean;
  setExportMenuOpen: Dispatch<SetStateAction<boolean>>;
  onExport: (format: 'markdown' | 'json') => void;
  onOpenVoiceMode?: () => void;
  /** 复用网页目标条的状态与能力，只展示当前页与定位入口 */
  pageTargetProps: ComponentProps<typeof PageTargetBar>;
  /** 原生分屏入口；内嵌形态不展示，避免出现两个操作端。 */
  splitViewProps?: SplitViewControlProps;
  /**
   * 操作端交接入口：仅在当前视图非操作端时展示，必须由用户显式点击触发；
   * 视图获得焦点或切换不构成接管。
   */
  controlProps?: {
    canTakeControl: boolean;
    pending?: boolean;
    onTakeControl: () => void;
  };
  /** 本轮上下文占用；额度口径与隐藏规则沿用 ContextUsageRing */
  usage: { used: number; limit: number };
}

/**
 * 聊天头部：会话标题、当前网页与定位入口、上下文用量环、语音与导出。
 *
 * 设置入口在会话导航底部；内嵌形态沿用 EmbeddedHeader 的标题与收起/拖动，
 * 本头部只承载工具栏，避免重复展示标题与当前网页。
 */
export function AppHeader({
  isEmbedded,
  onEmbeddedClose,
  mode = 'chat',
  settingsTitle,
  settingsActions,
  embeddedTitle,
  embeddedHostname,
  embeddedCanExpand,
  onEmbeddedExpand,
  isHome,
  activeTitle,
  hasActiveConversation,
  loading,
  navMode,
  onOpenDrawer,
  exportMenuOpen,
  setExportMenuOpen,
  onExport,
  onOpenVoiceMode,
  pageTargetProps,
  splitViewProps,
  controlProps,
  usage,
}: Props) {
  const { t } = useI18n();
  const isSettings = mode === 'settings';
  const displayTitle = isSettings
    ? (settingsTitle ?? t('settings.title'))
    : isHome
      ? t('app.title')
      : (activeTitle ?? t('app.title'));

  return (
    <>
      {isEmbedded && (
        <EmbeddedHeader
          title={isSettings ? displayTitle : embeddedTitle}
          hostname={embeddedHostname}
          canExpand={embeddedCanExpand}
          onExpand={onEmbeddedExpand}
          onClose={onEmbeddedClose}
        />
      )}

      <header
        data-testid="chat-header"
        className={cn(
          'h-12 shrink-0 border-b border-hairline bg-canvas flex items-center gap-2 px-2',
          isEmbedded && 'h-9',
        )}
      >
        {navMode === 'drawer' && (
          <button
            type="button"
            data-testid="drawer-toggle"
            onClick={onOpenDrawer}
            className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
            title={t('conversationNav.open')}
            aria-label={t('conversationNav.open')}
          >
            <svg
              className="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
        )}

        {isEmbedded ? (
          <div className="min-w-0 flex-1" />
        ) : (
          <div className="min-w-0 flex-1 flex flex-col justify-center">
            <span
              data-testid="chat-header-title"
              className="truncate text-[13px] font-semibold tracking-wide text-ink"
              title={displayTitle}
            >
              {displayTitle}
            </span>
            <PageTargetSummary
              currentPage={pageTargetProps.currentPage}
              target={pageTargetProps.target}
              verification={pageTargetProps.verification}
              loading={pageTargetProps.loading}
              onLocate={pageTargetProps.onLocate}
            />
          </div>
        )}

        <div className="flex items-center gap-0.5 shrink-0">
          {isSettings ? (
            settingsActions
          ) : (
            <>
              {controlProps?.canTakeControl && (
                <button
                  type="button"
                  data-testid="take-control-button"
                  onClick={controlProps.onTakeControl}
                  disabled={controlProps.pending}
                  aria-label={
                    controlProps.pending ? t('control.takingControl') : t('control.takeControl')
                  }
                  title={
                    controlProps.pending ? t('control.takingControl') : t('control.takeControl')
                  }
                  className="shrink-0 rounded-md border border-hairline px-2 py-1 text-[11px] font-medium text-primary hover:bg-accent-soft transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {controlProps.pending ? t('control.takingControl') : t('control.takeControl')}
                </button>
              )}

              {!isEmbedded && splitViewProps && <SplitViewControl {...splitViewProps} />}

              <ContextUsageRing used={usage.used} limit={usage.limit} />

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
                    onClick={() => setExportMenuOpen((value) => !value)}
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
            </>
          )}
        </div>
      </header>

      {loading && (
        <div className="h-0.5 bg-hairline overflow-hidden shrink-0">
          <div className="h-full bg-primary w-1/3 animate-progress" />
        </div>
      )}
    </>
  );
}

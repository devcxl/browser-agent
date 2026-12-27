import type { Dispatch, SetStateAction, ReactNode } from 'react';
import type { ComponentProps } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useI18n } from '../i18n/useI18n';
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
  /** 当前只读模式状态：仅用于展示，开关位于设置页 */
  readOnlyMode?: boolean;
  /** 当前 YOLO 模式状态：仅用于展示，开关位于设置页 */
  yoloMode?: boolean;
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
  /** 非空闲状态行；侧边栏显示在头部下方，内嵌形态放入 EmbeddedHeader */
  statusLine?: ReactNode;
}

/** 插件当前运行模式状态：只读优先于 YOLO；两者都未开启时展示标准模式。 */
function PluginModeStatus({
  readOnlyMode,
  yoloMode,
}: {
  readOnlyMode?: boolean;
  yoloMode?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      data-testid="plugin-mode-status"
      className="flex shrink-0 items-center gap-1"
      aria-live="polite"
    >
      {readOnlyMode && (
        <span
          data-testid="mode-status-read-only"
          title={t('chat.mode.readOnlyTitle')}
          className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-accent-soft px-2 py-0.5 text-[10.5px] font-medium text-primary"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
          {t('chat.mode.readOnly')}
        </span>
      )}
      {yoloMode && (
        <span
          data-testid="mode-status-yolo"
          title={t('chat.mode.yoloTitle')}
          className="inline-flex items-center gap-1 rounded-full border border-danger-line bg-danger-soft px-2 py-0.5 text-[10.5px] font-medium text-danger-ink"
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3 2.5 20h19L12 3Z" />
            <path d="M12 9v5M12 17h.01" />
          </svg>
          {t('chat.mode.yolo')}
        </span>
      )}
      {!readOnlyMode && !yoloMode && (
        <span
          data-testid="mode-status-standard"
          title={t('chat.mode.standardTitle')}
          className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-soft px-2 py-0.5 text-[10.5px] text-mute"
        >
          <span aria-hidden="true" className="size-1.5 rounded-full bg-mute" />
          {t('chat.mode.standard')}
        </span>
      )}
    </div>
  );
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
  readOnlyMode = false,
  yoloMode = false,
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
  pageTargetProps,
  splitViewProps,
  controlProps,
  usage,
  statusLine,
}: Props) {
  const { t } = useI18n();
  const isSettings = mode === 'settings';
  const displayTitle = isSettings
    ? (settingsTitle ?? t('settings.title'))
    : isHome
      ? t('app.title')
      : (activeTitle ?? t('app.title'));

  if (isEmbedded) {
    return (
      <>
        <EmbeddedHeader
          title={embeddedTitle}
          hostname={embeddedHostname}
          mode={mode}
          settingsTitle={settingsTitle}
          settingsActions={settingsActions}
          readOnlyMode={readOnlyMode}
          yoloMode={yoloMode}
          canExpand={embeddedCanExpand}
          onExpand={onEmbeddedExpand}
          onClose={onEmbeddedClose}
          onOpenDrawer={onOpenDrawer}
          statusLine={statusLine}
        />
        {controlProps?.canTakeControl && (
          <div
            data-testid="embedded-control-banner"
            className="shrink-0 flex items-center justify-between gap-2 border-b border-hairline bg-accent-soft px-2.5 py-1.5 text-[11px] text-ink"
          >
            <span className="min-w-0 truncate">{t('widget.controlLostHint')}</span>
            <button
              type="button"
              data-testid="take-control-button"
              onClick={controlProps.onTakeControl}
              disabled={controlProps.pending}
              aria-label={
                controlProps.pending ? t('control.takingControl') : t('control.takeControl')
              }
              title={controlProps.pending ? t('control.takingControl') : t('control.takeControl')}
              className="shrink-0 rounded-md border border-hairline bg-canvas px-2 py-1 text-[11px] font-medium text-primary hover:bg-surface-card transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {controlProps.pending ? t('control.takingControl') : t('control.takeControl')}
            </button>
          </div>
        )}
        {loading && (
          <div className="h-0.5 bg-hairline overflow-hidden shrink-0">
            <div className="h-full bg-primary w-1/3 animate-progress" />
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <header
        data-testid="chat-header"
        className="shrink-0 border-b border-hairline bg-canvas flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 sm:px-3.5 min-h-[54px] py-2"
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

        <div className="flex min-w-0 items-center gap-1.5 max-[560px]:flex-1">
          <span
            data-testid="chat-header-title"
            className="min-w-0 truncate text-[13.5px] font-semibold tracking-tight text-ink"
            title={displayTitle}
          >
            {displayTitle}
          </span>
          {!isSettings && <PluginModeStatus readOnlyMode={readOnlyMode} yoloMode={yoloMode} />}
        </div>
        <div className="order-last min-w-0 basis-full border-t border-hairline pt-1.5 min-[560px]:order-none min-[560px]:flex-1 min-[560px]:basis-auto min-[560px]:border-l min-[560px]:border-t-0 min-[560px]:pl-2.5 min-[560px]:pt-0">
          <PageTargetSummary
            currentPage={pageTargetProps.currentPage}
            target={pageTargetProps.target}
            verification={pageTargetProps.verification}
            loading={pageTargetProps.loading}
            onLocate={pageTargetProps.onLocate}
          />
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5 max-[560px]:ml-auto">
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

              {splitViewProps && <SplitViewControl {...splitViewProps} />}

              <ContextUsageRing used={usage.used} limit={usage.limit} />

              {hasActiveConversation && !isHome && (
                <div className="relative max-[365px]:hidden">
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

      {statusLine}
    </>
  );
}

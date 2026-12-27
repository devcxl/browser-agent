import type { ReactNode } from 'react';
import { useI18n } from '../i18n/useI18n';

interface EmbeddedHeaderProps {
  /** 会话标题；无活动会话时回退到应用名 */
  title?: string | null;
  /** 宿主页面主机名；未知时不显示「当前网页」 */
  hostname?: string | null;
  /** chat：会话单行头部；settings：设置分类头部 */
  mode?: 'chat' | 'settings';
  /** 设置模式下的分类标题；缺省回退到「设置」 */
  settingsTitle?: string | null;
  /** 设置模式的保存状态/放弃/保存操作 */
  settingsActions?: ReactNode;
  /** 当前只读模式状态（只读优先于 YOLO，标准模式不展示徽标） */
  readOnlyMode?: boolean;
  /** 当前 YOLO 模式状态 */
  yoloMode?: boolean;
  /** 主界面展开能力；不可用时入口禁用并解释原因 */
  canExpand?: boolean;
  /** 用户触发收起聊天 */
  onClose?: () => void;
  /** 用户触发展开到主界面（能力可用时） */
  onExpand?: () => void;
  /** 打开历史/设置抽屉 */
  onOpenDrawer?: () => void;
  /** 非空闲状态行；存在时占用第二行替代当前网页，保持 42px 头部高度 */
  statusLine?: ReactNode;
}

/**
 * 内嵌模式单行 42px 头部：
 * - 常规模式：[抽屉] 会话标题/当前网页 [模式徽标] [展开] [收起]；
 * - 设置模式：[抽屉] 分类标题 [保存状态/放弃/保存] [收起]；
 * - 标题栏不承担独立拖动（位置由悬浮球联动）；当前网页由外层 host-info 同步。
 */
export function EmbeddedHeader({
  title,
  hostname,
  mode = 'chat',
  settingsTitle,
  settingsActions,
  readOnlyMode = false,
  yoloMode = false,
  canExpand = false,
  onClose,
  onExpand,
  onOpenDrawer,
  statusLine,
}: EmbeddedHeaderProps) {
  const { t } = useI18n();
  const isSettings = mode === 'settings';
  const displayTitle = isSettings
    ? settingsTitle?.trim() || t('settings.title')
    : title?.trim() || t('app.title');
  const canUseExpand = canExpand && typeof onExpand === 'function';

  return (
    <header
      data-testid="embedded-header"
      className="sticky top-0 z-50 h-[42px] shrink-0 border-b border-hairline bg-canvas flex items-center gap-1 px-1.5"
    >
      {onOpenDrawer && (
        <button
          type="button"
          data-testid="drawer-toggle"
          onClick={onOpenDrawer}
          aria-label={t('conversationNav.open')}
          title={t('conversationNav.open')}
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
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

      <div className="flex-1 min-w-0 flex flex-col justify-center leading-tight">
        <span
          data-testid="embedded-title"
          className="truncate text-[12.5px] font-semibold text-ink"
          title={displayTitle}
        >
          {displayTitle}
        </span>
        {!isSettings && statusLine
          ? statusLine
          : !isSettings &&
            hostname && (
              <span data-testid="embedded-page" className="truncate text-[10.5px] text-mute">
                {t('widget.currentPage', { host: hostname })}
              </span>
            )}
      </div>

      {!isSettings && readOnlyMode && (
        <span
          data-testid="mode-status-read-only"
          title={t('chat.mode.readOnlyTitle')}
          className="shrink-0 rounded-full border border-primary/25 bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary"
        >
          {t('widget.modeReadOnly')}
        </span>
      )}
      {!isSettings && !readOnlyMode && yoloMode && (
        <span
          data-testid="mode-status-yolo"
          title={t('chat.mode.yoloTitle')}
          className="shrink-0 rounded-full border border-danger-line bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-danger-ink"
        >
          {t('widget.modeYolo')}
        </span>
      )}

      {isSettings && settingsActions}

      {!isSettings && (
        <>
          <button
            type="button"
            data-testid="embedded-expand-button"
            onClick={onExpand}
            disabled={!canUseExpand}
            aria-label={canUseExpand ? t('widget.expand') : t('widget.expandUnavailable')}
            aria-describedby={canUseExpand ? undefined : 'embedded-expand-reason'}
            title={canUseExpand ? t('widget.expand') : t('widget.expandUnavailable')}
            className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
          >
            <svg
              className="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 9V5a1 1 0 011-1h4M20 9V5a1 1 0 00-1-1h-4M4 15v4a1 1 0 001 1h4M20 15v4a1 1 0 01-1 1h-4"
              />
            </svg>
          </button>
          {!canUseExpand && (
            <span id="embedded-expand-reason" className="sr-only">
              {t('widget.expandUnavailableDetail')}
            </span>
          )}
        </>
      )}

      <button
        type="button"
        data-testid="embedded-collapse-button"
        aria-label={t('widget.collapseAriaLabel')}
        title={t('widget.collapseAriaLabel')}
        onClick={onClose}
        className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
      >
        <svg
          className="w-4 h-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </header>
  );
}

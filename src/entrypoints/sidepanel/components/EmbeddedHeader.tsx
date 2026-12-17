import React from 'react';
import { useI18n } from '../i18n/useI18n';

interface EmbeddedHeaderProps {
  /** 会话标题；无活动会话时回退到应用名 */
  title?: string | null;
  /** 宿主页面主机名；未知时不显示「当前网页」 */
  hostname?: string | null;
  /** 主界面展开能力；不可用时入口禁用并解释原因 */
  canExpand?: boolean;
  /** 用户触发收起聊天 */
  onClose?: () => void;
  /** 用户触发展开到主界面（能力可用时） */
  onExpand?: () => void;
}

/**
 * 内嵌模式标题栏：会话标题、当前网页、展开入口与收起。
 *
 * 标题栏不再承担独立拖动（位置由悬浮球联动）；宿主页面与主界面能力由外层
 * 通过 host-info 消息同步，iframe 不读取宿主 DOM。
 */
export function EmbeddedHeader({
  title,
  hostname,
  canExpand = false,
  onClose,
  onExpand,
}: EmbeddedHeaderProps) {
  const { t } = useI18n();
  const displayTitle = title?.trim() || t('app.title');
  const canUseExpand = canExpand && typeof onExpand === 'function';

  return (
    <header
      data-testid="embedded-header"
      className="sticky top-0 z-50 h-11 shrink-0 border-b border-hairline bg-canvas flex items-center gap-1 px-2"
    >
      <div className="flex-1 min-w-0 flex flex-col justify-center leading-tight">
        <span
          data-testid="embedded-title"
          className="truncate text-[13px] font-semibold text-ink"
          title={displayTitle}
        >
          {displayTitle}
        </span>
        {hostname && (
          <span data-testid="embedded-page" className="truncate text-[11px] text-mute">
            {t('widget.currentPage', { host: hostname })}
          </span>
        )}
      </div>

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

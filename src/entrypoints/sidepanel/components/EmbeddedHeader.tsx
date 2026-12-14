import React, { useRef } from 'react';
import { useI18n } from '../i18n/useI18n';
import {
  WIDGET_MESSAGE_SOURCE,
  type PanelDragMessage,
  type PanelDragPhase,
} from '@/shared/widget-protocol';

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

/** 标题栏拖拽阶段 → 协议消息（screen 坐标在 iframe 移动后仍稳定） */
function postDrag(phase: PanelDragPhase, screenX: number, screenY: number): void {
  const message: PanelDragMessage = {
    source: WIDGET_MESSAGE_SOURCE,
    type: 'panel-drag',
    phase,
    screenX,
    screenY,
  };
  window.parent.postMessage(message, '*');
}

/**
 * 内嵌模式标题栏：会话标题、当前网页、拖动、展开入口与收起。
 *
 * 拖动只发送面板位移消息，不触发展开；展开是独立的按钮。宿主页面与主界面
 * 能力由外层通过 host-info 消息同步，iframe 不读取宿主 DOM。
 */
export function EmbeddedHeader({
  title,
  hostname,
  canExpand = false,
  onClose,
  onExpand,
}: EmbeddedHeaderProps) {
  const { t } = useI18n();
  const draggingRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const displayTitle = title?.trim() || t('app.title');
  const canUseExpand = canExpand && typeof onExpand === 'function';

  const endDrag = (event: React.PointerEvent<HTMLElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    postDrag('end', event.screenX, event.screenY);
    const pointerId = pointerIdRef.current;
    pointerIdRef.current = null;
    if (pointerId !== null) {
      try {
        event.currentTarget.releasePointerCapture(pointerId);
      } catch {
        /* noop */
      }
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if ((event.target as Element).closest('button')) return;
    event.preventDefault();
    draggingRef.current = true;
    pointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* jsdom / 受限环境没有 Pointer Capture */
    }
    postDrag('start', event.screenX, event.screenY);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (!draggingRef.current) return;
    postDrag('move', event.screenX, event.screenY);
  };

  return (
    <header
      data-testid="embedded-header"
      className="sticky top-0 z-50 h-11 shrink-0 border-b border-hairline bg-canvas flex items-center gap-1 px-2 cursor-move touch-none select-none"
      title={t('widget.dragHandle')}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={() => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        pointerIdRef.current = null;
        postDrag('end', 0, 0);
      }}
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
        onPointerDown={(event) => event.stopPropagation()}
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
        onPointerDown={(event) => event.stopPropagation()}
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

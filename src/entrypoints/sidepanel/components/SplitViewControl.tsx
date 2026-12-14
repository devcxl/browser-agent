import type { SplitViewCapability } from '@/shared/types/split-view';
import { useI18n } from '../i18n/useI18n';

export interface SplitViewControlProps {
  capability: SplitViewCapability | null;
  canOpen: boolean;
  canExit: boolean;
  busy: boolean;
  onOpen: () => void;
  onExit: () => void;
}

/**
 * 主界面头部的原生分屏入口。
 *
 * 能力探测为不支持时仍保留可点击按钮，点击后在提示条说明原因，
 * 不自动开独立窗口或伪造网页；只有后台确认本次创建的配对才出现退出按钮。
 */
export function SplitViewControl({
  capability,
  canOpen,
  canExit,
  busy,
  onOpen,
  onExit,
}: SplitViewControlProps) {
  const { t } = useI18n();
  const unsupported = capability?.supported === false;

  const openTitle = unsupported
    ? t('splitView.unsupportedHint')
    : canOpen
      ? t('splitView.openHint')
      : t('splitView.needTarget');

  return (
    <>
      <button
        type="button"
        data-testid="split-view-open"
        onClick={onOpen}
        // 不支持时保持可点击，让用户看到不可用原因，而不是一个无解释的灰按钮。
        disabled={busy || (!canOpen && !unsupported)}
        title={openTitle}
        aria-label={t('splitView.open')}
        className="w-7 h-7 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors disabled:cursor-not-allowed disabled:opacity-50"
      >
        <svg
          className="w-4 h-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.7}
          aria-hidden="true"
        >
          <rect x="3" y="4" width="7" height="16" rx="1.5" />
          <rect x="14" y="4" width="7" height="16" rx="1.5" />
        </svg>
      </button>

      {canExit && (
        <button
          type="button"
          data-testid="split-view-exit"
          onClick={onExit}
          disabled={busy}
          title={t('splitView.exitHint')}
          aria-label={t('splitView.exit')}
          className="w-7 h-7 flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors disabled:cursor-not-allowed disabled:opacity-50"
        >
          <svg
            className="w-4 h-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.7}
            aria-hidden="true"
          >
            <rect x="3" y="4" width="7" height="16" rx="1.5" />
            <rect x="14" y="4" width="7" height="16" rx="1.5" />
            <path d="M4 20L20 4" />
          </svg>
        </button>
      )}
    </>
  );
}

import type {
  PageTargetBinding,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';
import { siteHintBadgeText, siteHintFromUrl } from '@/shared/conversation-site-hints';
import { useI18n } from '../i18n/useI18n';

export interface PageTargetSummaryProps {
  currentPage: PageTargetPageInfo | null;
  target: PageTargetBinding | null;
  verification: PageTargetVerification | null;
  loading?: boolean;
  onLocate: () => void;
}

/**
 * 头部当前网页摘要与定位入口。
 *
 * 只读 `PageTargetBar` 已有状态，不持有独立目标：不重复展示操作目标选择，
 * 也不把“当前展示页”当作操作目标。
 */
export function PageTargetSummary({
  currentPage,
  target,
  verification,
  loading = false,
  onLocate,
}: PageTargetSummaryProps) {
  const { t } = useI18n();
  const currentLabel = currentPage?.title || currentPage?.url || '';
  const hint = currentPage ? siteHintFromUrl(currentPage.url, currentPage.title) : null;
  const invalid = verification !== null && verification.status !== 'valid';

  return (
    <div
      data-testid="chat-header-page"
      className="flex min-w-0 items-center gap-1.5 text-[11px] text-mute"
    >
      {hint && (
        <span
          aria-hidden="true"
          className="inline-grid h-4 w-4 shrink-0 place-items-center rounded-[4px] border border-hairline bg-surface-soft text-[9px] font-semibold text-body"
        >
          {siteHintBadgeText(hint)}
        </span>
      )}
      <span className="min-w-0 truncate">
        {loading && !currentPage
          ? t('pageTarget.loading')
          : currentLabel
            ? t('pageTarget.currentPage', { title: currentLabel })
            : t('pageTarget.noCurrentPage')}
      </span>
      {currentPage !== null && !currentPage.operable && (
        <span className="shrink-0 text-danger-ink">{t('pageTarget.activeUnavailable')}</span>
      )}
      {target && (
        <button
          type="button"
          data-testid="chat-header-locate"
          onClick={onLocate}
          disabled={invalid}
          className="shrink-0 rounded px-1 font-medium text-primary hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
          title={t('pageTarget.locate')}
        >
          {t('pageTarget.locate')}
        </button>
      )}
    </div>
  );
}

import { useCallback, useState } from 'react';
import type {
  PageTargetBinding,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';
import { useI18n } from '../i18n/useI18n';

interface Props {
  currentPage: PageTargetPageInfo | null;
  target: PageTargetBinding | null;
  verification: PageTargetVerification | null;
  /** 当前运行启动时核验并绑定的目标；null 表示本轮未绑定网页。 */
  runTarget: PageTargetBinding | null;
  isRunning: boolean;
  candidates: PageTargetPageInfo[];
  loading?: boolean;
  errorKey?: string | null;
  onRefresh?: () => void;
  onSelectTab: (tabId: number) => void;
  onUseCurrentPage: () => void;
  onLocate: () => void;
  onClear: () => void;
  /** 是否展示当前展示页行（默认展示；主界面由聊天头部统一展示） */
  showCurrentPage?: boolean;
  /** 是否展示定位按钮（默认展示；主界面由聊天头部统一展示） */
  showLocate?: boolean;
}

/**
 * 网页操作目标条：明确区分「当前展示页」「显式选定的操作目标」与「本次运行绑定」。
 * 选页/定位本身不是审批，也不改变站点策略、只读模式或数据外发授权。
 */
export function PageTargetBar({
  currentPage,
  target,
  verification,
  runTarget,
  isRunning,
  candidates,
  loading = false,
  errorKey = null,
  onRefresh = () => {},
  onSelectTab,
  onUseCurrentPage,
  onLocate,
  onClear,
  showCurrentPage = true,
  showLocate = true,
}: Props) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);

  const status = verification?.status ?? null;
  const invalid = status !== null && status !== 'valid';
  const canUseCurrent = currentPage?.operable === true;
  const hasTarget = target !== null;

  const togglePicker = useCallback(() => {
    const next = !pickerOpen;
    setPickerOpen(next);
    if (next) onRefresh();
  }, [onRefresh, pickerOpen]);

  const selectTab = useCallback(
    (tabId: number) => {
      setPickerOpen(false);
      onSelectTab(tabId);
    },
    [onSelectTab],
  );

  const targetLabel = target?.title || target?.url || '';
  const currentLabel = currentPage?.title || currentPage?.url || '';

  return (
    <div
      data-testid="page-target-bar"
      className="mx-4 mt-2 rounded-lg border border-hairline bg-surface-card px-3 py-2 text-xs shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-[11px] font-medium text-mute">{t('pageTarget.title')}</span>
        <span data-testid="page-target-label" className="min-w-0 truncate font-medium text-ink">
          {hasTarget ? targetLabel : t('pageTarget.none')}
        </span>

        {status && (
          <span data-testid="page-target-status" className={invalid ? 'text-danger' : 'text-mute'}>
            {t(`pageTarget.status.${status}`)}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {!hasTarget && (
            <button
              type="button"
              data-testid="page-target-use-current"
              onClick={onUseCurrentPage}
              disabled={!canUseCurrent}
              className="rounded-md border border-hairline px-2 py-0.5 text-[11px] text-ink hover:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('pageTarget.useCurrent')}
            </button>
          )}
          <button
            type="button"
            data-testid="page-target-choose"
            onClick={togglePicker}
            aria-expanded={pickerOpen}
            className="rounded-md border border-hairline px-2 py-0.5 text-[11px] text-ink hover:bg-surface-soft"
          >
            {hasTarget ? t('pageTarget.change') : t('pageTarget.choose')}
          </button>
          {hasTarget && (
            <>
              {showLocate && (
                <button
                  type="button"
                  data-testid="page-target-locate"
                  onClick={onLocate}
                  disabled={invalid}
                  className="rounded-md border border-hairline px-2 py-0.5 text-[11px] text-ink hover:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('pageTarget.locate')}
                </button>
              )}
              <button
                type="button"
                data-testid="page-target-clear"
                onClick={onClear}
                className="rounded-md px-2 py-0.5 text-[11px] text-mute hover:bg-surface-soft hover:text-ink"
              >
                {t('pageTarget.clear')}
              </button>
            </>
          )}
        </div>
      </div>

      {showCurrentPage && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-mute">
          <span data-testid="page-target-current">
            {loading && !currentPage
              ? t('pageTarget.loading')
              : currentLabel
                ? t('pageTarget.currentPage', { title: currentLabel })
                : t('pageTarget.noCurrentPage')}
          </span>
          {currentPage !== null && !currentPage.operable && (
            <span className="text-danger">{t('pageTarget.activeUnavailable')}</span>
          )}
          {!hasTarget && <span>{t('pageTarget.currentPageHint')}</span>}
          {isRunning && (
            <span data-testid="page-target-run-binding" className="text-ink">
              {runTarget
                ? t('pageTarget.runBound', { title: runTarget.title || runTarget.url })
                : t('pageTarget.runNone')}
            </span>
          )}
        </div>
      )}
      {!showCurrentPage && isRunning && (
        <div className="mt-1 text-[11px] text-ink">
          <span data-testid="page-target-run-binding">
            {runTarget
              ? t('pageTarget.runBound', { title: runTarget.title || runTarget.url })
              : t('pageTarget.runNone')}
          </span>
        </div>
      )}

      {invalid && <p className="mt-1 text-[11px] text-danger">{t('pageTarget.issueHint')}</p>}
      {errorKey && (
        <p data-testid="page-target-error" className="mt-1 text-[11px] text-danger">
          {t(errorKey)}
        </p>
      )}

      {pickerOpen && (
        <div className="mt-2 border-t border-hairline pt-2">
          <p className="mb-1 text-[11px] font-medium text-mute">{t('pageTarget.pickerTitle')}</p>
          {candidates.length === 0 ? (
            <p className="text-[11px] text-mute">{t('pageTarget.noCandidates')}</p>
          ) : (
            <ul
              data-testid="page-target-picker"
              className="flex max-h-40 flex-col gap-1 overflow-y-auto"
            >
              {candidates.map((candidate) => (
                <li key={candidate.tabId}>
                  <button
                    type="button"
                    data-testid={`page-target-option-${candidate.tabId}`}
                    onClick={() => selectTab(candidate.tabId)}
                    className="w-full rounded-md px-2 py-1 text-left hover:bg-surface-soft"
                  >
                    <span className="block truncate text-[11px] text-ink">
                      {candidate.title || candidate.url}
                    </span>
                    <span className="block truncate text-[10px] text-mute">{candidate.url}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[10px] text-mute">{t('pageTarget.selectionHint')}</p>
        </div>
      )}
    </div>
  );
}

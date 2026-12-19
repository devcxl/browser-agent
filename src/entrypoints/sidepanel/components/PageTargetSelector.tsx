import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  PageTargetBinding,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';

export interface PageTargetSelectorProps {
  currentPage: PageTargetPageInfo | null;
  target: PageTargetBinding | null;
  verification: PageTargetVerification | null;
  /** 用户刚选定网页后的核验中状态（独立于列表 loading） */
  verifying?: boolean;
  runTarget: PageTargetBinding | null;
  isRunning: boolean;
  candidates: PageTargetPageInfo[];
  loading?: boolean;
  errorKey?: string | null;
  onRefresh?: () => void;
  onSelectTab: (tabId: number) => boolean | void | Promise<boolean | void>;
  onUseCurrentPage: () => boolean | void | Promise<boolean | void>;
  onLocate: () => boolean | void | Promise<boolean | void>;
  onClear: () => void;
  /** 弹层打开/关闭时通知外层（用于与 @/模型/语音菜单互斥） */
  onOpenChange?: (open: boolean) => void;
  /** 外层其他菜单打开时递增，通知本选择器关闭弹层 */
  closeSignal?: number;
}

function bindingLabel(target: PageTargetBinding): string {
  const title = target.title?.trim();
  if (title) return title;
  try {
    const hostname = new URL(target.url).hostname;
    if (hostname) return hostname;
  } catch {
    /* 非法 URL 时回退原始值 */
  }
  return target.url;
}

function pageTitle(page: PageTargetPageInfo | null): string {
  if (!page) return '';
  return page.title?.trim() || page.url?.trim() || '';
}

function isHttpUrl(url: string | undefined): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

/** 当前页不可操作时的前端通用文案推导（不扩展后台 RPC 原因码） */
export function currentPageUnavailableKey(
  page: PageTargetPageInfo | null,
): 'pageTarget.noCurrentPage' | 'pageTarget.selector.currentUnsupported' | null {
  if (!page || !page.url?.trim()) return 'pageTarget.noCurrentPage';
  if (!page.operable || !isHttpUrl(page.url)) return 'pageTarget.selector.currentUnsupported';
  return null;
}

/** 候选列表：仅当前窗口可操作 http(s) 网页，排除当前页并按 tabId 去重 */
export function selectableCandidatePages(
  candidates: PageTargetPageInfo[],
  currentPage: PageTargetPageInfo | null,
): PageTargetPageInfo[] {
  const seen = new Set<number>();
  const result: PageTargetPageInfo[] = [];
  for (const candidate of candidates) {
    if (!candidate || !candidate.operable || !isHttpUrl(candidate.url)) continue;
    if (currentPage && candidate.tabId === currentPage.tabId) continue;
    if (seen.has(candidate.tabId)) continue;
    seen.add(candidate.tabId);
    result.push(candidate);
  }
  return result;
}

/**
 * 嵌入浮窗单页选择器：位于输入框顶部独立一行，管理会话级操作目标。
 *
 * 折叠态四态：未选择 / 有效目标 / 核验中 / 目标失效；弹层为面板内底部弹层，
 * 包含当前页卡片、当前窗口候选列表、运行绑定说明与定位/清除动作。
 * 显式选页语义不变：不默认把当前页当目标，选择/清除不是操作审批。
 */
export function PageTargetSelector({
  currentPage,
  target,
  verification,
  verifying = false,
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
  onOpenChange,
  closeSignal,
}: PageTargetSelectorProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const shouldRestoreFocusRef = useRef(true);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const closeSignalRef = useRef(closeSignal);
  const titleId = useId();

  const status = verification?.status ?? null;
  const invalidTarget = target !== null && status !== null && status !== 'valid';
  const state: 'none' | 'valid' | 'verifying' | 'invalid' = verifying
    ? 'verifying'
    : invalidTarget
      ? 'invalid'
      : target
        ? 'valid'
        : 'none';
  const targetName = target ? bindingLabel(target) : '';
  const triggerLabel =
    state === 'verifying'
      ? t('pageTarget.selector.verifying')
      : state === 'invalid'
        ? t('pageTarget.selector.invalid')
        : state === 'valid'
          ? t('pageTarget.selector.selected', { name: targetName })
          : t('pageTarget.selector.none');

  const requestClose = useCallback((restoreFocus = true) => {
    shouldRestoreFocusRef.current = restoreFocus;
    setOpen(false);
  }, []);

  // 打开时焦点进入弹层，关闭后（用户主动关闭/成功动作）焦点回到触发器
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      onOpenChangeRef.current?.(true);
      const sheet = sheetRef.current;
      if (sheet) {
        const first = sheet.querySelector<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        (first ?? sheet).focus();
      }
      return;
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      onOpenChangeRef.current?.(false);
      if (shouldRestoreFocusRef.current) triggerRef.current?.focus();
      shouldRestoreFocusRef.current = true;
    }
  }, [open]);

  // 外层其他菜单打开：仅收起弹层，不抢走新弹层的焦点
  useEffect(() => {
    if (closeSignal === undefined || closeSignal === closeSignalRef.current) return;
    closeSignalRef.current = closeSignal;
    if (open) requestClose(false);
  }, [closeSignal, open, requestClose]);

  // Esc 关闭 + Tab 在弹层内循环（捕获阶段阻断下层抽屉 Esc 行为，只关最上层）
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        requestClose(true);
        return;
      }
      if (event.key !== 'Tab') return;
      const sheet = sheetRef.current;
      if (!sheet) return;
      const focusables = Array.from(
        sheet.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        sheet.focus();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !sheet.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !sheet.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [open, requestClose]);

  const handleToggle = () => {
    if (verifying) return;
    if (open) {
      requestClose(true);
      return;
    }
    onRefresh();
    setOpen(true);
  };

  const runAction = async (action: () => boolean | void | Promise<boolean | void>) => {
    try {
      const result = await action();
      if (result !== false) requestClose(true);
    } catch {
      /* 失败原因由 hook 的 errorKey/verification 展示，保留弹层 */
    }
  };

  const displayCandidates = useMemo(
    () => selectableCandidatePages(candidates, currentPage),
    [candidates, currentPage],
  );
  const currentUnavailable = currentPageUnavailableKey(currentPage);
  const currentIsTarget = !!(
    target &&
    currentPage &&
    target.windowId === currentPage.windowId &&
    target.tabId === currentPage.tabId
  );
  const currentTitle = pageTitle(currentPage);
  const canUseCurrent = currentUnavailable === null && !currentIsTarget && !verifying;
  const hasTarget = target !== null;
  const canLocate = hasTarget && status === 'valid' && !verifying;
  const listError = errorKey === 'pageTarget.error.loadFailed';

  return (
    <div data-testid="page-target-selector" className="mb-1.5">
      <button
        ref={triggerRef}
        type="button"
        data-testid="page-target-trigger"
        data-state={state}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-busy={verifying}
        disabled={verifying}
        onClick={handleToggle}
        className={cn(
          'flex min-h-[32px] w-full items-center gap-2 rounded-lg border border-hairline bg-surface-card px-2 py-1 text-left text-[11.5px] transition-colors',
          'hover:border-hairline-strong hover:bg-surface-soft',
          'disabled:cursor-wait disabled:opacity-70',
        )}
      >
        {verifying ? (
          <span
            aria-hidden="true"
            className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-primary/25 border-t-primary"
          />
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              state === 'valid' && 'bg-success',
              state === 'invalid' && 'bg-danger',
              state === 'none' && 'bg-mute',
            )}
          />
        )}
        <span
          data-testid="page-target-trigger-label"
          className={cn(
            'min-w-0 flex-1 truncate font-medium',
            state === 'invalid'
              ? 'text-danger-ink'
              : state === 'none'
                ? 'text-mute'
                : 'text-ink',
          )}
        >
          {triggerLabel}
        </span>
        <svg
          aria-hidden="true"
          className={cn('h-3 w-3 shrink-0 text-mute transition-transform', open && 'rotate-180')}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className="fixed inset-0 z-[70] flex flex-col justify-end">
          <div
            data-testid="page-target-sheet-mask"
            className="absolute inset-0 bg-black/25"
            onClick={() => requestClose(true)}
          />
          <div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            data-testid="page-target-sheet"
            tabIndex={-1}
            className="relative z-10 max-h-[84%] overflow-y-auto rounded-t-2xl border-t border-hairline bg-canvas px-3 pb-4 pt-2 shadow-xl focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id={titleId} className="text-[13px] font-semibold text-ink">
                {t('pageTarget.selector.title')}
              </h2>
              <button
                type="button"
                data-testid="page-target-sheet-close"
                onClick={() => requestClose(true)}
                aria-label={t('common.close')}
                title={t('common.close')}
                className="h-10 w-10 shrink-0 flex items-center justify-center rounded-lg text-mute hover:bg-surface-soft hover:text-ink"
              >
                <svg
                  aria-hidden="true"
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <section
              data-testid="page-target-current-card"
              className="mt-2 rounded-xl border border-hairline bg-surface-card p-3"
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px] font-medium text-mute">
                    {t('pageTarget.selector.currentPageTitle')}
                  </div>
                  <div
                    data-testid="page-target-current"
                    className="mt-0.5 truncate text-[12.5px] font-medium text-ink"
                  >
                    {currentTitle || t('pageTarget.noCurrentPage')}
                  </div>
                  {currentPage?.url && (
                    <div className="truncate text-[10.5px] text-mute">{currentPage.url}</div>
                  )}
                  {currentUnavailable && (
                    <p
                      data-testid="page-target-current-reason"
                      className="mt-1 text-[11px] text-danger-ink"
                    >
                      {t(currentUnavailable)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="page-target-use-current"
                  onClick={() => void runAction(onUseCurrentPage)}
                  disabled={!canUseCurrent}
                  className={cn(
                    'min-h-[40px] shrink-0 rounded-lg px-3 text-[11.5px] font-medium transition-colors',
                    canUseCurrent
                      ? 'bg-primary text-on-primary hover:bg-primary-active'
                      : 'bg-surface-soft text-mute',
                    !canUseCurrent && 'cursor-not-allowed opacity-70',
                  )}
                >
                  {currentIsTarget
                    ? t('pageTarget.selector.currentSelected')
                    : t('pageTarget.useCurrent')}
                </button>
              </div>
            </section>

            {invalidTarget && (
              <div
                data-testid="page-target-invalid-info"
                className="mt-2 rounded-xl border border-danger-line bg-danger-soft px-3 py-2 text-[11px]"
              >
                <p data-testid="page-target-status" className="font-medium text-danger-ink">
                  {t(`pageTarget.status.${status}`)}
                </p>
                <p className="mt-0.5 text-body">{t('pageTarget.issueHint')}</p>
              </div>
            )}

            {errorKey && (
              <p
                data-testid="page-target-error"
                role="alert"
                className="mt-2 rounded-lg border-l-2 border-danger bg-danger-soft px-2 py-1.5 text-[11px] text-body"
              >
                {t(errorKey)}
              </p>
            )}

            <section className="mt-3">
              <h3 className="px-0.5 text-[11px] font-semibold text-mute">
                {t('pageTarget.selector.candidatesTitle')}
              </h3>

              {loading ? (
                <div
                  data-testid="page-target-loading"
                  className="mt-1 flex min-h-[40px] items-center gap-2 rounded-lg px-1 text-[11.5px] text-mute"
                >
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 animate-spin rounded-full border-2 border-primary/25 border-t-primary"
                  />
                  {t('pageTarget.loading')}
                </div>
              ) : listError ? (
                <div className="mt-1 rounded-lg border border-danger-line bg-danger-soft px-2.5 py-2 text-[11.5px]">
                  <button
                    type="button"
                    data-testid="page-target-retry"
                    onClick={() => onRefresh()}
                    className="min-h-[40px] rounded-lg border border-hairline bg-canvas px-3 text-[11.5px] font-medium text-primary hover:bg-surface-soft"
                  >
                    {t('pageTarget.selector.retry')}
                  </button>
                </div>
              ) : displayCandidates.length === 0 ? (
                <div
                  data-testid="page-target-empty"
                  className="mt-1 rounded-lg border border-hairline bg-surface-card px-2.5 py-3 text-[11.5px] text-mute"
                >
                  <p>{t('pageTarget.noCandidates')}</p>
                  <p className="mt-0.5 text-[10.5px]">{t('pageTarget.selector.emptyHint')}</p>
                </div>
              ) : (
                <ul data-testid="page-target-picker" className="mt-1 flex flex-col gap-1">
                  {displayCandidates.map((candidate) => {
                    const selected = !!(
                      target &&
                      target.windowId === candidate.windowId &&
                      target.tabId === candidate.tabId
                    );
                    return (
                      <li key={candidate.tabId}>
                        <button
                          type="button"
                          data-testid={`page-target-option-${candidate.tabId}`}
                          aria-pressed={selected}
                          disabled={verifying}
                          onClick={() => void runAction(() => onSelectTab(candidate.tabId))}
                          className={cn(
                            'flex min-h-[48px] w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                            selected
                              ? 'border-primary/30 bg-accent-soft'
                              : 'border-hairline bg-surface-card hover:bg-surface-soft',
                            verifying && 'cursor-wait opacity-70',
                          )}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12px] font-medium text-ink">
                              {candidate.title || candidate.url}
                            </span>
                            <span className="block truncate text-[10.5px] text-mute">
                              {candidate.url}
                            </span>
                          </span>
                          {selected && (
                            <span
                              data-testid="page-target-option-selected"
                              className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-primary"
                            >
                              {t('pageTarget.selector.selectedBadge')}
                              <svg
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path d="m5 12 4.5 4.5L19 7" />
                              </svg>
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {isRunning && (
              <section
                data-testid="page-target-run-binding"
                className="mt-3 rounded-xl border border-hairline bg-surface-card px-3 py-2 text-[11px] text-body"
              >
                <p className="font-medium text-ink">
                  {runTarget
                    ? t('pageTarget.runBound', { title: bindingLabel(runTarget) })
                    : t('pageTarget.runNone')}
                </p>
                <p className="mt-0.5 text-[10.5px] text-mute">
                  {t('pageTarget.selector.runBindingHint')}
                </p>
              </section>
            )}

            <div className="mt-3 flex items-center gap-2 border-t border-hairline pt-2">
              <button
                type="button"
                data-testid="page-target-locate"
                onClick={() => void runAction(onLocate)}
                disabled={!canLocate}
                className={cn(
                  'min-h-[40px] flex-1 rounded-lg border border-hairline px-3 text-[12px] font-medium transition-colors',
                  canLocate
                    ? 'bg-surface-card text-ink hover:bg-surface-soft'
                    : 'bg-surface-soft text-mute',
                  !canLocate && 'cursor-not-allowed opacity-60',
                )}
              >
                {t('pageTarget.selector.locate')}
              </button>
              <button
                type="button"
                data-testid="page-target-clear"
                onClick={() => {
                  onClear();
                  requestClose(true);
                }}
                disabled={!hasTarget}
                className={cn(
                  'min-h-[40px] flex-1 rounded-lg border border-hairline px-3 text-[12px] font-medium transition-colors',
                  hasTarget
                    ? 'bg-surface-card text-danger-ink hover:bg-danger-soft'
                    : 'bg-surface-soft text-mute',
                  !hasTarget && 'cursor-not-allowed opacity-60',
                )}
              >
                {t('pageTarget.selector.clear')}
              </button>
            </div>
            <p className="mt-2 px-0.5 text-[10px] leading-relaxed text-mute">
              {t('pageTarget.selectionHint')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

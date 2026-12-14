import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { DataGrantRequest } from '@/shared/types/agent';
import type { EgressCategory } from '@/shared/types/egress';
import { useI18n } from '../i18n/useI18n';
import { overlayBackdrop, overlayCard } from '../motion';
import { cn } from '../utils';
import type { DialogHandoffAction } from './ConfirmDialog';

interface Props {
  request: DataGrantRequest | null;
  onConfirm: (scope: 'once' | 'session') => void;
  onCancel: () => void;
  /** 独立的显式视图交接入口：只触发交接，不结算/关闭当前请求 */
  handoffAction?: DialogHandoffAction;
}

const CATEGORY_LABEL_KEYS: Record<EgressCategory, string> = {
  'page-content': 'dialog.dataGrantCategoryPageContent',
  'page-selection': 'dialog.dataGrantCategoryPageSelection',
  'page-metadata': 'dialog.dataGrantCategoryPageMetadata',
  tabs: 'dialog.dataGrantCategoryTabs',
  history: 'dialog.dataGrantCategoryHistory',
  bookmarks: 'dialog.dataGrantCategoryBookmarks',
  cookies: 'dialog.dataGrantCategoryCookies',
  downloads: 'dialog.dataGrantCategoryDownloads',
  clipboard: 'dialog.dataGrantCategoryClipboard',
  storage: 'dialog.dataGrantCategoryStorage',
  webmcp: 'dialog.dataGrantCategoryWebmcp',
  other: 'dialog.dataGrantCategoryOther',
};

/** 敏感数据外发授权弹窗：展示类别级预览，用户选择仅本次 / 本会话 / 拒绝。 */
export function DataGrantDialog({ request, onConfirm, onCancel, handoffAction }: Props) {
  const { t } = useI18n();
  const preview = request?.preview;

  return (
    <AnimatePresence>
      {request && (
        <motion.div
          key="data-grant-backdrop"
          data-testid="data-grant-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
          variants={overlayBackdrop}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <motion.div
            key="data-grant-card"
            className="bg-surface-card rounded-2xl shadow-2xl max-w-lg w-full mx-4 max-h-[80vh] flex flex-col overflow-hidden"
            variants={overlayCard}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="h-[3px] bg-warning shrink-0" />

            <div className="px-5 py-4 border-b border-hairline">
              <h3 className="text-sm font-semibold text-ink">{t('dialog.dataGrantTitle')}</h3>
              <p className="text-xs text-mute mt-1">
                {t('dialog.dataGrantProvider', { provider: request.providerName })}
              </p>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3">
              <p className="text-xs text-warning bg-warning/10 rounded-lg px-2.5 py-1.5">
                ⚠ {t('dialog.dataGrantWarning')}
              </p>
              <p className="text-xs text-mute">
                {t('dialog.dataGrantSensitivity')}:{' '}
                <code className="font-mono bg-accent-soft text-primary px-1 py-0.5 rounded">
                  {request.sensitivity}
                </code>
              </p>
              <p className="text-xs text-mute">
                {t('dialog.dataGrantReason')}: {request.reason}
              </p>

              <div data-testid="data-grant-preview" className="space-y-2">
                <h4 className="text-xs font-medium text-ink">
                  {t('dialog.dataGrantPreviewTitle')}
                </h4>
                {preview && preview.items.length > 0 ? (
                  <ul className="space-y-1.5">
                    {preview.items.map((item, index) => (
                      <li
                        key={`${item.category}-${item.toolName}-${index}`}
                        className="rounded-lg border border-hairline bg-surface-soft px-2.5 py-2 text-xs text-body"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-ink">
                            {t(CATEGORY_LABEL_KEYS[item.category])}
                          </span>
                          <code className="font-mono text-[10px] text-mute">{item.toolName}</code>
                          <span
                            className={cn(
                              'rounded px-1 py-0.5 text-[10px] font-semibold uppercase',
                              item.sensitivity === 'critical'
                                ? 'bg-danger/10 text-danger'
                                : 'bg-warning/10 text-warning',
                            )}
                          >
                            {item.sensitivity}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-mute">
                          {item.sourceUrl && (
                            <span className="max-w-full truncate" title={item.sourceUrl}>
                              {item.sourceUrl}
                            </span>
                          )}
                          {item.charCount !== undefined && (
                            <span>
                              {t('dialog.dataGrantCharCount', { count: String(item.charCount) })}
                            </span>
                          )}
                          {!!item.criticalStripped && (
                            <span className="text-danger">
                              {t('dialog.dataGrantCriticalStripped', {
                                count: String(item.criticalStripped),
                              })}
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-mute">{t('dialog.dataGrantNoPreview')}</p>
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-hairline flex flex-wrap justify-end gap-2">
              {handoffAction && (
                <button
                  type="button"
                  data-testid={handoffAction.testId ?? 'data-grant-handoff-action'}
                  onClick={handoffAction.onClick}
                  disabled={handoffAction.busy}
                  title={handoffAction.hint ?? handoffAction.label}
                  className="mr-auto px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {handoffAction.label}
                </button>
              )}
              <button
                type="button"
                data-testid="data-grant-cancel"
                onClick={onCancel}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors"
              >
                {t('dialog.cancel')}
              </button>
              <button
                type="button"
                data-testid="data-grant-once"
                onClick={() => onConfirm('once')}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors"
              >
                {t('dialog.dataGrantOnce')}
              </button>
              <button
                type="button"
                data-testid="data-grant-session"
                onClick={() => onConfirm('session')}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary text-on-primary hover:bg-primary-active transition-colors"
              >
                {t('dialog.dataGrantSession')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

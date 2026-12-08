import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { DataGrantRequest } from '@/shared/types/agent';
import { useI18n } from '../i18n/useI18n';
import { overlayBackdrop, overlayCard } from '../motion';

interface Props {
  request: DataGrantRequest | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 敏感数据外发授权弹窗：明确展示目的地与数据类别，只有用户批准才继续。 */
export function DataGrantDialog({ request, onConfirm, onCancel }: Props) {
  const { t } = useI18n();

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
            </div>

            <div className="px-5 py-3.5 border-t border-hairline flex justify-end gap-2">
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
                data-testid="data-grant-confirm"
                onClick={onConfirm}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary text-on-primary hover:bg-primary-active transition-colors"
              >
                {t('dialog.dataGrantAllow')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

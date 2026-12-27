import React from 'react';
import { motion } from 'motion/react';
import type { HandoverReason, HandoverRequest } from '@/shared/types/handover';
import { useI18n } from '../i18n/useI18n';
import { riseIn } from '../motion';
import type { DialogHandoffAction } from './ConfirmDialog';

interface Props {
  request: HandoverRequest | null;
  onComplete: () => void;
  onCancel: () => void;
  /** 切换到目标标签页；缺省或没有 tabId 时不显示切换按钮 */
  onFocusTab?: (request: HandoverRequest) => void;
  /** 独立的显式视图交接入口：不完成/取消当前接管请求 */
  handoffAction?: DialogHandoffAction;
}

/** 原因 → 文案 key；新增原因时类型检查会强制补齐。 */
const REASON_KEY: Record<HandoverReason, string> = {
  login: 'handover.reason.login',
  '2fa': 'handover.reason.2fa',
  captcha: 'handover.reason.captcha',
  payment: 'handover.reason.payment',
  consent: 'handover.reason.consent',
  other: 'handover.reason.other',
};

/**
 * 接管卡：模型请求用户完成登录/验证码等步骤时展示。
 *
 * 非模态卡片，不遮挡浏览器页面，用户可先切换到目标标签完成操作。
 * 侧栏与嵌入式面板复用同一组件，不读取 `embedded` 参数。
 * 卡片只展示原因、目标与说明，不收集也不显示密码/验证码。
 */
export function HandoverCard({ request, onComplete, onCancel, onFocusTab, handoffAction }: Props) {
  const { t } = useI18n();
  if (!request) return null;

  const hasTarget = request.tabId !== undefined;
  const targetLabel =
    request.tabTitle?.trim() || request.tabUrl?.trim() || t('handover.targetUnknown');

  return (
    <motion.section
      role="region"
      aria-live="polite"
      aria-label={t('handover.title')}
      data-testid="handover-card"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      className="mx-auto w-full max-w-[36rem] rounded-xl border border-warning/40 bg-surface-card shadow-lg overflow-hidden"
    >
      <div className="h-[3px] bg-warning" />
      <div className="px-3.5 py-3 space-y-2.5">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-ink">{t('handover.title')}</span>
          <span
            data-testid="handover-reason"
            className="rounded-full bg-warning/10 px-2 py-0.5 text-[11px] text-warning"
          >
            {t(REASON_KEY[request.reason])}
          </span>
        </div>

        <div>
          <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
            {t('handover.target')}
          </p>
          <p data-testid="handover-target" className="text-xs text-ink break-words">
            {targetLabel}
            {request.tabUrl && request.tabTitle && (
              <span className="ml-1 text-[11px] text-mute break-all">{request.tabUrl}</span>
            )}
          </p>
        </div>

        <div>
          <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
            {t('handover.instructions')}
          </p>
          <p
            data-testid="handover-instructions"
            className="max-h-32 overflow-y-auto pr-1 text-xs text-ink whitespace-pre-wrap break-words"
          >
            {request.instructions}
          </p>
        </div>

        <p className="text-[11px] text-mute">{t('handover.hint')}</p>

        <div className="flex flex-wrap justify-end gap-2">
          {handoffAction && (
            <button
              type="button"
              data-testid={handoffAction.testId ?? 'handover-handoff-action'}
              onClick={handoffAction.onClick}
              disabled={handoffAction.busy}
              title={handoffAction.hint ?? handoffAction.label}
              className="mr-auto rounded-lg border border-hairline px-3 py-1.5 text-xs text-body hover:bg-surface-soft disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {handoffAction.label}
            </button>
          )}
          {hasTarget && onFocusTab && (
            <button
              type="button"
              data-testid="handover-focus-tab"
              onClick={() => onFocusTab(request)}
              className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft"
            >
              {t('handover.focus')}
            </button>
          )}
          <button
            type="button"
            data-testid="handover-cancel"
            onClick={onCancel}
            className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft"
          >
            {t('handover.cancel')}
          </button>
          <button
            type="button"
            data-testid="handover-complete"
            onClick={onComplete}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs text-on-primary hover:bg-primary-active"
          >
            {t('handover.complete')}
          </button>
        </div>
      </div>
    </motion.section>
  );
}

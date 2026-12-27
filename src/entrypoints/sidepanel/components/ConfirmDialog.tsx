import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ConfirmRequest } from '../types';
import { useI18n } from '../i18n/useI18n';
import { overlayBackdrop, overlayCard } from '../motion';

export interface DialogHandoffAction {
  label: string;
  hint?: string;
  busy?: boolean;
  testId?: string;
  onClick: () => void;
}

interface Props {
  request: ConfirmRequest | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** 站点 ask 时由用户给出站点级决定；缺省回退为允许一次/拒绝 */
  onSiteDecision?: (decision: 'allow-once' | 'allow-always' | 'block') => void;
  /** 独立的显式视图交接入口：只触发交接，不结算/关闭当前请求 */
  handoffAction?: DialogHandoffAction;
}

export function ConfirmDialog({
  request,
  onConfirm,
  onCancel,
  onSiteDecision,
  handoffAction,
}: Props) {
  const { t } = useI18n();
  const site = request?.site;
  const sites = request?.sites;
  // 多目标工具一次展示全部站点；单站点沿用 `site` 字段与原有测试 id。
  const siteRows = sites && sites.length > 0 ? sites : site ? [site] : [];
  const hasSiteDecision = siteRows.length > 0;
  const canAlwaysAllow =
    hasSiteDecision && siteRows.every((row) => row.key != null && row.sensitive !== true);
  const decideSite = (decision: 'allow-once' | 'allow-always' | 'block') => {
    if (onSiteDecision) {
      onSiteDecision(decision);
      return;
    }
    if (decision === 'block') onCancel();
    else onConfirm();
  };

  return (
    <AnimatePresence>
      {request && (
        <motion.div
          key="confirm-backdrop"
          data-testid="confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
          variants={overlayBackdrop}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <motion.div
            key="confirm-card"
            className="bg-surface-card rounded-2xl shadow-2xl max-w-lg w-full mx-4 max-h-[80vh] flex flex-col overflow-hidden"
            variants={overlayCard}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            {/* 风险等级横条 */}
            <div className="h-[3px] bg-warning shrink-0" />

            <div className="px-5 py-4 border-b border-hairline">
              <h3 className="text-sm font-semibold text-ink">{t('dialog.confirmTitle')}</h3>
              <p className="text-xs text-mute mt-1">
                {t('dialog.tool')}:{' '}
                <code className="font-mono bg-accent-soft text-primary px-1 py-0.5 rounded">
                  {request.toolName}
                </code>
              </p>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3">
              {hasSiteDecision && (
                <div
                  data-testid={sites && sites.length > 0 ? 'confirm-sites' : 'confirm-site'}
                  className="rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5 space-y-1.5"
                >
                  <p className="text-[11px] font-medium text-warning uppercase tracking-wider">
                    {t('dialog.sitePolicyTitle')}
                  </p>
                  {sites && sites.length > 0 && (
                    <p data-testid="confirm-sites-scope" className="text-xs text-mute">
                      {t('dialog.sitePolicyMultiScope', { count: sites.length })}
                    </p>
                  )}
                  {siteRows.map((row, index) => (
                    <div
                      key={`${row.key ?? 'unknown'}-${index}`}
                      data-testid="confirm-site-row"
                      className="space-y-1"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <code
                          data-testid="confirm-site-key"
                          className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-xs text-ink"
                        >
                          {row.key ?? t('dialog.sitePolicyUnknownSite')}
                        </code>
                        <span className="rounded-full border border-hairline px-2 py-0.5 text-[11px] text-mute">
                          {row.axis === 'read'
                            ? t('dialog.sitePolicyAxisRead')
                            : t('dialog.sitePolicyAxisAct')}
                        </span>
                        {row.sensitive && (
                          <span
                            data-testid="confirm-site-sensitive"
                            className="rounded-full bg-danger/10 px-2 py-0.5 text-[11px] text-danger"
                          >
                            {t('dialog.sitePolicySensitive')}
                          </span>
                        )}
                      </div>
                      {!sites || sites.length === 0 ? (
                        <p data-testid="confirm-site-scope" className="text-xs text-mute">
                          {row.key
                            ? t('dialog.sitePolicyScope', { site: row.key })
                            : t('dialog.sitePolicyUnknown')}
                        </p>
                      ) : null}
                    </div>
                  ))}
                  {siteRows.some((row) => row.sensitive) && (
                    <p className="text-xs text-warning">{t('dialog.sitePolicySensitiveHint')}</p>
                  )}
                </div>
              )}

              {!site && request.siteKey && (
                <div
                  data-testid="confirm-site-target"
                  className="rounded-xl border border-hairline px-3 py-2.5 space-y-1.5"
                >
                  <p className="text-[11px] font-medium text-mute uppercase tracking-wider">
                    {t('dialog.sitePolicyTitle')}
                  </p>
                  <code
                    data-testid="confirm-site-target-key"
                    className="inline-block rounded bg-surface-soft px-1.5 py-0.5 font-mono text-xs text-ink"
                  >
                    {request.siteKey}
                  </code>
                  <p className="text-xs text-mute">
                    {t('dialog.siteTargetScope', { site: request.siteKey })}
                  </p>
                </div>
              )}

              {request.codePreview && (
                <div
                  data-testid="confirm-code-preview"
                  className="rounded-xl border border-hairline bg-surface-soft/60 px-3 py-2.5 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[11px] font-medium text-mute uppercase tracking-wider">
                      {t('dialog.codePreviewTitle')}
                    </p>
                    <span
                      data-testid="confirm-code-preview-size"
                      className="rounded-full border border-hairline px-2 py-0.5 text-[10.5px] text-mute"
                    >
                      {t('dialog.codePreviewSize', { size: request.codePreview.sizeBytes })}
                    </span>
                    <span
                      data-testid="confirm-code-preview-timeout"
                      className="rounded-full border border-hairline px-2 py-0.5 text-[10.5px] text-mute"
                    >
                      {t('dialog.codePreviewTimeout', { timeout: request.codePreview.timeoutMs })}
                    </span>
                  </div>
                  <pre
                    data-testid="confirm-code-preview-code"
                    className="max-h-48 overflow-auto rounded-lg bg-surface-card p-2 font-mono text-[11px] leading-relaxed text-ink whitespace-pre-wrap break-words"
                  >
                    {request.codePreview.code}
                  </pre>
                  {request.codePreview.truncated && (
                    <p
                      data-testid="confirm-code-preview-truncated"
                      className="text-[11px] text-warning"
                    >
                      {t('dialog.codePreviewTruncated')}
                    </p>
                  )}
                  <div>
                    <p className="text-[11px] font-medium text-mute">
                      {t('dialog.codePreviewTools')}
                    </p>
                    {request.codePreview.tools.length > 0 ? (
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {request.codePreview.tools.map((name) => (
                          <code
                            key={name}
                            className="rounded bg-surface-card px-1.5 py-0.5 font-mono text-[10.5px] text-ink"
                          >
                            {name}
                          </code>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-0.5 text-[11px] text-mute">
                        {t('dialog.codePreviewNoTools')}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {request.affectedObjects.length > 0 && (
                <div>
                  <p className="text-[11px] font-medium text-mute mb-1.5 uppercase tracking-wider">
                    {t('dialog.affectedObjects')}
                  </p>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-mute border-b border-hairline">
                        <th className="pb-1 pr-2">{t('dialog.type')}</th>
                        <th className="pb-1 pr-2">{t('dialog.title')}</th>
                        <th className="pb-1">{t('dialog.reason')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {request.affectedObjects.map((obj, i) => (
                        <tr
                          key={i}
                          data-testid="affected-item"
                          className="border-b border-hairline"
                        >
                          <td className="py-1.5 pr-2 text-mute font-medium">{obj.type}</td>
                          <td
                            className="py-1.5 pr-2 text-ink max-w-[180px] truncate"
                            title={obj.title}
                          >
                            {obj.title ?? '-'}
                          </td>
                          <td className="py-1.5 text-mute">{obj.reason ?? '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {request.warnings.length > 0 && (
                <div>
                  <p className="text-[11px] font-medium text-warning mb-1.5 uppercase tracking-wider">
                    {t('dialog.warnings')}
                  </p>
                  <ul className="space-y-1">
                    {request.warnings.map((w, i) => (
                      <li
                        key={i}
                        className="text-xs text-warning bg-warning/10 rounded-lg px-2.5 py-1.5"
                      >
                        ⚠ {w}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-hairline flex flex-wrap justify-end gap-2">
              {handoffAction && (
                <button
                  type="button"
                  data-testid={handoffAction.testId ?? 'confirm-handoff-action'}
                  onClick={handoffAction.onClick}
                  disabled={handoffAction.busy}
                  title={handoffAction.hint ?? handoffAction.label}
                  className="mr-auto px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {handoffAction.label}
                </button>
              )}
              {hasSiteDecision ? (
                <>
                  <button
                    type="button"
                    data-testid="site-block"
                    onClick={() => decideSite('block')}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-danger hover:bg-danger/10 transition-colors"
                  >
                    {t('dialog.siteBlock')}
                  </button>
                  <button
                    type="button"
                    data-testid="site-deny-once"
                    onClick={onCancel}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors"
                  >
                    {t('dialog.siteDenyOnce')}
                  </button>
                  {canAlwaysAllow && (
                    <button
                      type="button"
                      data-testid="site-allow-always"
                      onClick={() => decideSite('allow-always')}
                      className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors"
                    >
                      {t('dialog.siteAllowAlways')}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="site-allow-once"
                    onClick={() => decideSite('allow-once')}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary text-on-primary hover:bg-primary-active transition-colors"
                  >
                    {t('dialog.siteAllowOnce')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="cancel-button"
                    onClick={onCancel}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-hairline bg-surface-card text-body hover:bg-surface-soft transition-colors"
                  >
                    {t('dialog.cancel')}
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-button"
                    onClick={onConfirm}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-primary text-on-primary hover:bg-primary-active transition-colors"
                  >
                    {t('dialog.confirm')}
                  </button>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

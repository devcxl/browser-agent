import React, { useEffect, useState } from 'react';
import type {
  TabClassificationApplySkipReason,
  TabClassificationFailureReason,
  TabClassificationPreview,
  TabClassificationPreviewStatus,
} from '@/shared/types/tab-classification';
import type { TabGroupColor } from '@/shared/types/browser';
import { useI18n } from '../i18n/useI18n';

interface Props {
  preview: TabClassificationPreview;
  /** 应用整理预览；缺省时卡片只读（历史消息或测试） */
  onApply?: () => void | Promise<void>;
  /** 取消整理预览（零变更） */
  onDismiss?: () => void | Promise<void>;
  /** 当前是否处于只读模式：应用禁用并说明原因 */
  readOnlyMode?: boolean;
}

const STATUS_KEY: Record<TabClassificationPreviewStatus, string> = {
  proposed: 'tabClassification.statusProposed',
  applied: 'tabClassification.statusApplied',
  'partially-applied': 'tabClassification.statusPartiallyApplied',
  dismissed: 'tabClassification.statusDismissed',
};

const FAILURE_REASON_KEY: Record<TabClassificationFailureReason | 'all-failed', string> = {
  configuration: 'tabClassification.failure.configuration',
  timeout: 'tabClassification.failure.timeout',
  cancelled: 'tabClassification.failure.cancelled',
  http: 'tabClassification.failure.http',
  network: 'tabClassification.failure.network',
  invalid_response: 'tabClassification.failure.invalidResponse',
  'all-failed': 'tabClassification.failure.allFailed',
};

const SKIP_REASON_KEY: Record<TabClassificationApplySkipReason, string> = {
  missing: 'tabClassification.result.skipReason.missing',
  pinned: 'tabClassification.result.skipReason.pinned',
  grouped: 'tabClassification.result.skipReason.grouped',
  'other-window': 'tabClassification.result.skipReason.otherWindow',
};

const COLOR_HEX: Record<TabGroupColor, string> = {
  grey: '#9aa0a6',
  blue: '#1a73e8',
  red: '#d93025',
  yellow: '#f9ab00',
  green: '#188038',
  pink: '#d01884',
  purple: '#a142f4',
  cyan: '#007b83',
  orange: '#fa903e',
};

const COLOR_NAMES: TabGroupColor[] = [
  'grey',
  'blue',
  'red',
  'yellow',
  'green',
  'pink',
  'purple',
  'cyan',
  'orange',
];

function failureReasonKey(reason: string): string {
  return FAILURE_REASON_KEY[reason as keyof typeof FAILURE_REASON_KEY] ?? reason;
}

function colorLabelKey(color: TabGroupColor): string {
  return COLOR_NAMES.includes(color)
    ? `tabClassification.color.${color}`
    : 'tabClassification.color.grey';
}

/**
 * 整理预览卡片：只读展示分类方案与结果，不执行工具、不授予权限。
 * 仅「应用」「取消」两个操作；已应用/已取消/历史消息不可再操作。
 */
export function TabClassificationCard({ preview, onApply, onDismiss, readOnlyMode }: Props) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const { plan, result } = preview;

  useEffect(() => {
    if (preview.status !== 'proposed') setPending(false);
  }, [preview.status]);

  const actionable =
    preview.status === 'proposed' && (onApply !== undefined || onDismiss !== undefined);
  const applyDisabled = readOnlyMode === true || onApply === undefined || pending;
  const showReadOnlyNotice =
    preview.status === 'proposed' && (readOnlyMode === true || preview.reason === 'read-only');
  const skipped = plan.skipped;

  const handleApply = () => {
    if (applyDisabled) return;
    setPending(true);
    Promise.resolve(onApply?.()).then(
      () => setPending(false),
      () => setPending(false),
    );
  };

  return (
    <div
      data-testid="tab-classification-card"
      className="w-fit min-w-[15rem] max-w-[92%] sm:max-w-[36rem] rounded-xl border border-hairline bg-surface-card shadow-sm overflow-hidden"
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-hairline">
        <span className="text-xs font-semibold text-ink">{t('tabClassification.title')}</span>
        <span
          data-testid="tab-classification-status"
          className="rounded-full border border-hairline px-2 py-0.5 text-[10px] text-mute"
        >
          {t(STATUS_KEY[preview.status])}
        </span>
      </div>

      <div className="px-3 py-2.5 space-y-3 text-xs">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-mute mb-1">
            {t('tabClassification.groups')}
          </p>
          {plan.groups.length === 0 ? (
            <p className="text-mute">{t('tabClassification.noGroups')}</p>
          ) : (
            <div className="space-y-2">
              {plan.groups.map((group, groupIndex) => (
                <div
                  key={group.category}
                  data-testid={`tab-classification-group-${groupIndex}`}
                  className="rounded-lg border border-hairline px-2 py-1.5"
                >
                  <div className="flex items-center gap-1.5 mb-1">
                    <span
                      data-testid={`tab-classification-color-${groupIndex}`}
                      data-color={group.color}
                      title={t(colorLabelKey(group.color))}
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: COLOR_HEX[group.color] ?? COLOR_HEX.grey }}
                    />
                    <span className="font-medium text-ink">{group.category}</span>
                  </div>
                  <ul className="space-y-0.5">
                    {group.tabs.map((tab) => (
                      <li key={tab.id} className="min-w-0 break-words">
                        <span className="text-ink">{tab.title || tab.hostname}</span>
                        {tab.hostname && (
                          <span className="ml-1.5 font-mono text-[10px] text-mute">
                            {tab.hostname}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>

        {plan.unclassified.length > 0 && (
          <div data-testid="tab-classification-unclassified">
            <p className="text-[10px] uppercase tracking-wider text-mute mb-1">
              {t('tabClassification.unclassified')}
            </p>
            <ul className="space-y-0.5">
              {plan.unclassified.map((tab) => (
                <li key={tab.id} className="min-w-0 break-words">
                  <span className="text-ink">{tab.title || tab.hostname}</span>
                  {tab.hostname && (
                    <span className="ml-1.5 font-mono text-[10px] text-mute">{tab.hostname}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {plan.failed.length > 0 && (
          <div data-testid="tab-classification-failed">
            <p className="text-[10px] uppercase tracking-wider text-warning mb-1">
              {t('tabClassification.failed')}
            </p>
            <ul className="space-y-0.5">
              {plan.failed.map((tab) => (
                <li key={tab.id} className="min-w-0 break-words">
                  <span className="text-ink">{tab.title || tab.hostname || `#${tab.id}`}</span>
                  {tab.hostname && (
                    <span className="ml-1.5 font-mono text-[10px] text-mute">{tab.hostname}</span>
                  )}
                  <span className="ml-1.5 text-[10px] text-warning">
                    {t(failureReasonKey(tab.reason))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(skipped.pinned > 0 || skipped.grouped > 0 || (skipped.missing ?? 0) > 0) && (
          <div
            data-testid="tab-classification-skipped"
            className="flex flex-wrap gap-1.5 text-[10px] text-mute"
          >
            <span>{t('tabClassification.skipped')}</span>
            {skipped.pinned > 0 && (
              <span>{t('tabClassification.skippedPinned', { count: skipped.pinned })}</span>
            )}
            {skipped.grouped > 0 && (
              <span>{t('tabClassification.skippedGrouped', { count: skipped.grouped })}</span>
            )}
            {(skipped.missing ?? 0) > 0 && (
              <span>{t('tabClassification.skippedMissing', { count: skipped.missing ?? 0 })}</span>
            )}
          </div>
        )}

        {result && (
          <div data-testid="tab-classification-result" className="space-y-1.5">
            <p className="text-[10px] uppercase tracking-wider text-mute">
              {t('tabClassification.result.title')}
            </p>
            {result.windowMissing && (
              <p data-testid="tab-classification-window-missing" className="text-warning">
                {t('tabClassification.result.windowMissing')}
              </p>
            )}
            {result.groups.map((group, index) => (
              <div
                key={group.category}
                data-testid={`tab-classification-result-group-${index}`}
                className="rounded-lg border border-hairline px-2 py-1.5"
              >
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-ink">{group.category}</span>
                  <span className="text-[10px] text-mute">
                    {t(
                      group.status === 'success'
                        ? 'tabClassification.result.groupSuccess'
                        : group.status === 'skipped'
                          ? 'tabClassification.result.groupSkipped'
                          : 'tabClassification.result.groupFailed',
                    )}
                  </span>
                  {group.status === 'success' && (
                    <span className="text-[10px] text-mute">
                      {t(
                        group.reused
                          ? 'tabClassification.result.reused'
                          : 'tabClassification.result.created',
                      )}
                    </span>
                  )}
                </div>
                {group.appliedTabIds.length > 0 && (
                  <p className="text-[10px] text-mute">
                    {t('tabClassification.result.appliedTabs', {
                      count: group.appliedTabIds.length,
                    })}
                  </p>
                )}
                {group.skippedTabs.length > 0 && (
                  <ul className="mt-0.5 space-y-0.5 text-[10px] text-mute">
                    {group.skippedTabs.map((item) => (
                      <li key={item.tabId}>
                        #{item.tabId} · {t(SKIP_REASON_KEY[item.reason])}
                      </li>
                    ))}
                  </ul>
                )}
                {group.error && (
                  <p className="text-[10px] text-warning break-words">
                    {group.error === 'window-missing'
                      ? t('tabClassification.result.windowMissing')
                      : group.error}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}

        {showReadOnlyNotice && (
          <p data-testid="tab-classification-readonly-notice" className="text-warning">
            {t('tabClassification.readOnlyNotice')}
          </p>
        )}
      </div>

      {actionable && (
        <div className="flex justify-end gap-2 px-3 py-2 border-t border-hairline">
          {onDismiss && (
            <button
              type="button"
              data-testid="tab-classification-dismiss"
              onClick={() => onDismiss()}
              className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft"
            >
              {t('tabClassification.dismiss')}
            </button>
          )}
          {onApply && (
            <button
              type="button"
              data-testid="tab-classification-apply"
              onClick={handleApply}
              disabled={applyDisabled}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs text-on-primary hover:bg-primary-active disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('tabClassification.apply')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

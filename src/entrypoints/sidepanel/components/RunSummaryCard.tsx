import { useState } from 'react';
import type { ChatDetailLevel } from '@/shared/types';
import type { RunSummary, RunSummaryTimelineEntry } from '@/shared/types/run-summary';
import { cn, formatDuration, formatNum, riskColor } from '../utils';
import { useI18n } from '../i18n/useI18n';
import { StatusDot } from './ToolBubble';

interface Props {
  summary: RunSummary;
  /** 对话显示详细度；minimal 只显示统计行，不渲染时间线 */
  detailLevel?: ChatDetailLevel;
}

/** 时间线状态 → ToolBubble 的圆点状态（failure 复用 error 的红点） */
function dotStatus(entry: RunSummaryTimelineEntry): 'success' | 'error' | 'unknown' {
  if (entry.status === 'failure') return 'error';
  return entry.status;
}

/**
 * 运行摘要卡（F10 / #406）：展示步数、耗时、token、失败、变更、接管，
 * 并可按需展开轻量工具时间线。时间线只含工具名、风险、低敏目标、
 * 成功/失败、耗时与敏感级，不含页面正文、参数原文或截图。
 *
 * minimal 详细度只显示统计行：时间线属于工具执行细节，与 minimal 隐藏
 * 工具气泡的既有规则一致。
 */
export function RunSummaryCard({ summary, detailLevel = 'standard' }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const showTimeline = detailLevel !== 'minimal' && summary.timeline.length > 0;
  const totalTokens = summary.tokenUsage
    ? summary.tokenUsage.prompt + summary.tokenUsage.completion
    : undefined;

  return (
    <section
      data-testid="run-summary"
      aria-label={t('runSummary.title')}
      className="w-fit min-w-[13rem] max-w-[92%] sm:max-w-[34rem] bg-surface-card rounded-xl border border-hairline shadow-sm overflow-hidden"
    >
      <div className="px-3 py-2 space-y-1">
        <div className="text-[10px] uppercase tracking-wider text-mute">
          {t('runSummary.title')}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-body">
          <span data-testid="run-summary-steps">
            {t('runSummary.steps', { count: summary.steps })}
          </span>
          <span data-testid="run-summary-duration">
            {t('runSummary.duration', { duration: formatDuration(summary.durationMs) })}
          </span>
          {totalTokens !== undefined && (
            <span data-testid="run-summary-tokens">
              {t('runSummary.tokens', { count: formatNum(totalTokens) })}
            </span>
          )}
          <span
            data-testid="run-summary-failures"
            className={cn(summary.failures > 0 && 'text-danger font-medium')}
          >
            {t('runSummary.failures', { count: summary.failures })}
          </span>
          <span data-testid="run-summary-changes">
            {t('runSummary.changes', { count: summary.changes })}
          </span>
          <span data-testid="run-summary-handovers">
            {t('runSummary.handovers', { count: summary.handovers })}
          </span>
        </div>
        {showTimeline && (
          <button
            type="button"
            aria-expanded={expanded}
            data-testid="run-summary-toggle"
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1 text-[11px] font-medium text-mute hover:text-ink transition-colors"
          >
            <span>{expanded ? '▾' : '▸'}</span>
            <span>{expanded ? t('runSummary.hideTimeline') : t('runSummary.showTimeline')}</span>
          </button>
        )}
      </div>
      {showTimeline && expanded && (
        <ol
          data-testid="run-summary-timeline"
          aria-label={t('runSummary.timelineLabel')}
          className="border-t border-hairline divide-y divide-hairline"
        >
          {summary.timeline.map((entry, index) => (
            <li
              key={`${entry.toolName}-${index}`}
              className="flex items-center gap-2 px-3 py-1.5 text-[11px]"
            >
              <StatusDot status={dotStatus(entry)} />
              <span className="sr-only" data-testid="run-summary-status">
                {t(`runSummary.status.${entry.status}`)}
              </span>
              <span className="font-mono font-medium text-ink truncate max-w-[9rem]">
                {entry.toolName}
              </span>
              <span
                data-testid="run-summary-risk"
                className={cn(
                  'shrink-0 rounded border px-1 text-[10px] font-medium uppercase',
                  riskColor(entry.riskLevel),
                )}
              >
                {entry.riskLevel}
              </span>
              <span
                data-testid="run-summary-target"
                className="text-mute truncate flex-1"
                title={entry.target?.url ?? entry.target?.title}
              >
                {entry.target?.title ?? entry.target?.url ?? '—'}
              </span>
              <span
                data-testid="run-summary-sensitivity"
                className="text-mute shrink-0 tabular-nums"
              >
                {entry.sensitivity ? t(`runSummary.sensitivity.${entry.sensitivity}`) : '—'}
              </span>
              <span
                data-testid="run-summary-entry-duration"
                className="text-mute shrink-0 tabular-nums"
              >
                {entry.durationMs !== undefined ? formatDuration(entry.durationMs) : '—'}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

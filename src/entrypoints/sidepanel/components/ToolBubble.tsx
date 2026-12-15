import { useState } from 'react';
import type { ToolCallDisplay } from '../types';
import { cn, truncate } from '../utils';
import { useI18n } from '../i18n/useI18n';

export function sdkStateToStatus(state: string): 'running' | 'success' | 'error' {
  switch (state) {
    case 'input-streaming':
    case 'input-available':
    case 'approval-requested':
    case 'approval-responded':
      return 'running';
    case 'output-available':
      return 'success';
    case 'output-error':
    case 'output-denied':
      return 'error';
    default:
      return 'running';
  }
}

/** 工具调用状态点 */
export function StatusDot({ status }: { status: ToolCallDisplay['status'] }) {
  switch (status) {
    case 'running':
      return <span className="w-1.5 h-1.5 rounded-full bg-warning animate-dot-pulse shrink-0" />;
    case 'success':
      return <span className="w-1.5 h-1.5 rounded-full bg-success shrink-0" />;
    case 'error':
      return <span className="w-1.5 h-1.5 rounded-full bg-danger shrink-0" />;
    case 'unknown':
      return <span className="w-1.5 h-1.5 rounded-full bg-mute shrink-0" />;
  }
}

/** 风险等级 badge */
export function RiskBadge({ level }: { level: ToolCallDisplay['riskLevel'] }) {
  switch (level) {
    case 'high':
      return (
        <span className="text-[10px] font-semibold uppercase tracking-wide rounded px-1.5 py-0.5 bg-primary text-on-primary">
          high
        </span>
      );
    case 'critical':
      return (
        <span className="text-[10px] font-semibold uppercase tracking-wide rounded px-1.5 py-0.5 bg-danger-solid text-on-danger">
          critical
        </span>
      );
    case 'medium':
      return (
        <span className="text-[10px] font-semibold uppercase tracking-wide rounded px-1.5 py-0.5 text-warning border border-warning">
          medium
        </span>
      );
    default:
      return null;
  }
}

/** 从工具结果中提取可疑信息；仅用于展示，不参与策略判定。 */
function suspiciousInfo(result: unknown): { rules: string[]; url?: string } | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const raw = result as {
    suspicious?: { rules?: unknown };
    source?: { url?: unknown };
  };
  const rules = Array.isArray(raw.suspicious?.rules)
    ? raw.suspicious.rules.filter((rule): rule is string => typeof rule === 'string')
    : [];
  if (rules.length === 0) return undefined;
  const url = typeof raw.source?.url === 'string' && raw.source.url ? raw.source.url : undefined;
  return { rules, url };
}

// ─── 旧格式 ToolBubble ────────────────────────────────────

export function ToolBubble({ call }: { call: ToolCallDisplay }) {
  const [expanded, setExpanded] = useState(false);
  const { t } = useI18n();
  const suspicious = suspiciousInfo(call.result);

  return (
    <div className="flex justify-start">
      <div className="w-fit min-w-[13rem] max-w-[92%] sm:max-w-[34rem] bg-surface-card rounded-xl border border-hairline shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-soft transition-colors"
        >
          <StatusDot status={call.status} />
          <span className="font-mono text-xs font-medium text-ink flex-1 truncate">
            {call.name}
          </span>
          {suspicious && (
            <span
              data-testid="tool-suspicious-badge"
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-warning border border-warning"
            >
              ⚠ {t('tool.suspiciousBadge')}
            </span>
          )}
          {call.status === 'unknown' && (
            <span className="text-[10px] font-medium text-mute shrink-0">状态未知</span>
          )}
          <RiskBadge level={call.riskLevel} />
          <svg
            className={cn(
              'w-3.5 h-3.5 text-mute transition-transform duration-150',
              expanded && 'rotate-180',
            )}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {expanded && (
          <div className="px-3 py-2.5 bg-surface-card border-t border-hairline space-y-2 font-mono text-xs max-h-[120px] overflow-auto">
            {suspicious && (
              <div
                data-testid="tool-suspicious-detail"
                className="rounded-lg border border-warning/40 bg-warning/10 p-2 font-sans text-[11px] leading-relaxed text-warning space-y-0.5"
              >
                <p>{t('tool.suspiciousHint')}</p>
                <p>{t('tool.suspiciousRules', { rules: suspicious.rules.join(', ') })}</p>
                {suspicious.url && (
                  <p className="truncate" title={suspicious.url}>
                    {t('tool.suspiciousSource', { url: suspicious.url })}
                  </p>
                )}
              </div>
            )}
            <div>
              <div className="text-[10px] uppercase tracking-wider text-mute mb-0.5">参数</div>
              <code className="text-body break-all whitespace-pre-wrap">
                {truncate(JSON.stringify(call.params, null, 2), 400)}
              </code>
            </div>
            {call.status === 'unknown' ? (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-mute mb-0.5">结果</div>
                <p className="text-xs text-mute font-sans leading-relaxed">
                  执行结果未保存，状态未知。该操作可能已在浏览器中生效，请先核实当前页面或标签页状态，切勿盲目重试。
                </p>
              </div>
            ) : call.result ? (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-mute mb-0.5">结果</div>
                <code className="text-body break-all whitespace-pre-wrap">
                  {call.result.success
                    ? truncate(JSON.stringify(call.result.data ?? 'ok', null, 2), 400)
                    : call.result.error}
                </code>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── AI SDK 工具调用气泡 ──────────────────────────────────

export function SDKToolBubble({ part, t }: { part: any; t: ReturnType<typeof useI18n>['t'] }) {
  const [expanded, setExpanded] = useState(false);

  const toolName = 'toolName' in part ? part.toolName : (part.type?.replace('tool-', '') ?? 'tool');
  const status = sdkStateToStatus(part.state);
  const input = part.input ?? part.args;
  const output = part.output;
  const suspicious = suspiciousInfo(output);

  return (
    <div className="flex justify-start">
      <div className="w-fit min-w-[13rem] max-w-[92%] sm:max-w-[34rem] bg-surface-card rounded-xl border border-hairline shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-surface-soft transition-colors"
        >
          <StatusDot status={status} />
          <span className="font-mono text-xs font-medium text-ink flex-1 truncate">{toolName}</span>
          {suspicious && (
            <span
              data-testid="tool-suspicious-badge"
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-warning border border-warning"
            >
              ⚠ {t('tool.suspiciousBadge')}
            </span>
          )}
          <span className="text-[10px] font-medium text-mute">{part.state}</span>
          <svg
            className={cn(
              'w-3.5 h-3.5 text-mute transition-transform duration-150',
              expanded && 'rotate-180',
            )}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {expanded && (
          <div className="px-3 py-2.5 bg-surface-card border-t border-hairline space-y-2 font-mono text-xs max-h-[120px] overflow-auto">
            {suspicious && (
              <div
                data-testid="tool-suspicious-detail"
                className="rounded-lg border border-warning/40 bg-warning/10 p-2 font-sans text-[11px] leading-relaxed text-warning space-y-0.5"
              >
                <p>{t('tool.suspiciousHint')}</p>
                <p>{t('tool.suspiciousRules', { rules: suspicious.rules.join(', ') })}</p>
                {suspicious.url && (
                  <p className="truncate" title={suspicious.url}>
                    {t('tool.suspiciousSource', { url: suspicious.url })}
                  </p>
                )}
              </div>
            )}
            {input != null && (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
                  {t('chat.message.params')}
                </div>
                <code className="text-body break-all whitespace-pre-wrap">
                  {truncate(JSON.stringify(input, null, 2), 400)}
                </code>
              </div>
            )}
            {output != null && (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
                  {t('chat.message.result')}
                </div>
                <code className="text-body break-all whitespace-pre-wrap">
                  {truncate(JSON.stringify(output, null, 2), 400)}
                </code>
              </div>
            )}
            {part.errorText && (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
                  {t('chat.message.result')}
                </div>
                <code className="text-danger break-all whitespace-pre-wrap">{part.errorText}</code>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

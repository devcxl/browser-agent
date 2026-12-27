import React, { useEffect, useState } from 'react';
import type { AgentPlan, PlanStatus } from '@/shared/types';
import { useI18n } from '../i18n/useI18n';

interface Props {
  plan: AgentPlan;
  /** 计划状态/步骤变更；缺省时卡片只读（历史消息或测试） */
  onChange?: (next: AgentPlan) => void;
}

const STATUS_KEY: Record<PlanStatus, string> = {
  proposed: 'plan.statusProposed',
  approved: 'plan.statusApproved',
  rejected: 'plan.statusRejected',
  amended: 'plan.statusAmended',
};

/** 执行计划卡：纯文本渲染，不执行任何工具，也不授予权限。 */
export function PlanCard({ plan, onChange }: Props) {
  const { t } = useI18n();
  const isPending = plan.status === 'proposed' || plan.status === 'amended';
  const editable = onChange !== undefined && isPending;
  const [expanded, setExpanded] = useState(isPending);
  useEffect(() => {
    setExpanded(isPending);
  }, [isPending]);
  const statusKey =
    plan.status === 'approved' && plan.consumedAt ? 'plan.statusConsumed' : STATUS_KEY[plan.status];

  const approve = () => onChange?.({ ...plan, status: 'approved' });
  const reject = () => onChange?.({ ...plan, status: 'rejected' });
  const removeStep = (index: number) => {
    if (!onChange) return;
    const removed = plan.steps[index];
    const steps = plan.steps.filter((_step, i) => i !== index);
    const stillUsesTool =
      removed?.tool !== undefined && steps.some((step) => step.tool === removed.tool);
    onChange({
      ...plan,
      status: 'amended',
      steps,
      allowedTools:
        removed?.tool && !stillUsesTool
          ? plan.allowedTools.filter((tool) => tool !== removed.tool)
          : plan.allowedTools,
    });
  };
  const toggleReadOnly = () => onChange?.({ ...plan, status: 'amended', readOnly: !plan.readOnly });

  return (
    <div
      data-testid="plan-card"
      data-plan-id={plan.id}
      className="w-fit min-w-[15rem] max-w-[92%] sm:max-w-[36rem] rounded-xl border border-hairline bg-surface-card shadow-sm overflow-hidden"
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-hairline">
        <span className="text-xs font-semibold text-ink">{t('plan.title')}</span>
        <span
          data-testid="plan-status"
          className="rounded-full border border-hairline px-2 py-0.5 text-[10px] text-mute"
        >
          {t(statusKey)}
        </span>
        {plan.readOnly && (
          <span className="rounded-full bg-warning/10 px-2 py-0.5 text-[10px] text-warning">
            {t('plan.readOnly')}
          </span>
        )}
        <button
          type="button"
          data-testid="plan-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="ml-auto flex items-center gap-1 text-[11px] font-medium text-mute hover:text-ink transition-colors"
        >
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <span>{expanded ? t('plan.collapse') : t('plan.expand')}</span>
        </button>
      </div>

      {!expanded && (
        <p
          data-testid="plan-collapsed-goal"
          className="px-3 py-2 text-xs text-ink whitespace-pre-wrap break-words"
        >
          {plan.goal}
        </p>
      )}

      {expanded && (
        <div className="px-3 py-2.5 space-y-3 text-xs">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
              {t('plan.goal')}
            </p>
            <p className="text-ink whitespace-pre-wrap break-words">{plan.goal}</p>
          </div>

          <div>
            <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
              {t('plan.sites')}
            </p>
            {plan.sites.length === 0 ? (
              <p className="text-mute">{t('plan.noSites')}</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {plan.sites.map((site) => (
                  <code
                    key={site}
                    className="rounded bg-surface-soft px-1.5 py-0.5 font-mono text-[11px] text-ink"
                  >
                    {site}
                  </code>
                ))}
              </div>
            )}
          </div>

          <div>
            <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
              {t('plan.allowedTools')}
            </p>
            {plan.allowedTools.length === 0 ? (
              <p className="text-mute">{t('plan.noTools')}</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {plan.allowedTools.map((tool) => (
                  <code
                    key={tool}
                    className="rounded bg-surface-soft px-1.5 py-0.5 font-mono text-[11px] text-ink"
                  >
                    {tool}
                  </code>
                ))}
              </div>
            )}
          </div>

          <div>
            <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
              {t('plan.steps')}
            </p>
            <ol className="space-y-1.5">
              {plan.steps.map((step, index) => (
                <li
                  key={`${index}-${step.description}`}
                  className="flex items-start gap-2 rounded-lg border border-hairline px-2 py-1.5"
                >
                  <span className="mt-0.5 shrink-0 text-[10px] text-mute">{index + 1}.</span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-ink whitespace-pre-wrap break-words">{step.description}</p>
                    <div className="flex flex-wrap gap-1.5 text-[10px] text-mute">
                      <span className="rounded border border-hairline px-1 py-0.5">
                        {t(`plan.sideEffect.${step.sideEffect}`)}
                      </span>
                      {step.tool && <code className="font-mono">{step.tool}</code>}
                      {step.sites?.map((site) => (
                        <code key={site} className="font-mono">
                          {site}
                        </code>
                      ))}
                    </div>
                  </div>
                  {editable && plan.steps.length > 1 && (
                    <button
                      type="button"
                      data-testid={`plan-delete-step-${index}`}
                      onClick={() => removeStep(index)}
                      className="shrink-0 text-[11px] text-danger hover:underline"
                    >
                      {t('plan.deleteStep')}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </div>

          <div>
            <p className="text-[10px] uppercase tracking-wider text-mute mb-0.5">
              {t('plan.expectedChanges')}
            </p>
            <ul className="list-disc pl-4 space-y-0.5 text-ink">
              {plan.expectedChanges.map((change, index) => (
                <li key={`${index}-${change}`} className="break-words">
                  {change}
                </li>
              ))}
            </ul>
          </div>

          {plan.risks && plan.risks.length > 0 && (
            <div>
              <p className="text-[10px] uppercase tracking-wider text-warning mb-0.5">
                {t('plan.risks')}
              </p>
              <ul className="list-disc pl-4 space-y-0.5 text-warning">
                {plan.risks.map((risk, index) => (
                  <li key={`${index}-${risk}`} className="break-words">
                    {risk}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {editable && (
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-mute">
              <input
                type="checkbox"
                data-testid="plan-read-only"
                checked={plan.readOnly === true}
                onChange={toggleReadOnly}
                className="accent-primary"
              />
              {t('plan.readOnlyHint')}
            </label>
          )}
        </div>
      )}

      {editable && expanded && (
        <div className="flex justify-end gap-2 px-3 py-2 border-t border-hairline">
          <button
            type="button"
            data-testid="plan-reject"
            onClick={reject}
            className="rounded-lg border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft"
          >
            {t('plan.reject')}
          </button>
          <button
            type="button"
            data-testid="plan-approve"
            onClick={approve}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs text-on-primary hover:bg-primary-active"
          >
            {t('plan.approve')}
          </button>
        </div>
      )}
    </div>
  );
}

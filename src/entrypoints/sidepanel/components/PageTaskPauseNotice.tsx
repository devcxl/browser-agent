import type { PageTaskPauseInfo, PageTaskPauseReason } from '@/shared/run-continuity';
import { useI18n } from '../i18n/useI18n';

interface Props {
  pause: PageTaskPauseInfo | null;
  onContinue: () => void | Promise<unknown>;
  busy?: boolean;
}

const REASON_KEYS: Record<PageTaskPauseReason, string> = {
  'task-mismatch': 'agent.pause.reason.taskMismatch',
  'executor-conflict': 'agent.pause.reason.executorConflict',
  'handover-pending': 'agent.pause.reason.handoverPending',
  'result-unknown': 'agent.pause.reason.resultUnknown',
  'target-missing': 'agent.pause.reason.targetMissing',
  'target-moved': 'agent.pause.reason.targetMoved',
  'restricted-page': 'agent.pause.reason.restrictedPage',
  'target-unverified': 'agent.pause.reason.targetUnverified',
  'unexpected-navigation': 'agent.pause.reason.unexpectedNavigation',
  'progress-unknown': 'agent.pause.reason.progressUnknown',
  'side-effect-not-readonly': 'agent.pause.reason.sideEffectNotReadonly',
  'stale-snapshot-ref': 'agent.pause.reason.staleSnapshotRef',
  'permission-changed': 'agent.pause.reason.permissionChanged',
  'permission-required': 'agent.pause.reason.permissionRequired',
  'provider-unavailable': 'agent.pause.reason.providerUnavailable',
};

/**
 * 页面任务暂停提示：展示暂停原因与最后已知进度；
 * 仅在允许重新核验时提供「重新核验并继续」，点继续不会直接执行旧步骤。
 */
export function PageTaskPauseNotice({ pause, onContinue, busy = false }: Props) {
  const { t } = useI18n();
  if (!pause) return null;

  const reasonKey = REASON_KEYS[pause.reason] ?? 'agent.pause.reason.progressUnknown';
  const progress = pause.lastProgress;
  const hasLastTool = Boolean(progress.lastTool?.toolName);
  const detail = hasLastTool
    ? t('agent.pause.lastTool', { tool: progress.lastTool!.toolName })
    : '';
  const progressText = t('agent.pause.lastProgress', {
    count: progress.completedToolCalls,
    detail,
  });

  return (
    <div
      data-testid="page-task-pause"
      role="status"
      className="mx-2 my-1 rounded-md border border-hairline bg-surface-soft px-2.5 py-2 text-xs text-ink"
    >
      <div className="font-medium" data-testid="page-task-pause-reason">
        {t('agent.pause.title')}: {t(reasonKey)}
      </div>
      <div className="text-mute mt-0.5" data-testid="page-task-pause-progress">
        {progressText}
      </div>
      {progress.expectedUrl && (
        <div className="text-mute truncate mt-0.5" title={progress.expectedUrl}>
          {t('agent.pause.expectedTarget', { url: progress.expectedUrl })}
        </div>
      )}
      {pause.canResume ? (
        <button
          type="button"
          data-testid="page-task-pause-continue"
          disabled={busy}
          onClick={() => {
            void onContinue();
          }}
          className="mt-1.5 px-2 py-1 rounded bg-primary text-on-primary text-[11px] disabled:opacity-50"
        >
          {t('agent.pause.continue')}
        </button>
      ) : (
        <div className="text-mute mt-1" data-testid="page-task-pause-hint">
          {t('agent.pause.resumeUnavailable')}
        </div>
      )}
    </div>
  );
}

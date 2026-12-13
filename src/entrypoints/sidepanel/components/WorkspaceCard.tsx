import { useState } from 'react';
import { motion } from 'motion/react';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import { useI18n } from '../i18n/useI18n';
import { riseIn } from '../motion';

interface Props {
  workspace: AgentWorkspaceRecord | null;
  /** 用户已在卡片内二次确认后调用 */
  onCloseTabs: () => void | Promise<void>;
  /** 收起分组：只折叠，不删除标签 */
  onCollapseGroup: () => void | Promise<void>;
}

/**
 * Agent 工作区入口：展示本运行 agent 标签数量与分组，并提供清理动作。
 *
 * 只展示 record.tabIds（agent 新建的标签）；关闭操作先要求二次确认，
 * 收起分组只折叠分组，不删除任何标签。
 */
export function WorkspaceCard({ workspace, onCloseTabs, onCollapseGroup }: Props) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!workspace || workspace.tabIds.length === 0) return null;

  const count = workspace.tabIds.length;
  const grouped = workspace.groupId !== undefined;

  const runAction = async (action: () => void | Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <motion.section
      role="region"
      aria-label={t('workspace.title')}
      data-testid="workspace-card"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      className="mx-0 mb-2 shrink-0 rounded-xl border border-hairline bg-surface-card px-3 py-2 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-mute">
          {t('workspace.title')}
        </span>
        <span data-testid="workspace-count" className="text-xs text-ink">
          {t('workspace.tabCount', { count })}
        </span>
        <span
          data-testid="workspace-group"
          className="min-w-0 max-w-full truncate rounded-full bg-surface-soft px-2 py-0.5 text-[11px] text-mute"
          title={grouped ? workspace.groupTitle : t('workspace.ungrouped')}
        >
          {grouped ? workspace.groupTitle : t('workspace.ungrouped')}
        </span>
      </div>

      {confirming ? (
        <div data-testid="workspace-close-confirm" className="mt-2 space-y-1.5">
          <p className="text-[11px] font-medium text-ink">{t('workspace.confirmTitle')}</p>
          <p className="text-[11px] text-mute">{t('workspace.confirmBody', { count })}</p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              data-testid="workspace-close-cancel"
              disabled={busy}
              onClick={() => setConfirming(false)}
              className="rounded-lg border border-hairline px-2.5 py-1 text-[11px] text-mute hover:bg-surface-soft disabled:opacity-50"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="workspace-close-confirm-button"
              disabled={busy}
              onClick={() => {
                void runAction(onCloseTabs);
              }}
              className="rounded-lg bg-danger px-2.5 py-1 text-[11px] text-on-primary hover:bg-danger-hover disabled:opacity-50"
            >
              {t('workspace.confirmClose')}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1.5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            data-testid="workspace-collapse"
            disabled={!grouped || busy}
            onClick={() => {
              void runAction(onCollapseGroup);
            }}
            className="rounded-lg border border-hairline px-2.5 py-1 text-[11px] text-mute hover:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('workspace.collapse')}
          </button>
          <button
            type="button"
            data-testid="workspace-close-tabs"
            disabled={busy}
            onClick={() => setConfirming(true)}
            className="rounded-lg border border-danger/40 px-2.5 py-1 text-[11px] text-danger hover:bg-danger/10 disabled:opacity-50"
          >
            {t('workspace.closeTabs')}
          </button>
        </div>
      )}
    </motion.section>
  );
}

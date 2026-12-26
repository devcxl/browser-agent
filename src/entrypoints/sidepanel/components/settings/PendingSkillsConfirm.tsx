import { useState } from 'react';
import type { PendingSkill, PendingSkillChangeType } from '@/shared/skills/local-skill-import';
import { useI18n } from '../../i18n/useI18n';
import { cn } from '../../utils';

interface PendingSkillsConfirmProps {
  items: PendingSkill[];
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** 同步批次的非阻断警告（如资源失败） */
  batchWarnings?: string[];
  /** 同步批次错误（如部分技能 SKILL.md 读取失败被跳过） */
  batchErrors?: string[];
  /** 覆盖默认提示文案 */
  hint?: string;
  /** 覆盖确认按钮文案 */
  confirmLabel?: string;
}

/** 待确认页：逐个查看待确认技能，整体确认或取消；不持久化任何草稿。 */
export function PendingSkillsConfirm({
  items,
  busy = false,
  onConfirm,
  onCancel,
  batchWarnings = [],
  batchErrors = [],
  hint,
  confirmLabel,
}: PendingSkillsConfirmProps) {
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState(items[0]?.id ?? '');
  const selected = items.find((item) => item.id === selectedId) ?? items[0];
  const hasErrors = items.some((item) => item.validationErrors.length > 0);

  if (!selected) return null;

  const changeLabel = (changeType: PendingSkillChangeType) =>
    changeType === 'update'
      ? t('settings.skills.changeUpdate')
      : changeType === 'delete'
        ? t('settings.skills.changeDelete')
        : t('settings.skills.changeNew');

  const sourceText =
    selected.source && selected.source !== 'local'
      ? selected.source
      : t('settings.skills.sourceLocal');

  return (
    <div className="space-y-4" data-testid="pending-skills-confirm">
      <div>
        <h4 className="text-sm font-medium text-ink">{t('settings.skills.pendingTitle')}</h4>
        <p className="text-xs text-mute mt-1">{hint ?? t('settings.skills.pendingHint')}</p>
      </div>

      {batchErrors.length > 0 && (
        <div className="rounded-md bg-danger/10 px-2 py-1.5 text-xs text-danger">
          <div className="font-medium">{t('settings.skills.syncErrors')}</div>
          <ul className="list-disc pl-4">
            {batchErrors.map((error, index) => (
              <li key={index}>{error}</li>
            ))}
          </ul>
        </div>
      )}

      {batchWarnings.length > 0 && (
        <div className="rounded-md bg-warning/10 px-2 py-1.5 text-xs text-warning">
          <div className="font-medium">{t('settings.skills.syncWarnings')}</div>
          <ul className="list-disc pl-4">
            {batchWarnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap gap-1">
        {items.map((item) => {
          const active = item.id === selected.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedId(item.id)}
              className={cn(
                'px-2 py-1 text-xs rounded-md border transition-colors',
                active
                  ? 'border-primary text-primary bg-primary/10'
                  : 'border-hairline text-mute hover:bg-surface-soft',
              )}
            >
              {item.name || t('settings.skills.unnamedSkill')} · {changeLabel(item.changeType)}
            </button>
          );
        })}
      </div>

      <div
        className="border border-hairline rounded-xl p-3 space-y-3"
        data-testid="pending-skill-detail"
      >
        <div className="space-y-1">
          <div className="text-sm font-medium text-ink">
            {selected.name || t('settings.skills.unnamedSkill')}
          </div>
          {selected.description && <div className="text-xs text-mute">{selected.description}</div>}
          <div className="flex flex-wrap gap-3 text-[11px] text-mute">
            <span>
              {t('settings.skills.sourceLabel')}: <span>{sourceText}</span>
            </span>
            <span>
              {t('settings.skills.changeType')}: <span>{changeLabel(selected.changeType)}</span>
            </span>
          </div>
        </div>

        {selected.validationErrors.length > 0 && (
          <div className="rounded-md bg-danger/10 px-2 py-1.5 text-xs text-danger">
            <div className="font-medium">{t('settings.skills.validationErrors')}</div>
            <ul className="list-disc pl-4">
              {selected.validationErrors.map((error, index) => (
                <li key={index}>{error}</li>
              ))}
            </ul>
          </div>
        )}

        {selected.validationWarnings.length > 0 && (
          <div className="rounded-md bg-warning/10 px-2 py-1.5 text-xs text-warning">
            <div className="font-medium">{t('settings.skills.validationWarnings')}</div>
            <ul className="list-disc pl-4">
              {selected.validationWarnings.map((warning, index) => (
                <li key={index}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <div className="text-xs font-medium text-ink mb-1">{t('settings.skills.preview')}</div>
          <pre className="text-xs text-ink whitespace-pre-wrap break-words rounded-md bg-surface-soft p-2 max-h-64 overflow-auto">
            {selected.prompt}
          </pre>
        </div>

        <div>
          <div className="text-xs font-medium text-ink mb-1">
            {t('settings.skills.resourceManifest')}
          </div>
          {selected.resourceManifest.length === 0 ? (
            <p className="text-xs text-mute">{t('settings.skills.noResources')}</p>
          ) : (
            <ul className="space-y-1">
              {selected.resourceManifest.map((resource) => (
                <li
                  key={resource.path}
                  className="flex flex-wrap items-center gap-2 text-xs text-ink"
                >
                  <span className="font-mono break-all">{resource.path}</span>
                  <span className="text-mute">{resource.size} B</span>
                  <span className="text-mute">
                    {resource.type === 'binary'
                      ? t('settings.skills.resourceTypeBinary')
                      : t('settings.skills.resourceTypeText')}
                  </span>
                  <span className="text-mute">
                    {resource.readable
                      ? t('settings.skills.resourceReadable')
                      : t('settings.skills.resourceUnreadable')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="text-xs text-mute">{t('settings.skills.scriptsNotice')}</p>

        {hasErrors && (
          <p className="text-xs text-danger">{t('settings.skills.errorsBlockImport')}</p>
        )}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || hasErrors}
          className="px-3 py-1.5 text-sm rounded-md bg-primary text-on-primary hover:bg-primary-active disabled:bg-hairline-soft disabled:text-ash disabled:cursor-not-allowed"
        >
          {confirmLabel ?? t('settings.skills.confirmImport')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="px-3 py-1.5 text-sm rounded-md border border-hairline text-mute hover:bg-surface-soft disabled:opacity-50"
        >
          {t('settings.skills.cancelImport')}
        </button>
      </div>
    </div>
  );
}

import { useI18n } from '../i18n/useI18n';

export interface SplitViewNoticeProps {
  /** i18n key；由 useSplitView 根据后台结果映射。 */
  messageKey: string;
  onDismiss: () => void;
}

/** 分屏结果提示条：说明失败/占用/不支持原因，不遮挡聊天输入。 */
export function SplitViewNotice({ messageKey, onDismiss }: SplitViewNoticeProps) {
  const { t } = useI18n();

  return (
    <div
      data-testid="split-view-notice"
      role="status"
      className="shrink-0 flex items-start gap-2 border-b border-hairline bg-accent-soft px-3 py-1.5 text-[11px] leading-relaxed text-ink"
    >
      <span className="flex-1">{t(messageKey)}</span>
      <button
        type="button"
        data-testid="split-view-notice-dismiss"
        onClick={onDismiss}
        aria-label={t('splitView.dismiss')}
        title={t('splitView.dismiss')}
        className="shrink-0 rounded px-1 text-mute hover:bg-surface-soft hover:text-ink"
      >
        ×
      </button>
    </div>
  );
}

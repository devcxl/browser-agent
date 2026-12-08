import { useEffect } from 'react';
import { useI18n } from '../i18n/useI18n';
import { asrErrorKey } from '@/shared/asr-error-messages';
import { useVoiceMode } from '@/voice/useVoiceMode';
import { isVoiceModeActive, type VoiceModeState } from '@/voice/state-machine';
import { cn } from '../utils';
import type { SensitivityLevel } from '@/shared/types/tool';

export interface VoiceModePanelProps {
  open: boolean;
  onClose: () => void;
  onTranscript: (text: string) => void;
  assistantText?: string;
  assistantSensitivity?: SensitivityLevel;
  agentStatus: string;
  language?: string;
}

const STATE_TEXT_KEY: Record<VoiceModeState, string> = {
  idle: 'voice.mode.idle',
  listening: 'voice.mode.listening',
  recognizing: 'voice.mode.recognizing',
  thinking: 'voice.mode.thinking',
  speaking: 'voice.mode.speaking',
  error: 'voice.mode.error',
};

/** 纯语音模式面板：侧栏与浮窗共用同一份状态机。 */
export function VoiceModePanel({
  open,
  onClose,
  onTranscript,
  assistantText,
  assistantSensitivity,
  agentStatus,
  language,
}: VoiceModePanelProps) {
  const { t } = useI18n();
  const voice = useVoiceMode({
    onTranscript,
    ...(assistantText ? { assistantText } : {}),
    ...(assistantSensitivity ? { assistantSensitivity } : {}),
    agentStatus,
    ...(language ? { language } : {}),
  });

  useEffect(() => {
    if (!open) voice.stop();
    // open 变化时关闭并释放麦克风；voice 引用稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const active = isVoiceModeActive(voice.state);
  const showInterrupt = voice.state === 'speaking';

  return (
    <section
      data-testid="voice-mode-panel"
      aria-label={t('voice.mode.title')}
      className="absolute bottom-20 right-3 z-40 w-72 rounded-xl border border-hairline bg-surface-card p-3 shadow-xl"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink">{t('voice.mode.title')}</span>
        <button
          type="button"
          data-testid="voice-mode-close"
          onClick={onClose}
          aria-label={t('common.close')}
          className="rounded px-1 text-mute hover:text-ink"
        >
          ×
        </button>
      </div>

      <p
        data-testid="voice-mode-state"
        className={cn('mt-1 text-xs', voice.state === 'error' ? 'text-danger' : 'text-mute')}
      >
        {t(STATE_TEXT_KEY[voice.state])}
        {voice.muted ? ` · ${t('voice.mode.muted')}` : ''}
      </p>

      <div
        data-testid="voice-mode-interim"
        className="mt-2 min-h-10 rounded-md bg-surface-soft px-2 py-1.5 text-xs text-ink"
      >
        {voice.interim || t('voice.mode.interimPlaceholder')}
      </div>

      {voice.errorCode && (
        <p data-testid="voice-mode-error" className="mt-1 text-xs text-danger">
          {t(asrErrorKey(voice.errorCode))}
        </p>
      )}

      <div className="mt-2 flex flex-wrap gap-1.5">
        {!active ? (
          <button
            type="button"
            data-testid="voice-mode-start"
            onClick={() => void voice.start()}
            className="rounded-md bg-primary px-2.5 py-1 text-xs text-white hover:opacity-90"
          >
            {t('voice.mode.start')}
          </button>
        ) : (
          <>
            <button
              type="button"
              data-testid="voice-mode-stop"
              onClick={() => voice.stop()}
              className="rounded-md border border-hairline px-2.5 py-1 text-xs text-mute hover:bg-surface-soft"
            >
              {t('voice.mode.stop')}
            </button>
            <button
              type="button"
              data-testid="voice-mode-mute"
              onClick={() => voice.toggleMute()}
              className="rounded-md border border-hairline px-2.5 py-1 text-xs text-mute hover:bg-surface-soft"
            >
              {voice.muted ? t('voice.mode.unmute') : t('voice.mode.mute')}
            </button>
          </>
        )}
        {showInterrupt && (
          <button
            type="button"
            data-testid="voice-mode-interrupt"
            onClick={() => voice.interrupt()}
            className="rounded-md border border-hairline px-2.5 py-1 text-xs text-mute hover:bg-surface-soft"
          >
            {t('voice.mode.interrupt')}
          </button>
        )}
        {voice.ttsAvailable && assistantText && (
          <button
            type="button"
            data-testid="voice-mode-speak-manual"
            onClick={() => voice.speakLast()}
            className="rounded-md border border-hairline px-2.5 py-1 text-xs text-mute hover:bg-surface-soft"
          >
            {t('voice.mode.readAloud')}
          </button>
        )}
      </div>

      <p className="mt-2 text-[10px] leading-relaxed text-mute">{t('voice.mode.hint')}</p>
    </section>
  );
}

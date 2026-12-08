import type { TtsEngine } from './tts';
import {
  isVoiceModeActive,
  transitionVoiceMode,
  type VoiceModeState,
} from './state-machine';

export interface VoiceAsrSession {
  stop(): void;
  cancel(): void;
}

export interface VoiceAsrHandlers {
  onInterim?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (error: unknown) => void;
  onEnd?: () => void;
}

export type VoiceAsrStarter = (handlers: VoiceAsrHandlers) => Promise<VoiceAsrSession>;

export interface VoiceModeControllerDeps {
  createSession: VoiceAsrStarter;
  tts?: TtsEngine;
  onTranscript: (text: string) => void;
  onStateChange?: (state: VoiceModeState) => void;
  onError?: (code: string, error?: unknown) => void;
  onInterimChange?: (text: string) => void;
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return 'unknown';
}

/** 一次语音会话：识别 → Agent → 朗读 → 继续监听。 */
export class VoiceModeController {
  private stateValue: VoiceModeState = 'idle';
  private session: VoiceAsrSession | null = null;
  private starting = false;
  private stopping = false;
  private mutedValue = false;
  private busy = false;
  private lastFinal = '';
  private interimValue = '';
  private lastReply = '';
  private readonly tts?: TtsEngine;

  constructor(private readonly deps: VoiceModeControllerDeps) {
    this.tts = deps.tts;
  }

  get state(): VoiceModeState {
    return this.stateValue;
  }

  get interim(): string {
    return this.interimValue;
  }

  get muted(): boolean {
    return this.mutedValue;
  }

  get active(): boolean {
    return isVoiceModeActive(this.stateValue);
  }

  private setState(next: VoiceModeState): void {
    if (next === this.stateValue) return;
    this.stateValue = next;
    this.deps.onStateChange?.(next);
  }

  private dispatch(event: Parameters<typeof transitionVoiceMode>[1]): void {
    const next = transitionVoiceMode(this.stateValue, event);
    if (next !== this.stateValue) this.setState(next);
  }

  async start(): Promise<void> {
    if (this.starting || this.active) return;
    this.starting = true;
    this.stopping = false;
    this.busy = false;
    this.lastFinal = '';
    this.setInterim('');
    this.dispatch('start');

    try {
      const session = await this.deps.createSession({
        onInterim: (text) => this.handleInterim(text),
        onFinal: (text) => this.handleFinal(text),
        onError: (error) => this.handleAsrError(error),
        onEnd: () => this.handleAsrEnd(),
      });
      if (!this.active) {
        // 等待授权期间用户已停止
        session.cancel();
        return;
      }
      this.session = session;
    } catch (error) {
      this.setState('error');
      this.deps.onError?.(errorCode(error), error);
    } finally {
      this.starting = false;
    }
  }

  private handleInterim(text: string): void {
    if (this.mutedValue || !this.active) return;
    this.setInterim(text);
    this.dispatch('interim');
  }

  private setInterim(text: string): void {
    this.interimValue = text;
    this.deps.onInterimChange?.(text);
  }

  private handleFinal(text: string): void {
    const trimmed = text.trim();
    if (
      this.mutedValue ||
      this.busy ||
      (this.stateValue !== 'listening' && this.stateValue !== 'recognizing') ||
      !trimmed
    ) {
      return;
    }
    if (trimmed === this.lastFinal) return;
    this.lastFinal = trimmed;
    this.busy = true;
    this.setInterim('');
    this.dispatch('final');
    this.deps.onTranscript(trimmed);
  }

  private handleAsrError(error: unknown): void {
    if (!this.active) return;
    this.setState('error');
    this.deps.onError?.(errorCode(error), error);
    void this.cancelSession();
  }

  private handleAsrEnd(): void {
    if (this.stopping || this.busy) return;
    if (this.stateValue !== 'listening' && this.stateValue !== 'recognizing') return;
    this.setState('error');
    this.deps.onError?.('disconnected');
  }

  private async cancelSession(): Promise<void> {
    const session = this.session;
    this.session = null;
    this.stopping = true;
    try {
      session?.cancel();
    } finally {
      this.stopping = false;
    }
  }

  /** 朗读期间释放麦克风，避免 TTS 被识别为下一句。 */
  private pauseSession(): void {
    const session = this.session;
    this.session = null;
    if (!session) return;
    this.stopping = true;
    try {
      session.stop();
    } finally {
      this.stopping = false;
    }
  }

  private async resumeListening(): Promise<void> {
    if (this.mutedValue || this.stateValue !== 'listening' || this.session) return;
    try {
      const session = await this.deps.createSession({
        onInterim: (text) => this.handleInterim(text),
        onFinal: (text) => this.handleFinal(text),
        onError: (error) => this.handleAsrError(error),
        onEnd: () => this.handleAsrEnd(),
      });
      if (this.mutedValue || this.stateValue !== 'listening') {
        session.cancel();
        return;
      }
      this.session = session;
    } catch (error) {
      this.setState('error');
      this.deps.onError?.(errorCode(error), error);
    }
  }

  /**
   * Agent 回合结束：有回复则进入朗读；没有回复或不允许自动朗读时回到监听。
   * 返回是否实际开始朗读。
   */
  notifyAgentIdle(reply?: string, options: { autoSpeak?: boolean } = {}): boolean {
    if (this.stateValue !== 'thinking') return false;
    this.busy = false;
    const text = (reply ?? '').trim();
    this.lastReply = text;
    const autoSpeak = options.autoSpeak ?? true;
    if (!text || !autoSpeak || !this.tts) {
      this.dispatch('speak-end');
      return false;
    }

    this.dispatch('agent-idle');
    this.pauseSession();
    this.tts.speak(text, {
      onEnd: () => this.finishSpeaking(),
      onError: (error) => {
        this.deps.onError?.('tts', error);
        this.finishSpeaking();
      },
    });
    return true;
  }

  /** 手动朗读最近一次回复（敏感内容不自动外放）。 */
  speakLastReply(): boolean {
    const text = this.lastReply.trim();
    if (!text || !this.tts) return false;
    this.dispatch('agent-idle');
    this.pauseSession();
    this.tts.speak(text, {
      onEnd: () => this.finishSpeaking(),
      onError: (error) => {
        this.deps.onError?.('tts', error);
        this.finishSpeaking();
      },
    });
    return true;
  }

  private finishSpeaking(): void {
    if (this.stateValue !== 'speaking') return;
    this.busy = false;
    this.dispatch('speak-end');
    void this.resumeListening();
  }

  interrupt(): void {
    this.tts?.cancel();
    if (this.stateValue === 'speaking') {
      this.busy = false;
      this.dispatch('interrupt');
      void this.resumeListening();
    }
  }

  toggleMute(): boolean {
    if (this.mutedValue) {
      this.mutedValue = false;
      void this.start();
      return false;
    }
    this.mutedValue = true;
    this.tts?.cancel();
    this.setState('idle');
    void this.cancelSession();
    this.setInterim('');
    return true;
  }

  stop(): void {
    this.mutedValue = false;
    this.busy = false;
    this.tts?.cancel();
    this.setState('idle');
    void this.cancelSession();
    this.setInterim('');
  }
}

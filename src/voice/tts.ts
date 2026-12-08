import type { SensitivityLevel } from '@/shared/types/tool';

/** 语音朗读：浏览器 SpeechSynthesis，便于测试注入。 */

export interface TtsSpeakOptions {
  lang?: string;
  rate?: number;
  onEnd?: () => void;
  onError?: (error: Error) => void;
}

export interface TtsEngine {
  speak(text: string, options?: TtsSpeakOptions): void;
  cancel(): void;
  readonly speaking: boolean;
}

interface SpeechSynthesisLike {
  speak(utterance: unknown): void;
  cancel(): void;
  speaking: boolean;
}

interface UtteranceLike {
  text: string;
  lang: string;
  rate: number;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

export type UtteranceFactory = (text: string) => UtteranceLike;

export interface BrowserTtsDeps {
  synthesis?: SpeechSynthesisLike;
  createUtterance?: UtteranceFactory;
  lang?: string;
  rate?: number;
}

function defaultUtterance(text: string): UtteranceLike {
  const Ctor = (globalThis as unknown as { SpeechSynthesisUtterance?: new (text: string) => UtteranceLike })
    .SpeechSynthesisUtterance;
  if (!Ctor) throw new Error('当前环境不支持语音朗读');
  return new Ctor(text);
}

function defaultSynthesis(): SpeechSynthesisLike | undefined {
  return (globalThis as unknown as { speechSynthesis?: SpeechSynthesisLike }).speechSynthesis;
}

const MAX_SPEAK_CHARS = 4_000;

export class BrowserTts implements TtsEngine {
  private readonly synthesis: SpeechSynthesisLike;
  private readonly createUtterance: UtteranceFactory;
  private readonly lang: string;
  private readonly rate: number;
  private active = false;

  constructor(deps: BrowserTtsDeps = {}) {
    const synthesis = deps.synthesis ?? defaultSynthesis();
    if (!synthesis) throw new Error('当前环境不支持语音朗读');
    this.synthesis = synthesis;
    this.createUtterance = deps.createUtterance ?? defaultUtterance;
    this.lang = deps.lang ?? 'zh-CN';
    this.rate = deps.rate ?? 1;
  }

  get speaking(): boolean {
    return this.active || this.synthesis.speaking;
  }

  speak(text: string, options: TtsSpeakOptions = {}): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.cancel();

    const utterance = this.createUtterance(trimmed.slice(0, MAX_SPEAK_CHARS));
    utterance.lang = options.lang ?? this.lang;
    utterance.rate = options.rate ?? this.rate;
    this.active = true;
    utterance.onend = () => {
      this.active = false;
      options.onEnd?.();
    };
    utterance.onerror = (event) => {
      this.active = false;
      options.onError?.(new Error(event.error ?? '语音朗读失败'));
    };
    this.synthesis.speak(utterance);
  }

  cancel(): void {
    this.active = false;
    try {
      this.synthesis.cancel();
    } catch {
      // 不支持 cancel 时忽略
    }
  }
}

/**
 * 是否自动朗读：sensitive/critical 只显示文本，由用户手动点「朗读」。
 * 复用统一策略的会话敏感级，不单独发明敏感判定。
 */
export function shouldAutoSpeak(sensitivity: SensitivityLevel | undefined): boolean {
  return sensitivity !== 'sensitive' && sensitivity !== 'critical';
}

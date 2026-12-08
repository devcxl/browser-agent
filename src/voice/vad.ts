/** 本地能量 VAD：只根据音频帧能量判断开口/静音，不上传音频。 */

export interface VadOptions {
  /** RMS 阈值，默认 0.02（安静环境下的轻声也高于此值） */
  speechThreshold?: number;
  /** 连续静音多久判句尾，默认 700ms */
  silenceMs?: number;
  /** 最短语音时长，低于此值视为噪声，默认 180ms */
  minSpeechMs?: number;
}

export type VadEvent = 'speech-start' | 'speech-end';

export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index] ?? 0;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}

export class VoiceActivityDetector {
  private readonly threshold: number;
  private readonly silenceMs: number;
  private readonly minSpeechMs: number;
  private speaking = false;
  private speechStartedAt = 0;
  private silentSince: number | null = null;

  constructor(options: VadOptions = {}) {
    this.threshold = options.speechThreshold ?? 0.02;
    this.silenceMs = options.silenceMs ?? 700;
    this.minSpeechMs = options.minSpeechMs ?? 180;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  /** 输入一帧 [-1,1] 音频，返回需要通知的状态变化。 */
  push(samples: Float32Array, timestampMs: number): VadEvent[] {
    const energy = rms(samples);
    if (energy >= this.threshold) {
      this.silentSince = null;
      if (!this.speaking) {
        this.speaking = true;
        this.speechStartedAt = timestampMs;
        return ['speech-start'];
      }
      return [];
    }

    if (!this.speaking) return [];
    if (this.silentSince === null) {
      this.silentSince = timestampMs;
      return [];
    }
    if (timestampMs - this.silentSince < this.silenceMs) return [];

    const duration = timestampMs - this.speechStartedAt;
    this.speaking = false;
    this.silentSince = null;
    // 太短的“语音”是噪声，不触发句尾
    return duration >= this.minSpeechMs ? ['speech-end'] : [];
  }

  reset(): void {
    this.speaking = false;
    this.speechStartedAt = 0;
    this.silentSince = null;
  }
}

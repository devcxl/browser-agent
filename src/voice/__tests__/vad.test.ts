import { describe, it, expect } from 'vitest';
import { VoiceActivityDetector, rms } from '../vad';

function frame(amplitude: number, length = 512): Float32Array {
  return new Float32Array(length).fill(amplitude);
}

describe('rms', () => {
  it('静音为 0，满幅为 1', () => {
    expect(rms(new Float32Array(128))).toBe(0);
    expect(rms(frame(1))).toBe(1);
    expect(rms(new Float32Array(0))).toBe(0);
  });
});

describe('VoiceActivityDetector', () => {
  it('检测开口与静音句尾', () => {
    const vad = new VoiceActivityDetector({ silenceMs: 700, minSpeechMs: 180 });
    expect(vad.push(frame(0.5), 0)).toEqual(['speech-start']);
    expect(vad.push(frame(0.5), 300)).toEqual([]);
    expect(vad.push(frame(0), 400)).toEqual([]);
    expect(vad.push(frame(0), 900)).toEqual([]);
    expect(vad.push(frame(0), 1_100)).toEqual(['speech-end']);
  });

  it('低于阈值的噪声不触发开口', () => {
    const vad = new VoiceActivityDetector({ speechThreshold: 0.1 });
    expect(vad.push(frame(0.01), 0)).toEqual([]);
    expect(vad.isSpeaking).toBe(false);
  });

  it('过短的脉冲视为噪声，不触发句尾', () => {
    const vad = new VoiceActivityDetector({ silenceMs: 100, minSpeechMs: 500 });
    expect(vad.push(frame(0.5), 0)).toEqual(['speech-start']);
    expect(vad.push(frame(0), 200)).toEqual([]);
    expect(vad.push(frame(0), 400)).toEqual([]);
    expect(vad.isSpeaking).toBe(false);
  });

  it('reset 清空状态', () => {
    const vad = new VoiceActivityDetector();
    vad.push(frame(0.5), 0);
    vad.reset();
    expect(vad.isSpeaking).toBe(false);
    expect(vad.push(frame(0.5), 10)).toEqual(['speech-start']);
  });
});

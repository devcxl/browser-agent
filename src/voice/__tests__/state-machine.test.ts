import { describe, it, expect } from 'vitest';
import { isVoiceModeActive, transitionVoiceMode, type VoiceModeState } from '../state-machine';

describe('transitionVoiceMode', () => {
  it('正常一轮：监听 → 识别 → 思考 → 朗读 → 监听', () => {
    let state: VoiceModeState = 'idle';
    for (const event of [
      'start',
      'speech-start',
      'interim',
      'final',
      'agent-idle',
      'speak-end',
    ] as const) {
      state = transitionVoiceMode(state, event);
    }
    expect(state).toBe('listening');
  });

  it('停止/错误/重置', () => {
    expect(transitionVoiceMode('listening', 'stop')).toBe('idle');
    expect(transitionVoiceMode('thinking', 'error')).toBe('error');
    expect(transitionVoiceMode('error', 'reset')).toBe('listening');
  });

  it('无回复时思考直接回到监听', () => {
    expect(transitionVoiceMode('thinking', 'speak-end')).toBe('listening');
  });

  it('朗读中打断回到监听，其他状态忽略', () => {
    expect(transitionVoiceMode('speaking', 'interrupt')).toBe('listening');
    expect(transitionVoiceMode('listening', 'interrupt')).toBe('listening');
  });

  it('非活动状态不被 interim/final 改变', () => {
    expect(transitionVoiceMode('idle', 'interim')).toBe('idle');
    expect(transitionVoiceMode('idle', 'final')).toBe('idle');
    expect(transitionVoiceMode('error', 'speech-start')).toBe('error');
    expect(transitionVoiceMode('speaking', 'final')).toBe('speaking');
  });

  it('活动状态集合', () => {
    expect(isVoiceModeActive('listening')).toBe(true);
    expect(isVoiceModeActive('thinking')).toBe(true);
    expect(isVoiceModeActive('speaking')).toBe(true);
    expect(isVoiceModeActive('idle')).toBe(false);
    expect(isVoiceModeActive('error')).toBe(false);
  });
});

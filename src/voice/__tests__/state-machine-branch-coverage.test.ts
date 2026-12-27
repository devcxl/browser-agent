import { describe, it, expect } from 'vitest';
import { transitionVoiceMode, type VoiceModeEvent, type VoiceModeState } from '../state-machine';

const STATES: VoiceModeState[] = [
  'idle',
  'listening',
  'recognizing',
  'thinking',
  'speaking',
  'error',
];

const EVENTS: VoiceModeEvent[] = [
  'start',
  'speech-start',
  'interim',
  'final',
  'agent-start',
  'agent-idle',
  'speak-start',
  'speak-end',
  'interrupt',
  'stop',
  'error',
  'reset',
];

describe('transitionVoiceMode 全分支', () => {
  it('speak-start 仅在 speaking 保持 speaking，其他状态不变', () => {
    expect(transitionVoiceMode('speaking', 'speak-start')).toBe('speaking');
    expect(transitionVoiceMode('listening', 'speak-start')).toBe('listening');
    expect(transitionVoiceMode('thinking', 'speak-start')).toBe('thinking');
  });

  it('agent-start 在 listening/recognizing/thinking 进入 thinking，其他状态不变', () => {
    expect(transitionVoiceMode('listening', 'agent-start')).toBe('thinking');
    expect(transitionVoiceMode('recognizing', 'agent-start')).toBe('thinking');
    expect(transitionVoiceMode('thinking', 'agent-start')).toBe('thinking');
    expect(transitionVoiceMode('idle', 'agent-start')).toBe('idle');
    expect(transitionVoiceMode('speaking', 'agent-start')).toBe('speaking');
    expect(transitionVoiceMode('error', 'agent-start')).toBe('error');
  });

  it('interim 从 listening 进入 recognizing，其他状态不变', () => {
    expect(transitionVoiceMode('listening', 'interim')).toBe('recognizing');
    expect(transitionVoiceMode('recognizing', 'interim')).toBe('recognizing');
    expect(transitionVoiceMode('thinking', 'interim')).toBe('thinking');
  });

  it('final 从 listening/recognizing/thinking 进入 thinking，其他状态不变', () => {
    expect(transitionVoiceMode('listening', 'final')).toBe('thinking');
    expect(transitionVoiceMode('recognizing', 'final')).toBe('thinking');
    expect(transitionVoiceMode('thinking', 'final')).toBe('thinking');
    expect(transitionVoiceMode('speaking', 'final')).toBe('speaking');
  });

  it('agent-idle 仅从 thinking 进入 speaking', () => {
    expect(transitionVoiceMode('thinking', 'agent-idle')).toBe('speaking');
    expect(transitionVoiceMode('listening', 'agent-idle')).toBe('listening');
    expect(transitionVoiceMode('error', 'agent-idle')).toBe('error');
  });

  it('speak-end 与 interrupt 从 speaking/thinking 回到 listening，其他状态不变', () => {
    expect(transitionVoiceMode('speaking', 'speak-end')).toBe('listening');
    expect(transitionVoiceMode('thinking', 'speak-end')).toBe('listening');
    expect(transitionVoiceMode('listening', 'speak-end')).toBe('listening');
    expect(transitionVoiceMode('speaking', 'interrupt')).toBe('listening');
    expect(transitionVoiceMode('thinking', 'interrupt')).toBe('listening');
    expect(transitionVoiceMode('idle', 'interrupt')).toBe('idle');
  });

  it('speech-start 仅从 listening 进入 recognizing', () => {
    expect(transitionVoiceMode('listening', 'speech-start')).toBe('recognizing');
    expect(transitionVoiceMode('recognizing', 'speech-start')).toBe('recognizing');
    expect(transitionVoiceMode('speaking', 'speech-start')).toBe('speaking');
  });

  it('遍历全部状态与事件组合并覆盖未知事件默认分支', () => {
    for (const state of STATES) {
      for (const event of EVENTS) {
        expect(STATES).toContain(transitionVoiceMode(state, event));
      }
      expect(transitionVoiceMode(state, 'unknown-event' as VoiceModeEvent)).toBe(state);
    }
    for (const state of STATES) {
      expect(transitionVoiceMode(state, 'start')).toBe('listening');
      expect(transitionVoiceMode(state, 'reset')).toBe('listening');
      expect(transitionVoiceMode(state, 'stop')).toBe('idle');
      expect(transitionVoiceMode(state, 'error')).toBe('error');
    }
  });
});

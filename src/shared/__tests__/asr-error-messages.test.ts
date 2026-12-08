import { describe, it, expect } from 'vitest';
import { asrErrorKey } from '../asr-error-messages';

describe('asrErrorKey', () => {
  it('映射浏览器识别错误', () => {
    expect(asrErrorKey('not-allowed')).toBe('asr.errors.notAllowed');
    expect(asrErrorKey('service-not-allowed')).toBe('asr.errors.serviceNotAllowed');
    expect(asrErrorKey('no-speech')).toBe('asr.errors.noSpeech');
    expect(asrErrorKey('audio-capture')).toBe('asr.errors.audioCapture');
    expect(asrErrorKey('language-not-supported')).toBe('asr.errors.languageNotSupported');
    expect(asrErrorKey('language-pack-required')).toBe('asr.errors.languagePackRequired');
  });

  it('映射文件/流式/桥接错误', () => {
    expect(asrErrorKey('missing-key')).toBe('asr.errors.missingKey');
    expect(asrErrorKey('audio-too-large')).toBe('asr.errors.audioTooLarge');
    expect(asrErrorKey('rate-limit')).toBe('asr.errors.rateLimit');
    expect(asrErrorKey('missing-bridge')).toBe('asr.errors.missingBridge');
    expect(asrErrorKey('connection-failed')).toBe('asr.errors.connectionFailed');
    expect(asrErrorKey('unauthorized')).toBe('asr.errors.unauthorized');
  });

  it('取消与未知错误', () => {
    expect(asrErrorKey('aborted')).toBe('asr.errors.canceled');
    expect(asrErrorKey('canceled')).toBe('asr.errors.canceled');
    expect(asrErrorKey('start-failed')).toBe('asr.errors.unknown');
    expect(asrErrorKey(undefined)).toBe('asr.errors.unknown');
    expect(asrErrorKey('whatever')).toBe('asr.errors.unknown');
  });

  it.each([
    ['network', 'asr.errors.network'],
    ['no-speech', 'asr.errors.noSpeech'],
    ['audio-capture', 'asr.errors.audioCapture'],
    ['language-not-supported', 'asr.errors.languageNotSupported'],
    ['language-pack-required', 'asr.errors.languagePackRequired'],
    ['unsupported', 'asr.errors.unsupported'],
    ['webrtc-unsupported', 'asr.errors.unsupported'],
    ['audio-too-long', 'asr.errors.audioTooLong'],
    ['format', 'asr.errors.format'],
    ['upload-timeout', 'asr.errors.uploadTimeout'],
    ['unavailable', 'asr.errors.unavailable'],
    ['invalid-response', 'asr.errors.invalidResponse'],
    ['invalid-bridge', 'asr.errors.invalidBridge'],
    ['http', 'asr.errors.unknown'],
    ['server', 'asr.errors.unknown'],
    ['unknown', 'asr.errors.unknown'],
  ])('映射 %s', (code, key) => {
    expect(asrErrorKey(code)).toBe(key);
  });
});

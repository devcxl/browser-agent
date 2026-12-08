import { describe, it, expect } from 'vitest';
import type { AsrSettings } from '@/shared/types/asr';
import { planVoiceInput } from '../engine-selection';

function settings(overrides: Partial<AsrSettings> = {}): AsrSettings {
  return {
    defaultEngine: 'browser',
    providers: [],
    ...overrides,
  };
}

const providerSettings = (overrides: Partial<AsrSettings> = {}) =>
  settings({
    defaultEngine: 'provider',
    providers: [{ id: 'p1', name: 'Provider', kind: 'file', type: 'openai-compatible' }],
    providerId: 'p1',
    ...overrides,
  });

describe('planVoiceInput', () => {
  it('默认引擎且本机语言包可用时强制本机', () => {
    expect(
      planVoiceInput({
        settings: settings(),
        supported: true,
        localAvailability: 'available',
      }),
    ).toEqual({ kind: 'browser', processLocally: true });
  });

  it('语言包缺失时要求用户显式选择，并带上可用 Provider', () => {
    expect(
      planVoiceInput({
        settings: providerSettings({ defaultEngine: 'browser' }),
        supported: true,
        localAvailability: 'downloadable',
      }),
    ).toEqual({
      kind: 'choice',
      reason: 'language-pack-required',
      availability: 'downloadable',
      providerId: 'p1',
    });
  });

  it('浏览器不可用且未同意在线时要求选择', () => {
    expect(
      planVoiceInput({
        settings: settings(),
        supported: true,
        localAvailability: 'unavailable',
      }),
    ).toEqual({
      kind: 'choice',
      reason: 'browser-unavailable',
      availability: 'unavailable',
    });
  });

  it('已记录在线同意时，语言包不可用才回退在线', () => {
    expect(
      planVoiceInput({
        settings: settings({ browserOnlineConsent: true }),
        supported: true,
        localAvailability: 'unavailable',
      }),
    ).toEqual({ kind: 'browser-online', processLocally: false });

    expect(
      planVoiceInput({
        settings: settings({ browserOnlineConsent: true }),
        supported: true,
        localAvailability: 'available',
      }),
    ).toEqual({ kind: 'browser', processLocally: true });
  });

  it('浏览器完全不支持时返回 unsupported', () => {
    expect(
      planVoiceInput({
        settings: settings(),
        supported: false,
        localAvailability: 'unavailable',
      }),
    ).toEqual({ kind: 'none', reason: 'unsupported' });
  });

  it('手动 Provider 模式优先使用指定 Provider', () => {
    expect(
      planVoiceInput({
        settings: providerSettings(),
        supported: false,
        localAvailability: 'unavailable',
      }),
    ).toEqual({ kind: 'provider', providerId: 'p1' });
  });

  it('手动 Provider 模式缺少 Provider 时返回 no-provider', () => {
    expect(
      planVoiceInput({
        settings: settings({ defaultEngine: 'provider' }),
        supported: true,
        localAvailability: 'available',
      }),
    ).toEqual({ kind: 'none', reason: 'no-provider' });
  });

  it('providerId 失效时回退到第一个 Provider', () => {
    expect(
      planVoiceInput({
        settings: providerSettings({ providerId: 'missing' }),
        supported: true,
        localAvailability: 'available',
      }),
    ).toEqual({ kind: 'provider', providerId: 'p1' });
  });

  it('浏览器不支持但已同意在线时仍可在线', () => {
    expect(
      planVoiceInput({
        settings: settings({ browserOnlineConsent: true }),
        supported: false,
        localAvailability: 'unavailable',
      }),
    ).toEqual({ kind: 'browser-online', processLocally: false });
  });
});

import { describe, it, expect } from 'vitest';
import type { ProviderConfig } from '@/shared/types/llm';
import { normalizeProviderConfig } from '../provider-config';

function provider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p1',
    name: 'P',
    apiKey: 'k',
    isLocal: false,
    endpoint: 'https://api.example.com/v1',
    ...overrides,
  };
}

describe('normalizeProviderConfig', () => {
  it('保留显式 isLocal', () => {
    expect(normalizeProviderConfig(provider({ isLocal: true })).isLocal).toBe(true);
    expect(normalizeProviderConfig(provider({ isLocal: false })).isLocal).toBe(false);
  });

  it('旧 trusted 字段不再参与运行时判断', () => {
    const legacy = {
      id: 'p1',
      name: 'P',
      apiKey: 'k',
      endpoint: 'https://api.example.com/v1',
      isLocalTrusted: true,
      legacyLocalTrusted: true,
    } as unknown as ProviderConfig;

    expect(normalizeProviderConfig(legacy).isLocal).toBe(false);
  });

  it('显式 isLocal 优先于端点推断', () => {
    const normalized = normalizeProviderConfig(
      provider({ isLocal: true, api: 'https://api.example.com/v1' }),
    );
    expect(normalized.isLocal).toBe(true);
  });

  it('缺少端点按远程处理', () => {
    const normalized = normalizeProviderConfig(provider({ endpoint: undefined, api: undefined }));
    expect(normalized.isLocal).toBe(false);
  });
});

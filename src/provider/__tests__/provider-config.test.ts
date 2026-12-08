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

  it('旧 trusted + 远程端点 → isLocal=false 且保留一次性迁移提示', () => {
    const legacy = {
      id: 'p1',
      name: 'P',
      apiKey: 'k',
      endpoint: 'https://api.example.com/v1',
      isLocalTrusted: true,
    } as unknown as ProviderConfig;

    const normalized = normalizeProviderConfig(legacy);
    expect(normalized.isLocal).toBe(false);
    expect(normalized.legacyLocalTrusted).toBe(true);
  });

  it('旧 trusted + 本地端点 → isLocal=true，不保留迁移提示', () => {
    const legacy = {
      id: 'p1',
      name: 'P',
      apiKey: 'k',
      endpoint: 'http://127.0.0.1:11434/v1',
      isLocalTrusted: true,
    } as unknown as ProviderConfig;

    const normalized = normalizeProviderConfig(legacy);
    expect(normalized.isLocal).toBe(true);
    expect(normalized.legacyLocalTrusted).toBeUndefined();
  });

  it('旧 trusted=false + 本地端点 → isLocal=true', () => {
    const legacy = {
      id: 'p1',
      name: 'P',
      apiKey: 'k',
      endpoint: 'http://localhost:11434/v1',
      isLocalTrusted: false,
    } as unknown as ProviderConfig;

    const normalized = normalizeProviderConfig(legacy);
    expect(normalized.isLocal).toBe(true);
    expect(normalized.legacyLocalTrusted).toBeUndefined();
  });

  it('显式 isLocal 优先于旧 trusted 的端点推断', () => {
    const normalized = normalizeProviderConfig(
      provider({ isLocal: true, isLocalTrusted: true, endpoint: 'https://api.example.com/v1' }),
    );
    expect(normalized.isLocal).toBe(true);
    expect(normalized.legacyLocalTrusted).toBeUndefined();
  });

  it('缺少端点按远程处理', () => {
    const normalized = normalizeProviderConfig(provider({ endpoint: undefined, api: undefined }));
    expect(normalized.isLocal).toBe(false);
  });
});

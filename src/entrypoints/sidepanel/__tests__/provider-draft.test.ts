import { describe, expect, it } from 'vitest';
import type { ProviderConfig } from '@/shared/types';
import { prepareProviderForSave, validateProviderDraft } from '../provider-draft';

function provider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p1',
    name: 'Local Gateway',
    api: 'http://localhost:8000/v1',
    apiKey: 'sk-test',
    models: {
      'qwen3-32b': {
        id: 'qwen3-32b',
        name: 'Qwen3 32B',
        limit: { context: 32768, output: 8192 },
        defaults: { maxOutputTokens: 2048 },
      },
    },
    defaultModelId: 'qwen3-32b',
    isLocal: true,
    ...overrides,
  };
}

describe('validateProviderDraft', () => {
  it('名称、端点与模型组都有效时通过', () => {
    expect(validateProviderDraft(provider())).toBeNull();
  });

  it('拒绝缺少名称或无效端点，避免覆盖有效配置', () => {
    expect(validateProviderDraft(provider({ name: '  ' }))).toBe('name');
    expect(validateProviderDraft(provider({ api: 'ftp://example.com/v1' }))).toBe('endpoint');
    expect(validateProviderDraft(provider({ api: 'example.com/v1' }))).toBe('endpoint');
  });

  it('要求模型组完整且 id 不重复', () => {
    expect(validateProviderDraft(provider({ models: {} }))).toBe('no-model');
    expect(
      validateProviderDraft(
        provider({
          models: {
            a: { id: '', name: '', limit: { context: 1, output: 0 } },
          },
        }),
      ),
    ).toBe('invalid-model');
    expect(
      validateProviderDraft(
        provider({
          models: {
            a: {
              id: 'same',
              name: 'A',
              limit: { context: 1024, output: 512 },
            },
            b: {
              id: 'same',
              name: 'B',
              limit: { context: 1024, output: 512 },
            },
          },
        }),
      ),
    ).toBe('duplicate-model');
  });
});

describe('prepareProviderForSave', () => {
  it('统一端点、模型索引与默认模型，并保留自定义路径', () => {
    const prepared = prepareProviderForSave(
      provider({
        name: '  Local Gateway  ',
        api: ' http://localhost:8000/v1/custom ',
        models: {
          key: { id: 'qwen3-32b', name: 'Qwen3 32B', limit: { context: 32768, output: 8192 } },
        },
        defaultModelId: 'missing',
      }),
    );

    expect(prepared.name).toBe('Local Gateway');
    expect(prepared.api).toBe('http://localhost:8000/v1/custom');
    expect(prepared.endpoint).toBe('http://localhost:8000/v1/custom');
    expect(prepared.models).toHaveProperty('qwen3-32b');
    expect(prepared.defaultModelId).toBe('qwen3-32b');
  });
});

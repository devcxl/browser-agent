import { describe, it, expect } from 'vitest';
import {
  asrProviderKind,
  migrateLegacyAsrSettings,
  normalizeAsrSettings,
  validateAsrProvider,
  type LegacyChatProvider,
} from '../asr-settings';

function chatProvider(overrides: Partial<LegacyChatProvider> = {}): LegacyChatProvider {
  return {
    id: 'p1',
    name: 'Chat',
    apiKey: 'sk-chat',
    ...overrides,
  };
}

describe('normalizeAsrSettings', () => {
  it('无值返回默认设置', () => {
    expect(normalizeAsrSettings(undefined)).toEqual({
      defaultEngine: 'browser',
      providers: [],
    });
  });

  it('保留合法 Provider 并派生 kind', () => {
    const result = normalizeAsrSettings({
      defaultEngine: 'provider',
      providers: [
        {
          id: 'a1',
          name: 'A',
          type: 'openai-compatible',
          endpoint: 'https://api.test/v1',
          apiKey: 'k',
          model: 'whisper-1',
          timeoutMs: 5000,
        },
        { id: 'a2', name: 'B', type: 'openai-realtime', model: 'gpt-live-transcribe' },
      ],
    });

    expect(result.defaultEngine).toBe('provider');
    expect(result.providerId).toBe('a1');
    expect(result.providers).toEqual([
      expect.objectContaining({
        id: 'a1',
        kind: 'file',
        type: 'openai-compatible',
        endpoint: 'https://api.test/v1',
        apiKey: 'k',
        model: 'whisper-1',
        timeoutMs: 5000,
      }),
      expect.objectContaining({ id: 'a2', kind: 'streaming', type: 'openai-realtime' }),
    ]);
  });

  it('providers 不是数组时安全归一化', () => {
    expect(normalizeAsrSettings({ providers: 'not-an-array' })).toEqual({
      defaultEngine: 'browser',
      providers: [],
    });
  });

  it('缺少 id/name 或 timeout 非法的 Provider 被丢弃/清理', () => {
    const result = normalizeAsrSettings({
      providers: [
        { name: 'A', type: 'deepseek' },
        { id: 'a2', type: 'deepseek' },
        { id: 'a3', name: 'C', type: 'deepseek', timeoutMs: -1 },
      ],
    });

    expect(result.providers).toEqual([{ id: 'a3', name: 'C', kind: 'file', type: 'deepseek' }]);
  });

  it('丢弃未知类型与重复 id', () => {
    const result = normalizeAsrSettings({
      providers: [
        { id: 'a1', name: 'A', type: 'unknown' },
        { id: 'a2', name: 'B', type: 'deepseek' },
        { id: 'a2', name: 'B2', type: 'deepseek' },
        null,
        'x',
      ],
    });

    expect(result.providers).toHaveLength(1);
    expect(result.providers[0]).toMatchObject({ id: 'a2', type: 'deepseek', kind: 'file' });
  });

  it('provider 模式下无效 providerId 回退到首个 Provider', () => {
    const result = normalizeAsrSettings({
      defaultEngine: 'provider',
      providerId: 'missing',
      providers: [{ id: 'a1', name: 'A', type: 'deepseek' }],
    });
    expect(result.providerId).toBe('a1');
    expect(result.defaultEngine).toBe('provider');
  });

  it('没有 Provider 时 provider 模式回退到 browser', () => {
    const result = normalizeAsrSettings({ defaultEngine: 'provider', providerId: 'missing' });
    expect(result.defaultEngine).toBe('browser');
    expect(result.providerId).toBeUndefined();
  });

  it('browser 模式保留已选中的 Provider', () => {
    const result = normalizeAsrSettings({
      defaultEngine: 'browser',
      providerId: 'a1',
      providers: [{ id: 'a1', name: 'A', type: 'deepseek' }],
    });
    expect(result.defaultEngine).toBe('browser');
    expect(result.providerId).toBe('a1');
  });

  it('保留同意与迁移标记', () => {
    const result = normalizeAsrSettings({ browserOnlineConsent: true, legacyMigrated: true });
    expect(result.browserOnlineConsent).toBe(true);
    expect(result.legacyMigrated).toBe(true);
  });
});

describe('migrateLegacyAsrSettings', () => {
  it('从聊天 Provider 的 sttModel 迁移并默认使用 Provider', () => {
    const result = migrateLegacyAsrSettings(
      [
        chatProvider({
          sttModel: 'whisper-1',
          api: 'https://api.test/v1',
          timeoutMs: 9000,
        }),
      ],
      undefined,
    );

    expect(result.defaultEngine).toBe('provider');
    expect(result.legacyMigrated).toBe(true);
    expect(result.providers).toEqual([
      expect.objectContaining({
        id: 'legacy-p1',
        name: 'Chat · whisper-1',
        kind: 'file',
        type: 'openai-compatible',
        endpoint: 'https://api.test/v1',
        apiKey: 'sk-chat',
        model: 'whisper-1',
        timeoutMs: 9000,
        legacyProviderId: 'p1',
      }),
    ]);
    expect(result.providerId).toBe('legacy-p1');
  });

  it('迁移回退到 endpoint，并允许缺少 key/timeout', () => {
    const result = migrateLegacyAsrSettings(
      [
        chatProvider({
          sttModel: 'whisper-1',
          endpoint: 'https://api.test/v1',
          apiKey: '',
        }),
      ],
      undefined,
    );

    expect(result.providers[0]).toMatchObject({
      endpoint: 'https://api.test/v1',
      model: 'whisper-1',
    });
    expect(result.providers[0]).not.toHaveProperty('apiKey');
    expect(result.providers[0]).not.toHaveProperty('timeoutMs');
  });

  it('已有 ASR Provider 时不迁移，只标记完成', () => {
    const stored = {
      defaultEngine: 'browser',
      providers: [{ id: 'a1', name: 'A', type: 'openai-compatible', model: 'm' }],
    };

    const result = migrateLegacyAsrSettings([chatProvider({ sttModel: 'whisper-1' })], stored);

    expect(result.providers).toHaveLength(1);
    expect(result.providers[0]!.id).toBe('a1');
    expect(result.defaultEngine).toBe('browser');
    expect(result.legacyMigrated).toBe(true);
  });

  it('已迁移过后不再自动恢复被删除的 Provider', () => {
    const result = migrateLegacyAsrSettings([chatProvider({ sttModel: 'whisper-1' })], {
      defaultEngine: 'browser',
      providers: [],
      legacyMigrated: true,
    });
    expect(result.providers).toEqual([]);
    expect(result.legacyMigrated).toBe(true);
  });

  it('没有旧 sttModel 时只标记完成', () => {
    const result = migrateLegacyAsrSettings([chatProvider()], undefined);
    expect(result.providers).toEqual([]);
    expect(result.defaultEngine).toBe('browser');
    expect(result.legacyMigrated).toBe(true);
  });
});

describe('asrProviderKind', () => {
  it('文件类型与流式类型分组', () => {
    expect(asrProviderKind('openai-compatible')).toBe('file');
    expect(asrProviderKind('deepseek')).toBe('file');
    expect(asrProviderKind('doubao')).toBe('file');
    expect(asrProviderKind('qwen')).toBe('file');
    expect(asrProviderKind('openai-realtime')).toBe('streaming');
  });
});

describe('validateAsrProvider', () => {
  const base = { id: 'p', name: 'Provider' };
  it('检查名称与文件 Provider 必填项', () => {
    expect(
      validateAsrProvider({ ...base, name: ' ', kind: 'file', type: 'openai-compatible' }),
    ).toEqual(['name', 'endpoint', 'model']);
    expect(
      validateAsrProvider({
        ...base,
        kind: 'file',
        type: 'openai-compatible',
        endpoint: 'https://x',
      }),
    ).toEqual(['model']);
    expect(validateAsrProvider({ ...base, kind: 'file', type: 'deepseek' })).toEqual(['apiKey']);
    expect(validateAsrProvider({ ...base, kind: 'file', type: 'doubao' })).toEqual(['apiKey']);
    expect(validateAsrProvider({ ...base, kind: 'file', type: 'qwen' })).toEqual(['apiKey']);
    expect(validateAsrProvider({ ...base, kind: 'file', type: 'doubao', apiKey: 'k' })).toEqual([]);
    expect(validateAsrProvider({ ...base, kind: 'file', type: 'qwen', apiKey: 'k' })).toEqual([]);
  });

  it('OpenAI Realtime 要求长期 key', () => {
    expect(validateAsrProvider({ ...base, kind: 'streaming', type: 'openai-realtime' })).toEqual([
      'apiKey',
    ]);
    expect(
      validateAsrProvider({
        ...base,
        kind: 'streaming',
        type: 'openai-realtime',
        apiKey: 'k',
      }),
    ).toEqual([]);
  });

  it('旧桥接配置迁移为官方直连类型并标记 legacyBridge', () => {
    const result = normalizeAsrSettings({
      defaultEngine: 'provider',
      providers: [
        {
          id: 'doubao',
          name: 'Doubao',
          type: 'doubao-realtime',
          bridgeUrl: 'wss://bridge.test/ws',
        },
        {
          id: 'qwen',
          name: 'Qwen',
          type: 'qwen-realtime',
          bridgeUrl: 'wss://bridge.test/ws',
        },
      ],
    });

    expect(result.providers).toEqual([
      expect.objectContaining({
        id: 'doubao',
        type: 'doubao',
        kind: 'file',
        endpoint: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seed-asr-1-0',
        legacyBridge: true,
      }),
      expect.objectContaining({
        id: 'qwen',
        type: 'qwen',
        kind: 'file',
        endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        model: 'qwen3-asr-flash',
        legacyBridge: true,
      }),
    ]);
    expect(result.providers[0]).not.toHaveProperty('bridgeUrl');
  });
});

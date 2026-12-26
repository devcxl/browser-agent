import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbMock = {
  listConversationsByUpdatedAt: vi.fn(async () => []),
  getMessagesByConversation: vi.fn(async () => []),
  putConversation: vi.fn(async () => undefined),
  putMessagesBatch: vi.fn(async () => undefined),
  putSnapshotData: vi.fn(async () => undefined),
  getMessagesByIds: vi.fn(async () => []),
};

const storeMock = {
  get: vi.fn(async (key: string) => {
    if (key === 'jevSettings') return { enabled: true, apiKey: 'jev-local-secret' };
    return undefined;
  }),
  set: vi.fn(async (..._args: unknown[]) => undefined),
};

/** storeMock.set 的类型友好视图：set 的 mock 实现签名与真实调用签名不一致（vi.fn 泛型推断限制） */
const setMock = storeMock.set as unknown as { mock: { calls: unknown[][] }; mockClear: () => void };
const getMock = storeMock.get as unknown as { mock: { calls: unknown[][] }; mockClear: () => void };

vi.mock('@/shared/db/database', () => ({
  Database: { getInstance: () => dbMock },
}));

vi.mock('@/shared/storage', () => ({
  ConfigStore: { getInstance: () => storeMock },
}));

const {
  exportFullSnapshot,
  importFullSnapshot,
  parseSnapshot,
  validateSnapshot,
  SNAPSHOT_SETTINGS_KEYS,
} = await import('../data-transfer');

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'local-provider',
    name: 'Local',
    apiKey: 'sk-exported-secret',
    isLocalTrusted: true,
    ...overrides,
  };
}

/** 拦截 createObjectURL，拿到导出的 Blob 内容 */
async function captureExport(): Promise<string> {
  let captured: Blob | undefined;
  const original = URL.createObjectURL;
  URL.createObjectURL = ((blob: Blob) => {
    captured = blob;
    return 'blob:mock';
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => undefined;
  try {
    await exportFullSnapshot();
  } finally {
    URL.createObjectURL = original;
  }
  if (!captured) throw new Error('未触发下载');
  return captured.text();
}

function importedValue(key: string): unknown {
  const call = setMock.mock.calls.find(([name]) => name === key);
  return call?.[1];
}

describe('全量快照：providers 与 Jev 设置不进备份、导入忽略旧备份中的配置', () => {
  beforeEach(() => {
    storeMock.get.mockImplementation((async (key: string) => {
      if (key === 'providers') {
        return [provider({ extraHeaders: { Authorization: 'Bearer local-token' } })];
      }
      if (key === 'jevSettings') return { enabled: true, apiKey: 'jev-local-secret' };
      return undefined;
    }) as never);
    setMock.mockClear();
    getMock.mockClear();
    dbMock.putConversation.mockClear();
    dbMock.putMessagesBatch.mockClear();
    dbMock.putSnapshotData.mockClear();
    dbMock.getMessagesByIds.mockClear();
    dbMock.getMessagesByIds.mockResolvedValue([]);
    dbMock.listConversationsByUpdatedAt.mockClear();
    dbMock.listConversationsByUpdatedAt.mockResolvedValue([]);
  });

  it('导出快照完全不包含 providers，也不读取本机 providers', async () => {
    const text = await captureExport();
    const snapshot = JSON.parse(text);

    expect(snapshot.settings).not.toHaveProperty('providers');
    expect(text).not.toContain('local-provider');
    expect(text).not.toContain('sk-exported-secret');
    expect(getMock.mock.calls.some(([key]) => key === 'providers')).toBe(false);
  });

  it('导出快照完全不包含 Jev 设置，也不读取本机 Jev 设置', async () => {
    const text = await captureExport();
    const snapshot = JSON.parse(text);

    expect(snapshot.settings).not.toHaveProperty('jevSettings');
    expect(text).not.toContain('jev-local-secret');
    expect(getMock.mock.calls.some(([key]) => key === 'jevSettings')).toBe(false);
  });

  it('草稿与阅读位置不随全量快照导出（未发送文本不进入备份文件）', async () => {
    dbMock.listConversationsByUpdatedAt.mockResolvedValue([
      {
        id: 'c-with-draft',
        title: '带草稿的会话',
        titleGenerated: true,
        createdAt: 1,
        updatedAt: 1,
        summary: null,
        summaryUpToIndex: 0,
        draft: '未发送的私密文本',
        readPosition: { scrollTop: 120, atBottom: false },
      },
    ] as never);

    const text = await captureExport();
    const snapshot = JSON.parse(text);

    expect(text).not.toContain('未发送的私密文本');
    expect(snapshot.conversations[0]).not.toHaveProperty('draft');
    expect(snapshot.conversations[0]).not.toHaveProperty('readPosition');
    expect(snapshot.conversations[0]).toMatchObject({ id: 'c-with-draft', title: '带草稿的会话' });
  });

  it('导出快照不包含 ASR 设置，导入旧备份忽略 asrSettings', async () => {
    storeMock.get.mockImplementation((async (key: string) => {
      if (key === 'asrSettings') {
        return { defaultEngine: 'provider', providers: [{ id: 'a1', apiKey: 'asr-secret' }] };
      }
      return undefined;
    }) as never);

    const text = await captureExport();
    const snapshot = JSON.parse(text);
    expect(snapshot.settings).not.toHaveProperty('asrSettings');
    expect(text).not.toContain('asr-secret');
    expect(getMock.mock.calls.some(([key]) => key === 'asrSettings')).toBe(false);

    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: {
        asrSettings: { defaultEngine: 'provider', providers: [{ apiKey: 'asr-secret' }] },
      },
    });
    const result = await importFullSnapshot(raw);
    expect(result.settingsKeys).not.toContain('asrSettings');
    expect(setMock.mock.calls.some(([key]) => key === 'asrSettings')).toBe(false);
  });

  it('导出快照保留会话摘要格式版本', async () => {
    dbMock.listConversationsByUpdatedAt.mockResolvedValue([
      {
        id: 'c-versioned',
        title: '会话',
        titleGenerated: true,
        createdAt: 1,
        updatedAt: 2,
        summary: '摘要',
        summaryUpToIndex: 3,
        summaryFormatVersion: 1,
        sensitiveDataGranted: false,
      },
    ] as never);

    const text = await captureExport();
    const snapshot = JSON.parse(text);
    expect(snapshot.conversations[0].summaryFormatVersion).toBe(1);
  });

  it('导出快照保留按 Provider 的敏感数据授权', async () => {
    dbMock.listConversationsByUpdatedAt.mockResolvedValue([
      {
        id: 'c-granted',
        title: '会话',
        titleGenerated: true,
        createdAt: 1,
        updatedAt: 2,
        summary: null,
        summaryUpToIndex: 0,
        sensitiveDataGrants: { p1: { grantedAt: 42 } },
      },
    ] as never);

    const text = await captureExport();
    const snapshot = JSON.parse(text);
    expect(snapshot.conversations[0].sensitiveDataGrants).toEqual({ p1: { grantedAt: 42 } });
  });

  it('导入旧备份时忽略 providers，保留本机配置', async () => {
    const snapshot = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: {
        providers: [provider({ apiKey: 'sk-in-file' })],
        agentSettings: { maxToolRounds: 5 },
      },
    });

    const result = await importFullSnapshot(snapshot);

    expect(setMock.mock.calls.some(([key]) => key === 'providers')).toBe(false);
    expect(importedValue('agentSettings')).toEqual({ maxToolRounds: 5 });
    expect(result.settingsKeys).not.toContain('providers');
  });

  it('导入旧备份时忽略任意 jevSettings，保留本机 Jev 设置', async () => {
    const snapshot = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: {
        jevSettings: { enabled: false, apiKey: 'sk-in-file', arbitrary: { nested: true } },
        agentSettings: { maxToolRounds: 5 },
      },
    });

    const result = await importFullSnapshot(snapshot);

    expect(setMock.mock.calls.some(([key]) => key === 'jevSettings')).toBe(false);
    expect(getMock.mock.calls.some(([key]) => key === 'jevSettings')).toBe(false);
    expect(result.settingsKeys).not.toContain('jevSettings');
    expect(importedValue('agentSettings')).toEqual({ maxToolRounds: 5 });
  });

  it('导入旧备份时忽略 sitePolicy，避免浏览足迹随备份迁移', async () => {
    const snapshot = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: {
        sitePolicy: {
          version: 1,
          sites: { 'private.example': { read: 'allow', act: 'allow', updatedAt: 1 } },
        },
        agentSettings: { maxToolRounds: 5 },
      },
    });

    const result = await importFullSnapshot(snapshot);

    expect(setMock.mock.calls.some(([key]) => key === 'sitePolicy')).toBe(false);
    expect(result.settingsKeys).not.toContain('sitePolicy');
    expect(importedValue('agentSettings')).toEqual({ maxToolRounds: 5 });
  });

  it('settings 缺失（undefined/null）时导入不抛错且 settingsKeys 为空，正常恢复会话', async () => {
    const rawNoSettings = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c-test',
          title: '会话测试',
          messages: [{ id: 'm-test', conversationId: 'c-test', role: 'user', content: 'hello' }],
        },
      ],
    });

    const parsed = parseSnapshot(rawNoSettings);
    expect(parsed.settings).toEqual({});

    const result = await importFullSnapshot(rawNoSettings);
    expect(result.conversations).toBe(1);
    expect(result.messages).toBe(1);
    expect(result.settingsKeys).toEqual([]);
    expect(dbMock.putSnapshotData).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'c-test' })],
      [expect.objectContaining({ id: 'm-test' })],
    );

    // 当 settings 显式为 null 时
    const rawNullSettings = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: null,
    });
    const parsedNull = parseSnapshot(rawNullSettings);
    expect(parsedNull.settings).toEqual({});
    const resultNull = await importFullSnapshot(rawNullSettings);
    expect(resultNull.settingsKeys).toEqual([]);
  });

  it('导入时保留会话摘要格式版本', async () => {
    const snapshot = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c-versioned',
          title: '会话',
          summary: '摘要',
          summaryUpToIndex: 3,
          summaryFormatVersion: 2,
          messages: [],
        },
      ],
      settings: {},
    });

    const result = await importFullSnapshot(snapshot);
    expect(result.conversations).toBe(1);
    expect(dbMock.putSnapshotData).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'c-versioned', summaryFormatVersion: 2 })],
      [],
    );
  });

  it('导入时保留摘要与工具结果的敏感级', async () => {
    const snapshot = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c1',
          title: '会话',
          summary: '摘要',
          summarySensitivity: 'sensitive',
          messages: [
            {
              id: 'm1',
              conversationId: 'c1',
              role: 'tool',
              content: '{}',
              sensitivity: 'critical',
            },
          ],
        },
      ],
      settings: {},
    });

    const result = await importFullSnapshot(snapshot);
    expect(result.conversations).toBe(1);
    expect(dbMock.putSnapshotData).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'c1', summarySensitivity: 'sensitive' })],
      [expect.objectContaining({ id: 'm1', sensitivity: 'critical' })],
    );
  });

  it('导入时保留按 Provider 的敏感数据授权', async () => {
    const snapshot = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c-granted',
          title: '会话',
          sensitiveDataGrants: { p1: { grantedAt: 42 } },
          messages: [],
        },
      ],
      settings: {},
    });

    const result = await importFullSnapshot(snapshot);
    expect(result.conversations).toBe(1);
    expect(dbMock.putSnapshotData).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          id: 'c-granted',
          sensitiveDataGrants: { p1: { grantedAt: 42 } },
        }),
      ],
      [],
    );
  });

  it('标签页分类候选类别作为用户偏好纳入快照并可从快照导入', async () => {
    expect(SNAPSHOT_SETTINGS_KEYS).toContain('tabClassificationSettings');

    storeMock.get.mockImplementation((async (key: string) => {
      if (key === 'tabClassificationSettings') {
        return { candidateCategories: [{ name: '工作', color: 'blue' }] };
      }
      return undefined;
    }) as never);
    const text = await captureExport();
    const snapshot = JSON.parse(text);
    expect(snapshot.settings.tabClassificationSettings).toEqual({
      candidateCategories: [{ name: '工作', color: 'blue' }],
    });

    setMock.mockClear();
    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: {
        tabClassificationSettings: {
          candidateCategories: [{ name: '学习', color: 'cyan' }],
        },
      },
    });
    const result = await importFullSnapshot(raw);
    expect(result.settingsKeys).toContain('tabClassificationSettings');
    expect(importedValue('tabClassificationSettings')).toEqual({
      candidateCategories: [{ name: '学习', color: 'cyan' }],
    });
  });

  it('SNAPSHOT_SETTINGS_KEYS 作为唯一事实来源，导出覆盖全部合法可配置键且不含敏感键', async () => {
    expect(SNAPSHOT_SETTINGS_KEYS).not.toContain('providers');
    expect(SNAPSHOT_SETTINGS_KEYS).not.toContain('jevSettings');
    // 站点策略会泄露浏览足迹，且属于本机环境，不进备份
    expect(SNAPSHOT_SETTINGS_KEYS).not.toContain('sitePolicy');
    expect(SNAPSHOT_SETTINGS_KEYS).toContain('tabClassificationSettings');

    storeMock.get.mockImplementation((async (key: string) => {
      if ((SNAPSHOT_SETTINGS_KEYS as readonly string[]).includes(key)) {
        return { mockVal: key };
      }
      return undefined;
    }) as never);

    const text = await captureExport();
    const snapshot = JSON.parse(text);

    // 导出的 settings 键与 SNAPSHOT_SETTINGS_KEYS 完全一致
    expect(Object.keys(snapshot.settings).sort()).toEqual([...SNAPSHOT_SETTINGS_KEYS].sort());
  });

  it('后半段消息损坏时在写入前整体失败，不产生半导入', async () => {
    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c-ok',
          title: '正常会话',
          messages: [{ id: 'm-ok', conversationId: 'c-ok', role: 'user', content: 'hello' }],
        },
        {
          id: 'c-broken',
          title: '损坏会话',
          messages: [{ id: 'm-broken', conversationId: 'c-broken', role: 'invalid', content: '' }],
        },
      ],
      settings: { agentSettings: { maxToolRounds: 5 } },
    });

    await expect(importFullSnapshot(raw)).rejects.toThrow('role 必须是 user/assistant/tool');
    expect(dbMock.putSnapshotData).not.toHaveBeenCalled();
    expect(setMock).not.toHaveBeenCalled();
  });

  it('重复的消息 ID 在写入前被拒绝，同 ID 覆盖语义不会静默丢数据', async () => {
    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c1',
          title: 'A',
          messages: [
            { id: 'm1', conversationId: 'c1', role: 'user', content: 'a' },
            { id: 'm1', conversationId: 'c1', role: 'assistant', content: 'b' },
          ],
        },
      ],
      settings: {},
    });

    await expect(importFullSnapshot(raw)).rejects.toThrow('重复的消息 ID');
    expect(dbMock.putSnapshotData).not.toHaveBeenCalled();
  });

  it('导入前列出将被覆盖的现有会话与消息', async () => {
    dbMock.listConversationsByUpdatedAt.mockResolvedValue([{ id: 'c1' }] as never);
    dbMock.getMessagesByIds.mockResolvedValue([{ id: 'm1' }] as never);
    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [
        {
          id: 'c1',
          title: 'A',
          messages: [{ id: 'm1', conversationId: 'c1', role: 'user', content: 'a' }],
        },
      ],
      settings: {},
    });

    const result = await importFullSnapshot(raw);

    expect(result.conflicts).toEqual({ conversations: ['c1'], messages: ['m1'] });
    expect(dbMock.putSnapshotData).toHaveBeenCalledTimes(1);
  });

  it('配置写入失败时保留已导入会话，并尝试恢复导入前配置', async () => {
    storeMock.get.mockImplementation((async (key: string) => ({ previous: key })) as never);
    let calls = 0;
    storeMock.set.mockImplementation((async (_key: string) => {
      calls++;
      if (calls === 2) throw new Error('quota exceeded');
    }) as never);
    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: {
        agentSettings: { maxToolRounds: 5 },
        preferences: { theme: 'dark' },
      },
    });

    const result = await importFullSnapshot(raw);

    expect(dbMock.putSnapshotData).toHaveBeenCalledTimes(1);
    expect(result.conversations).toBe(0);
    expect(result.settingsKeys).toEqual([]);
    expect(result.settingsError).toContain('quota exceeded');
    // 已写入的第一项被恢复为导入前的值
    expect(setMock.mock.calls).toContainEqual(['agentSettings', { previous: 'agentSettings' }]);
  });

  it('数据库事务失败时抛出错误，且不写入任何配置', async () => {
    dbMock.putSnapshotData.mockRejectedValue(new Error('disk full'));
    const raw = JSON.stringify({
      format: 'browser-agent-snapshot',
      version: 1,
      exportedAt: 0,
      conversations: [],
      settings: { agentSettings: { maxToolRounds: 5 } },
    });

    await expect(importFullSnapshot(raw)).rejects.toThrow('disk full');
    expect(setMock).not.toHaveBeenCalled();
  });

  describe('parseSnapshot / validateSnapshot 结构校验', () => {
    function baseSnapshot(overrides: Record<string, unknown> = {}) {
      return {
        format: 'browser-agent-snapshot',
        version: 1,
        exportedAt: 0,
        conversations: [],
        settings: {},
        ...overrides,
      };
    }

    function conversation(overrides: Record<string, unknown> = {}) {
      return {
        id: 'c1',
        title: '会话',
        messages: [{ id: 'm1', conversationId: 'c1', role: 'user', content: 'hello' }],
        ...overrides,
      };
    }

    it.each([
      ['format 不匹配', baseSnapshot({ format: 'other' }), /format\/version 不匹配/],
      ['version 不匹配', baseSnapshot({ version: 2 }), /format\/version 不匹配/],
      ['conversations 不是数组', baseSnapshot({ conversations: null }), /缺少会话数据/],
      ['exportedAt 无效', baseSnapshot({ exportedAt: 'yesterday' }), /exportedAt/],
    ])('parseSnapshot 拒绝%s', (_name, snapshot, message) => {
      expect(() => parseSnapshot(JSON.stringify(snapshot))).toThrow(message as RegExp);
    });

    it.each([
      ['会话不是对象', { conversations: [null] }, /必须是对象/],
      ['会话缺少 id', { conversations: [{ messages: [] }] }, /非空字符串/],
      ['重复会话 ID', { conversations: [conversation(), conversation()] }, /重复的会话 ID/],
      [
        'messages 不是数组',
        { conversations: [{ id: 'c1', messages: 'x' }] },
        /messages 必须是数组/,
      ],
      ['消息不是对象', { conversations: [conversation({ messages: [1] })] }, /必须是对象/],
      [
        '消息会话归属不一致',
        {
          conversations: [
            conversation({
              messages: [{ id: 'm1', conversationId: 'c2', role: 'user', content: '' }],
            }),
          ],
        },
        /conversationId 与所属会话不一致/,
      ],
      [
        '消息角色非法',
        {
          conversations: [
            conversation({
              messages: [{ id: 'm1', conversationId: 'c1', role: 'system', content: '' }],
            }),
          ],
        },
        /role 必须是/,
      ],
      [
        '消息内容不是字符串',
        {
          conversations: [
            conversation({
              messages: [{ id: 'm1', conversationId: 'c1', role: 'user', content: 1 }],
            }),
          ],
        },
        /content 必须是字符串/,
      ],
      [
        '消息时间戳非法',
        {
          conversations: [
            conversation({
              messages: [
                { id: 'm1', conversationId: 'c1', role: 'user', content: '', timestamp: 'now' },
              ],
            }),
          ],
        },
        /timestamp 必须是有限数字/,
      ],
      [
        'summary 类型非法',
        { conversations: [conversation({ summary: 42 })] },
        /summary 必须是字符串或 null/,
      ],
      [
        'summaryFormatVersion 类型非法',
        { conversations: [conversation({ summaryFormatVersion: '1' })] },
        /summaryFormatVersion 必须是有限数字/,
      ],
      [
        'sensitiveDataGrants 类型非法',
        { conversations: [conversation({ sensitiveDataGrants: 'x' })] },
        /sensitiveDataGrants 必须是对象/,
      ],
      [
        'sensitiveDataGrants.grantedAt 类型非法',
        { conversations: [conversation({ sensitiveDataGrants: { p1: {} } })] },
        /grantedAt 必须是有限数字/,
      ],
      [
        'summarySensitivity 非法',
        { conversations: [conversation({ summarySensitivity: 'weird' })] },
        /summarySensitivity 必须是 low\/sensitive\/critical/,
      ],
      [
        '消息 sensitivity 非法',
        {
          conversations: [
            conversation({
              messages: [
                {
                  id: 'm1',
                  conversationId: 'c1',
                  role: 'tool',
                  content: '{}',
                  sensitivity: 'weird',
                },
              ],
            }),
          ],
        },
        /sensitivity 必须是 low\/sensitive\/critical/,
      ],
      ['配置为 null', { settings: { agentSettings: null } }, /不能为 null/],
      ['skills 不是数组', { settings: { skills: {} } }, /skills 必须是数组/],
      ['普通配置不是对象', { settings: { preferences: [] } }, /preferences 必须是对象/],
    ])('validateSnapshot 拒绝%s', (_name, patch, message) => {
      const snapshot = baseSnapshot(patch as Record<string, unknown>);
      expect(() => validateSnapshot(snapshot as never)).toThrow(message as RegExp);
    });

    it('摘要格式版本缺省时保持缺失，未知版本原样保留', () => {
      const legacy = validateSnapshot(baseSnapshot({ conversations: [conversation()] }) as never);
      expect(legacy.conversations[0]).not.toHaveProperty('summaryFormatVersion');

      const future = validateSnapshot(
        baseSnapshot({
          conversations: [conversation({ summaryFormatVersion: 99 })],
        }) as never,
      );
      expect(future.conversations[0]!.summaryFormatVersion).toBe(99);
    });

    it('可选字段缺省时归一化，不要求旧备份补齐全部列', () => {
      const snapshot = baseSnapshot({
        conversations: [
          {
            id: 'c1',
            messages: [
              {
                id: 'm1',
                conversationId: 'c1',
                role: 'tool',
                content: 'ok',
                toolCalls: '[]',
                toolCallId: 'call-1',
                parentMessageId: 'a1',
              },
            ],
          },
        ],
      });

      const { conversations } = validateSnapshot(snapshot as never);

      expect(conversations[0]).toMatchObject({
        id: 'c1',
        title: '未命名会话',
        titleGenerated: false,
        summary: null,
        summaryUpToIndex: 0,
      });
      expect(conversations[0]!.sensitiveDataGrants).toBeUndefined();
      expect(conversations[0]!.messages[0]).toMatchObject({
        timestamp: 0,
        toolCalls: '[]',
        toolCallId: 'call-1',
        parentMessageId: 'a1',
      });
    });

    it('settings 缺失或数组时安全归一化为空配置', () => {
      expect(parseSnapshot(JSON.stringify(baseSnapshot({ settings: undefined }))).settings).toEqual(
        {},
      );
      expect(parseSnapshot(JSON.stringify(baseSnapshot({ settings: [] }))).settings).toEqual({});
    });
  });
});

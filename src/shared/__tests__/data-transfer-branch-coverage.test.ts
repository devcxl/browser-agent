import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../types/conversation';

const dbMock = {
  getConversation: vi.fn(),
  getMessagesByConversation: vi.fn(async () => []),
  listConversationsByUpdatedAt: vi.fn(async () => []),
  putSnapshotData: vi.fn(async () => undefined),
  getMessagesByIds: vi.fn(async () => []),
};

const storeMock = {
  get: vi.fn(async (): Promise<unknown> => undefined),
  set: vi.fn(async (..._args: unknown[]) => undefined),
};

vi.mock('@/shared/db/database', () => ({
  Database: { getInstance: () => dbMock },
}));

vi.mock('@/shared/storage', () => ({
  ConfigStore: { getInstance: () => storeMock },
}));

const {
  exportConversationMarkdown,
  importFullSnapshot,
  renderConversationMarkdown,
  validateSnapshot,
} = await import('../data-transfer');

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'c1',
    title: '测试会话',
    titleGenerated: true,
    createdAt: 0,
    updatedAt: 0,
    messages: [],
    summary: undefined,
    summaryUpToIndex: 0,
    sensitiveDataGrants: {},
    ...overrides,
  };
}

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

describe('data-transfer 分支覆盖', () => {
  beforeEach(() => {
    dbMock.getConversation.mockReset();
    dbMock.getMessagesByConversation.mockReset();
    dbMock.getMessagesByConversation.mockResolvedValue([]);
    dbMock.listConversationsByUpdatedAt.mockReset();
    dbMock.listConversationsByUpdatedAt.mockResolvedValue([]);
    dbMock.putSnapshotData.mockReset();
    dbMock.putSnapshotData.mockResolvedValue(undefined);
    dbMock.getMessagesByIds.mockReset();
    dbMock.getMessagesByIds.mockResolvedValue([]);
    storeMock.get.mockReset();
    storeMock.get.mockResolvedValue(undefined);
    storeMock.set.mockReset();
    storeMock.set.mockResolvedValue(undefined);
  });

  it('消息缺少 timestamp 时按 0 渲染时间', () => {
    const md = renderConversationMarkdown(conversation(), [
      { id: 'm1', role: 'user', content: '无时间戳', timestamp: undefined as never },
    ]);
    expect(md).toContain('无时间戳');
  });

  it('导出不存在的会话抛出错误', async () => {
    dbMock.getConversation.mockResolvedValue(undefined);
    await expect(exportConversationMarkdown('missing', '标题')).rejects.toThrow('会话不存在');
  });

  it('标题为空时文件名回退为 conversation', async () => {
    const captured: { download: string; blob?: Blob } = { download: '' };
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = ((blob: Blob) => {
      captured.blob = blob;
      return 'blob:mock';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => undefined;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      captured.download = this.download;
    });

    dbMock.getConversation.mockResolvedValue({
      id: 'c1',
      title: '空标题会话',
      titleGenerated: true,
      createdAt: 0,
      updatedAt: 0,
      summary: null,
      summaryUpToIndex: 0,
    } as never);

    try {
      await exportConversationMarkdown('c1', '');
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }

    expect(captured.download).toMatch(/^conversation-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.md$/);
    expect(await captured.blob?.text()).toContain('空标题会话');
  });

  it('validateSnapshot：titleGenerated 布尔值保留、非布尔值回退 false', () => {
    const snapshot = baseSnapshot({
      conversations: [
        {
          id: 'c1',
          title: 'A',
          titleGenerated: true,
          messages: [],
        },
        {
          id: 'c2',
          title: 'B',
          titleGenerated: 'yes',
          messages: [],
        },
      ],
    });
    const { conversations } = validateSnapshot(snapshot as never);
    expect(conversations[0]!.titleGenerated).toBe(true);
    expect(conversations[1]!.titleGenerated).toBe(false);
  });

  it('validateSnapshot：toolCalls 非字符串时拒绝', () => {
    const snapshot = baseSnapshot({
      conversations: [
        {
          id: 'c1',
          messages: [
            {
              id: 'm1',
              conversationId: 'c1',
              role: 'tool',
              content: '{}',
              toolCalls: 123,
            },
          ],
        },
      ],
    });
    expect(() => validateSnapshot(snapshot as never)).toThrow(/toolCalls 必须是字符串/);
  });

  it('validateSnapshot：sensitiveDataGrants 条目非对象时拒绝', () => {
    const snapshot = baseSnapshot({
      conversations: [
        {
          id: 'c1',
          sensitiveDataGrants: { p1: 'bad' },
          messages: [],
        },
      ],
    });
    expect(() => validateSnapshot(snapshot as never)).toThrow(/sensitiveDataGrants\.p1 必须是对象/);
  });

  it('validateSnapshot：conversations 非数组时拒绝', () => {
    const snapshot = baseSnapshot({ conversations: 'not-array' });
    expect(() => validateSnapshot(snapshot as never)).toThrow(/备份文件缺少会话数据/);
  });

  it('validateSnapshot：settings 缺失时视为空配置', () => {
    const snapshot = baseSnapshot();
    delete (snapshot as Record<string, unknown>).settings;
    const { settingsEntries } = validateSnapshot(snapshot as never);
    expect(settingsEntries).toEqual([]);
  });

  it('validateSnapshot：skills 与 skillSubscriptions 接受数组', () => {
    const snapshot = baseSnapshot({
      settings: { skills: [], skillSubscriptions: [] },
    });
    const { settingsEntries } = validateSnapshot(snapshot as never);
    expect(settingsEntries).toEqual([
      ['skills', []],
      ['skillSubscriptions', []],
    ]);
  });

  it('配置写入抛出非 Error 值时保留字符串错误信息', async () => {
    storeMock.get.mockResolvedValue({ previous: true });
    let calls = 0;
    storeMock.set.mockImplementation(async () => {
      calls++;
      if (calls === 2) throw 'string failure';
    });
    const raw = JSON.stringify(
      baseSnapshot({
        settings: { agentSettings: { a: 1 }, preferences: { b: 2 } },
      }),
    );
    const result = await importFullSnapshot(raw);
    expect(result.settingsKeys).toEqual([]);
    expect(result.settingsError).toContain('string failure');
  });
});

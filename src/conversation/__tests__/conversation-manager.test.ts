import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConversationManager } from '../conversation-manager';
import { Database } from '@/shared/db/database';
import type { DbConversation, DbMessage } from '@/shared/types';
import type { StoredMessage } from '@/shared/types/conversation';
import type { AgentPlan } from '@/shared/types/plan';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';
import type { ILlmClient, ChatCompletionRequest, ChatCompletionResponse } from '@/shared/types/llm';

// ── Mock helpers ──

function mockConv(overrides: Partial<DbConversation> = {}): DbConversation {
  const now = Date.now();
  return {
    id: `conv-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title: 'Test Conversation',
    titleGenerated: true,
    createdAt: now,
    updatedAt: now,
    summary: null,
    summaryUpToIndex: 0,
    sensitiveDataGranted: false,
    ...overrides,
  };
}

function mockMsg(conversationId: string, overrides: Partial<DbMessage> = {}): DbMessage {
  const now = Date.now();
  return {
    id: `msg-${now}-${Math.random().toString(36).slice(2, 8)}`,
    conversationId,
    role: 'user',
    content: 'Hello',
    timestamp: now,
    ...overrides,
  };
}

function createMockDb(): Database {
  const mockDb = {
    getConversation: vi.fn(),
    getAllConversations: vi.fn(),
    putConversation: vi.fn(),
    updateConversation: vi.fn(),
    touchConversation: vi.fn(),
    updateConversationTitleIfPending: vi.fn().mockResolvedValue(true),
    updateConversationChatState: vi.fn().mockResolvedValue(true),
    appendConversationSiteHint: vi.fn().mockResolvedValue([{ host: 'camera.example' }]),
    deleteConversation: vi.fn(),
    listConversationsByUpdatedAt: vi.fn(),
    appendMessages: vi.fn().mockImplementation(async (rows: DbMessage[]) => rows),
    putMessage: vi.fn(),
    getMessage: vi.fn(),
    updateMessageFields: vi.fn(),
    getMessagesByConversation: vi.fn(),
    getRecentMessages: vi.fn(),
    deleteMessage: vi.fn(),
    deleteMessagesByConversation: vi.fn(),
    countMessagesByConversation: vi.fn(),
    putMessagesBatch: vi.fn(),
    getDB: vi.fn(),
    close: vi.fn(),
    deleteDatabase: vi.fn(),
  };

  // 模拟单事务读改写：updater 收到 getConversation 的现有记录，结果落回 putConversation，
  // 这样既有断言（检查最终写入的记录）仍然有效。
  mockDb.updateConversation.mockImplementation(
    async (id: string, update: (existing: DbConversation) => DbConversation | null) => {
      const existing = (await mockDb.getConversation(id)) as DbConversation | undefined;
      if (!existing) return false;
      const next = update(existing);
      if (next) mockDb.putConversation(next);
      return true;
    },
  );

  // 模拟单事务读改写：更新现有行或补写占位行，落回 putMessage，保持既有断言有效。
  mockDb.updateMessageFields.mockImplementation(
    async (messageId: string, conversationId: string, patch: Partial<DbMessage>) => {
      const existing = (await mockDb.getMessage(messageId)) as DbMessage | undefined;
      if (existing) {
        if (existing.conversationId !== conversationId) {
          throw new Error(`消息 ${messageId} 不属于会话 ${conversationId}`);
        }
        mockDb.putMessage({ ...existing, ...patch });
        return;
      }
      const conversation = (await mockDb.getConversation(conversationId)) as
        DbConversation | undefined;
      if (!conversation) throw new Error(`会话 ${conversationId} 不存在`);
      mockDb.putMessage({
        id: messageId,
        conversationId,
        role: 'tool',
        content: '',
        ...patch,
        timestamp: Date.now(),
      });
    },
  );

  return mockDb as unknown as Database;
}

function createMockLlm(): ILlmClient {
  return {
    chat: vi.fn(),
  };
}

// ── Tests ──

describe('ConversationManager', () => {
  let db: Database;
  let mgr: ConversationManager;

  beforeEach(() => {
    db = createMockDb();
    mgr = new ConversationManager(db);
  });

  // #1
  it('create() 无标题时生成默认标题', async () => {
    const conv = await mgr.create();
    expect(conv.title).toContain('新对话');
    expect(conv.titleGenerated).toBe(false);
    expect(conv.id).toBeTruthy();
    expect(conv.messages).toEqual([]);
    expect(conv.sensitiveDataGrants).toEqual({});
    expect(db.putConversation).toHaveBeenCalledOnce();
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        titleGenerated: false,
      }),
    );
  });

  // #2
  it('create() 带自定义标题', async () => {
    const conv = await mgr.create('我的会话');
    expect(conv.title).toBe('我的会话');
    expect(conv.titleGenerated).toBe(true);
    expect(db.putConversation).toHaveBeenCalledOnce();
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '我的会话',
        titleGenerated: true,
        sensitiveDataGrants: {},
      }),
    );
  });

  // #3
  it('get() 返回存在的会话及消息', async () => {
    const conv = mockConv({ id: 'c1' });
    const msgs = [
      mockMsg('c1', { role: 'user', content: '你好' }),
      mockMsg('c1', { role: 'assistant', content: '你好！' }),
    ];
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue(msgs);

    const result = await mgr.get('c1');
    expect(result).toBeDefined();
    expect(result!.id).toBe('c1');
    expect(result!.messages).toHaveLength(2);
    expect(result!.messages[0]!.role).toBe('user');
  });

  // #3b
  it('get() 映射摘要格式版本', async () => {
    const conv = mockConv({
      id: 'c1',
      summary: '摘要',
      summaryUpToIndex: 3,
      summaryFormatVersion: 1,
    });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

    const result = await mgr.get('c1');
    expect(result!.summaryFormatVersion).toBe(1);
  });

  it('旧会话缺少摘要格式版本时保持 undefined', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

    const result = await mgr.get('c1');
    expect(result!.summaryFormatVersion).toBeUndefined();
  });

  it('get() 映射按 Provider 的敏感数据授权', async () => {
    const conv = mockConv({
      id: 'c1',
      sensitiveDataGrants: { p1: { grantedAt: 100 } },
    });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

    const result = await mgr.get('c1');
    expect(result!.sensitiveDataGrants).toEqual({ p1: { grantedAt: 100 } });
  });

  it('get() 映射摘要敏感级', async () => {
    const conv = mockConv({
      id: 'c1',
      summary: '摘要',
      summarySensitivity: 'sensitive',
    });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

    const result = await mgr.get('c1');
    expect(result!.summarySensitivity).toBe('sensitive');
  });

  // #4
  it('get() 不存在的 id 返回 undefined', async () => {
    vi.mocked(db.getConversation).mockResolvedValue(undefined);
    const result = await mgr.get('nonexistent');
    expect(result).toBeUndefined();
  });

  // #5
  it('list() 返回多个会话', async () => {
    const c1 = mockConv({ id: 'c1', title: 'A' });
    const c2 = mockConv({ id: 'c2', title: 'B' });
    vi.mocked(db.listConversationsByUpdatedAt).mockResolvedValue([c1, c2]);

    const result = await mgr.list();
    expect(result).toHaveLength(2);
    expect(result[0]!.id).toBe('c1');
    expect(result[1]!.id).toBe('c2');
    expect(result[0]!.messages).toEqual([]); // list 不加载消息
  });

  // #6
  it('update() 修改标题', async () => {
    const conv = mockConv({ id: 'c1', title: '旧标题' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    await mgr.update('c1', { title: '新标题' });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', title: '新标题', titleGenerated: true }),
    );
  });

  it('update() 写入摘要格式版本并保留未提供时的旧值', async () => {
    const conv = mockConv({ id: 'c1', summaryFormatVersion: 2 });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    await mgr.update('c1', {
      summary: '新摘要',
      summaryUpToIndex: 5,
      summaryFormatVersion: 1,
    });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ summaryFormatVersion: 1 }),
    );

    vi.mocked(db.putConversation).mockClear();
    await mgr.update('c1', { title: '只改标题' });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ summaryFormatVersion: 2 }),
    );
  });

  it('update() 写入并按 Provider 保留敏感数据授权', async () => {
    const conv = mockConv({
      id: 'c1',
      sensitiveDataGrants: { p1: { grantedAt: 1 } },
    });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    await mgr.update('c1', { sensitiveDataGrants: { p2: { grantedAt: 2 } } });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ sensitiveDataGrants: { p2: { grantedAt: 2 } } }),
    );

    vi.mocked(db.putConversation).mockClear();
    await mgr.update('c1', { title: '只改标题' });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ sensitiveDataGrants: { p1: { grantedAt: 1 } } }),
    );
  });

  it('update() 保留未提供的 agentWorkspace，并支持显式置空', async () => {
    const workspace = {
      groupTitle: 'Agent · 会话 A · #abc123',
      tabIds: [1, 2],
      windowId: 3,
      groupId: 5,
      createdAt: 1,
    };
    const conv = mockConv({ id: 'c1', agentWorkspace: workspace });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    await mgr.update('c1', { title: '只改标题' });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ agentWorkspace: workspace }),
    );

    vi.mocked(db.putConversation).mockClear();
    await mgr.update('c1', { agentWorkspace: null });
    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({ agentWorkspace: null }),
    );
  });

  // #7
  it('update() 不存在的 id 抛错', async () => {
    vi.mocked(db.getConversation).mockResolvedValue(undefined);
    await expect(mgr.update('nope', { title: 'x' })).rejects.toThrow('不存在');
  });

  it('update() 与 saveDraft() 并发时不丢草稿（单事务字段更新）', async () => {
    Database.resetInstance();
    const realDb = Database.getInstance();
    await realDb.deleteDatabase();

    try {
      const realManager = new ConversationManager(realDb);
      const conversation = await realManager.create();

      await Promise.all([
        realManager.saveDraft(conversation.id, '输入中的草稿'),
        realManager.update(conversation.id, { title: '并发标题' }),
      ]);

      await expect(realManager.get(conversation.id)).resolves.toEqual(
        expect.objectContaining({
          title: '并发标题',
          titleGenerated: true,
          draft: '输入中的草稿',
        }),
      );
    } finally {
      await realDb.deleteDatabase();
      Database.resetInstance();
    }
  });

  // #8
  it('delete() 级联删除', async () => {
    await mgr.delete('c1');
    expect(db.deleteConversation).toHaveBeenCalledWith('c1');
  });

  // #9
  it('addMessage() 添加消息并更新 updatedAt', async () => {
    const conv = mockConv({ id: 'c1', updatedAt: 1000 });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    const msg: StoredMessage = {
      id: 'm1',
      role: 'user',
      content: 'test',
      timestamp: 2000,
    };
    await mgr.addMessage('c1', msg);

    expect(db.appendMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'm1', conversationId: 'c1' }),
    ]);
    expect(db.putMessage).not.toHaveBeenCalled();
    expect(db.touchConversation).toHaveBeenCalledWith('c1');
    expect(db.putConversation).not.toHaveBeenCalled();
  });

  it('addMessage() 保留工具结果敏感级', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    await mgr.addMessage('c1', {
      id: 't1',
      role: 'tool',
      content: '{}',
      toolCallId: 'call-1',
      sensitivity: 'critical',
    });

    expect(db.appendMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 't1', sensitivity: 'critical' }),
    ]);
  });

  it('get() 映射消息来源卡快照，addMessage() 原样持久化 sources', async () => {
    const sources = [{ ref: 1, url: 'https://a.test/', title: 'A', tabId: 7 }];
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c1', { role: 'assistant', content: '结论 [1]', sources }),
    ]);

    const result = await mgr.get('c1');
    expect(result!.messages[0]!.sources).toEqual(sources);

    await mgr.addMessage('c1', {
      id: 'a1',
      role: 'assistant',
      content: '结论 [1]',
      sources,
    });
    expect(db.appendMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'a1', sources }),
    ]);
  });

  it('addMessage() 持久化运行摘要并可由 get() 复原', async () => {
    const runSummary = {
      steps: 2,
      durationMs: 900,
      toolCalls: 1,
      failures: 0,
      changes: 1,
      handovers: 0,
      outcome: 'complete' as const,
      tokenUsage: { prompt: 10, completion: 5 },
      timeline: [
        {
          toolName: 'bookmark_add',
          riskLevel: 'medium' as const,
          status: 'success' as const,
          target: { title: '示例', url: 'https://example.com/', tabId: 3 },
        },
      ],
    };
    vi.mocked(db.getConversation).mockResolvedValue(mockConv({ id: 'c1' }));

    await mgr.addMessage('c1', {
      id: 'a1',
      role: 'assistant',
      content: '完成',
      runSummary,
    });

    expect(db.appendMessages).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'a1', runSummary }),
    ]);

    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c1', {
        id: 'a1',
        role: 'assistant',
        content: '完成',
        runSummary,
      }),
    ]);
    const restored = await mgr.get('c1');
    expect(restored?.messages[0]?.runSummary).toEqual(runSummary);
  });

  // #10
  it('addMessage() 含 toolCalls', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    const msg: StoredMessage = {
      id: 'm2',
      role: 'assistant',
      content: '',
      timestamp: 3000,
      toolCalls: [
        {
          id: 'call_1',
          name: 'getWeather',
          params: { city: 'Beijing' },
          result: 'Sunny',
        },
      ],
    };
    await mgr.addMessage('c1', msg);

    expect(db.appendMessages).toHaveBeenCalledWith([
      expect.objectContaining({
        toolCalls:
          '[{"id":"call_1","name":"getWeather","params":{"city":"Beijing"},"result":"Sunny"}]',
        toolCallId: undefined,
      }),
    ]);
  });

  // #10b (Slice B)
  it('addMessage() 支持 role:tool 消息持久化（含 toolCallId）', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    const msg: StoredMessage = {
      id: 'm-tool',
      role: 'tool',
      content: '{"temperature":25}',
      toolCallId: 'call_real_1',
      timestamp: 4000,
    };
    await mgr.addMessage('c1', msg);

    expect(db.appendMessages).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'm-tool',
        role: 'tool',
        content: '{"temperature":25}',
        toolCallId: 'call_real_1',
        toolCalls: undefined,
      }),
    ]);
  });

  // #232
  it('addMessages() 以单批原子写入整步并只更新一次 updatedAt', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);

    await mgr.addMessages('c1', [
      {
        id: 'call-row',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'tabs_query', params: {} }],
      },
      {
        id: 'result-row',
        role: 'tool',
        content: '{"success":true}',
        toolCallId: 'call_1',
        parentMessageId: 'call-row',
      },
    ]);

    expect(db.appendMessages).toHaveBeenCalledOnce();
    const rows = vi.mocked(db.appendMessages).mock.calls[0]![0];
    expect(rows.map((row) => row.id)).toEqual(['call-row', 'result-row']);
    expect(rows[1]).toEqual(
      expect.objectContaining({
        conversationId: 'c1',
        parentMessageId: 'call-row',
        timestamp: expect.any(Number),
      }),
    );
    expect(db.putMessage).not.toHaveBeenCalled();
    // 只刷新 updatedAt：不再整条 put，避免覆盖并发草稿写入
    expect(db.touchConversation).toHaveBeenCalledWith('c1');
    expect(db.putConversation).not.toHaveBeenCalled();
  });

  // #232
  it('addMessages() 空数组为无操作（不写库、不触碰 updatedAt）', async () => {
    await mgr.addMessages('c1', []);

    expect(db.appendMessages).not.toHaveBeenCalled();
    expect(db.touchConversation).not.toHaveBeenCalled();
  });

  // #232
  it('addMessages() 将写入失败向上抛出（不静默吞掉）', async () => {
    vi.mocked(db.getConversation).mockResolvedValue(mockConv({ id: 'c1' }));
    vi.mocked(db.appendMessages).mockRejectedValueOnce(new Error('write failed'));

    await expect(
      mgr.addMessages('c1', [
        {
          id: 'm-fail',
          role: 'user',
          content: 'x',
        },
      ]),
    ).rejects.toThrow('write failed');
    expect(db.touchConversation).not.toHaveBeenCalled();
  });

  // #10c (Slice F)
  it('dbMsgToStored 兼容旧数据（无 toolCalls/toolCallId 字段）', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    // 模拟旧格式消息
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      {
        id: 'old-msg',
        conversationId: 'c1',
        role: 'assistant',
        content: '旧消息',
        toolCalls: undefined,
        toolCallId: undefined,
        timestamp: 100,
      },
    ]);

    const result = await mgr.get('c1');
    expect(result).toBeDefined();
    expect(result!.messages).toHaveLength(1);
    expect(result!.messages[0]!.role).toBe('assistant');
    expect(result!.messages[0]!.content).toBe('旧消息');
    // 旧消息的 toolCalls 应该是 undefined（不抛异常）
    expect(result!.messages[0]!.toolCalls).toBeUndefined();
    expect(result!.messages[0]!.toolCallId).toBeUndefined();
  });

  // #10d
  it('get() 将存储的 toolCalls JSON 反序列化为对象', async () => {
    const conv = mockConv({ id: 'c1' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      {
        id: 'tool-msg',
        conversationId: 'c1',
        role: 'assistant',
        content: '',
        toolCalls: JSON.stringify([
          { id: 'call_9', name: 'getWeather', params: { city: 'SF' }, result: 'Foggy' },
        ]),
        toolCallId: undefined,
        timestamp: 200,
      },
    ]);

    const result = await mgr.get('c1');
    expect(result!.messages[0]!.toolCalls).toEqual([
      { id: 'call_9', name: 'getWeather', params: { city: 'SF' }, result: 'Foggy' },
    ]);
    expect(result!.messages[0]!.toolCallId).toBeUndefined();
  });

  // #11
  it('getRecentMessages() 取 N 条', async () => {
    const msgs = [mockMsg('c1', { content: 'a' }), mockMsg('c1', { content: 'b' })];
    vi.mocked(db.getRecentMessages).mockResolvedValue(msgs);

    const result = await mgr.getRecentMessages('c1', 2);
    expect(result).toHaveLength(2);
    expect(result[0]!.content).toBe('a');
  });

  // #12
  it('getRecentMessages() count 超总数', async () => {
    const msgs = [mockMsg('c1', { content: 'only' })];
    vi.mocked(db.getRecentMessages).mockResolvedValue(msgs);

    const result = await mgr.getRecentMessages('c1', 100);
    expect(result).toHaveLength(1);
  });

  it('generateTitle() 禁用推理并根据首轮问答更新默认标题', async () => {
    const conv = mockConv({
      id: 'c1',
      title: '新对话 2026/7/18 08:00',
      titleGenerated: false,
    });
    const msgs = [
      mockMsg('c1', { role: 'user', content: '帮我整理本周会议纪要' }),
      mockMsg('c1', { role: 'assistant', content: '我会按项目和待办事项整理。' }),
    ];
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue(msgs);
    const llm = createMockLlm();
    vi.mocked(llm.chat).mockImplementation(
      async (request: ChatCompletionRequest): Promise<ChatCompletionResponse> => ({
        id: 'r-title',
        choices: [
          {
            message: {
              role: 'assistant',
              content:
                request.reasoning_effort === 'none' && (request.max_tokens ?? 0) >= 512
                  ? '“本周会议纪要整理”'
                  : null,
            },
            finish_reason: 'stop',
          },
        ],
        usage: undefined,
      }),
    );

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBe('本周会议纪要整理');
    expect(llm.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-4o',
        max_tokens: 512,
        reasoning_effort: 'none',
      }),
    );
    expect(db.updateConversationTitleIfPending).toHaveBeenCalledWith('c1', '本周会议纪要整理');
  });

  it.each([
    ['标题：整理周报', '整理周报'],
    ['标题: - 整理周报', '整理周报'],
    ['- 整理周报', '整理周报'],
    ['  “整理周报”', '整理周报'],
    ["'整理周报'", '整理周报'],
    ['`整理周报`', '整理周报'],
    ['“整理周报”\n追加说明不应进入标题', '整理周报'],
    ['', undefined],
    ['   \n   ', undefined],
    ['\n标题内容', '标题内容'],
    ['\n\n  - 第二行有效', '第二行有效'],
    ['标题：\n - 第二行', undefined],
  ])('normalizeTitle 规范化“%s”', async (raw, expected) => {
    const conv = mockConv({ id: 'c1', titleGenerated: false });
    const msgs = [
      mockMsg('c1', { role: 'user', content: '帮我整理周报' }),
      mockMsg('c1', { role: 'assistant', content: '好的。' }),
    ];
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue(msgs);
    const llm = createMockLlm();
    vi.mocked(llm.chat).mockResolvedValue({
      id: 'r',
      choices: [{ message: { role: 'assistant', content: raw as string }, finish_reason: 'stop' }],
      usage: undefined,
    });

    const result = await mgr.generateTitle('c1', llm, 'gpt-4o');

    if (expected === undefined) {
      expect(result).toBeUndefined();
    } else {
      expect(result).toBe(expected);
    }
  });

  it('generateTitle() 已生成标题时直接跳过', async () => {
    const conv = mockConv({
      id: 'c1',
      title: '新对话 2026/7/18 08:00',
      titleGenerated: true,
    });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);
    const llm = createMockLlm();

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBeUndefined();
    expect(llm.chat).not.toHaveBeenCalled();
    expect(db.putConversation).not.toHaveBeenCalled();
  });

  it('generateTitle() 首次失败后可根据首轮问答重试', async () => {
    const conv = mockConv({ id: 'c1', title: '待生成', titleGenerated: false });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    const firstRound = [
      mockMsg('c1', { role: 'user', content: '第一轮问题', timestamp: 1 }),
      mockMsg('c1', { role: 'assistant', content: '第一轮回答', timestamp: 2 }),
    ];
    vi.mocked(db.getMessagesByConversation)
      .mockResolvedValueOnce(firstRound)
      .mockResolvedValueOnce([
        ...firstRound,
        mockMsg('c1', { role: 'user', content: '第二轮问题', timestamp: 3 }),
        mockMsg('c1', { role: 'assistant', content: '第二轮回答', timestamp: 4 }),
      ]);
    const llm = createMockLlm();
    vi.mocked(llm.chat)
      .mockResolvedValueOnce({
        id: 'r-empty-title',
        choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
      })
      .mockResolvedValueOnce({
        id: 'r-title',
        choices: [{ message: { role: 'assistant', content: '首轮主题' }, finish_reason: 'stop' }],
      });

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBeUndefined();
    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBe('首轮主题');
    expect(llm.chat).toHaveBeenLastCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({
            content: expect.stringContaining('用户：第一轮问题\n\n助手：第一轮回答'),
          }),
        ],
      }),
    );
  });

  it('generateTitle() 写入前发现标题已更新时不覆盖', async () => {
    const pending = mockConv({ id: 'c1', title: '待生成', titleGenerated: false });
    vi.mocked(db.getConversation).mockResolvedValue(pending);
    vi.mocked(db.updateConversationTitleIfPending).mockResolvedValue(false);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c1', { role: 'user', content: '问题' }),
      mockMsg('c1', { role: 'assistant', content: '回答' }),
    ]);
    const llm = createMockLlm();
    vi.mocked(llm.chat).mockResolvedValue({
      id: 'r-title',
      choices: [{ message: { role: 'assistant', content: '自动标题' }, finish_reason: 'stop' }],
    });

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBeUndefined();
    expect(db.updateConversationTitleIfPending).toHaveBeenCalledWith('c1', '自动标题');
  });

  it('generateTitle() 与手动重命名并发时保留用户标题', async () => {
    Database.resetInstance();
    const realDb = Database.getInstance();
    await realDb.deleteDatabase();

    try {
      const realManager = new ConversationManager(realDb);
      const conversation = await realManager.create();
      await realManager.addMessage(conversation.id, {
        id: 'user-message',
        role: 'user',
        content: '帮我整理会议纪要',
        timestamp: 1,
      });
      await realManager.addMessage(conversation.id, {
        id: 'assistant-message',
        role: 'assistant',
        content: '我会按项目整理。',
        timestamp: 2,
      });

      let resolveTitle!: (response: ChatCompletionResponse) => void;
      const llm = createMockLlm();
      vi.mocked(llm.chat).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveTitle = resolve;
          }),
      );

      const generatedTitle = realManager.generateTitle(conversation.id, llm, 'gpt-4o');
      await vi.waitFor(() => expect(llm.chat).toHaveBeenCalledOnce());
      await realManager.update(conversation.id, { title: '用户标题' });
      resolveTitle({
        id: 'r-title',
        choices: [{ message: { role: 'assistant', content: '自动标题' }, finish_reason: 'stop' }],
      });

      await expect(generatedTitle).resolves.toBeUndefined();
      await expect(realManager.get(conversation.id)).resolves.toEqual(
        expect.objectContaining({
          title: '用户标题',
          titleGenerated: true,
        }),
      );
    } finally {
      await realDb.deleteDatabase();
      Database.resetInstance();
    }
  });

  it('generateTitle() 返回空标题时保持待生成状态', async () => {
    const conv = mockConv({ id: 'c1', title: '待生成', titleGenerated: false });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c1', { role: 'user', content: '问题' }),
      mockMsg('c1', { role: 'assistant', content: '回答' }),
    ]);
    const llm = createMockLlm();
    vi.mocked(llm.chat).mockResolvedValue({
      id: 'r-title',
      choices: [{ message: { role: 'assistant', content: '  ' }, finish_reason: 'stop' }],
    });

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBeUndefined();
    expect(conv.titleGenerated).toBe(false);
    expect(db.putConversation).not.toHaveBeenCalled();
  });

  it('generateTitle() 不满足首轮问答条件（无 assistant 文本）时跳过', async () => {
    const conv = mockConv({ id: 'c1', title: '待生成', titleGenerated: false });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    // 首条 user 带文本，后续无有效 assistant 消息（首个 assistant 仅 toolCalls）
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c1', { role: 'user', content: '问题', timestamp: 1 }),
      {
        id: 'tool-asst',
        conversationId: 'c1',
        role: 'assistant',
        content: '',
        toolCalls: JSON.stringify([
          { id: 'call_1', name: 'getWeather', params: {}, result: 'Sunny' },
        ]),
        timestamp: 2,
      },
    ]);
    const llm = createMockLlm();

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBeUndefined();
    expect(llm.chat).not.toHaveBeenCalled();
  });

  it('generateTitle() 截断标题时保留完整 Unicode 字符', async () => {
    const conv = mockConv({
      id: 'c1',
      title: '新对话 2026/7/18 08:00',
      titleGenerated: false,
    });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c1', { role: 'user', content: '测试' }),
      mockMsg('c1', { role: 'assistant', content: '完成' }),
    ]);
    const llm = createMockLlm();
    vi.mocked(llm.chat).mockResolvedValue({
      id: 'r-title',
      choices: [
        { message: { role: 'assistant', content: '😀'.repeat(41) }, finish_reason: 'stop' },
      ],
    });

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBe('😀'.repeat(40));
  });

  it('updateMessagePlan() 读取现有行并写回计划', async () => {
    const existing = mockMsg('c1', { role: 'tool', toolCallId: 'tc-1', content: '{}' });
    vi.mocked(db.getMessage).mockResolvedValue(existing);
    const plan: AgentPlan = {
      id: existing.id,
      goal: '目标',
      sites: [],
      allowedTools: [],
      steps: [{ description: '步骤', sideEffect: 'none' }],
      expectedChanges: [],
      status: 'approved',
      createdAt: 1,
    };

    await mgr.updateMessagePlan('c1', existing.id, plan);

    expect(db.putMessage).toHaveBeenCalledWith({ ...existing, plan });
  });

  it('updateMessagePlan() 消息不存在时按会话补写计划行', async () => {
    vi.mocked(db.getMessage).mockResolvedValue(undefined);
    vi.mocked(db.getConversation).mockResolvedValue(mockConv({ id: 'c1' }));
    const plan: AgentPlan = {
      id: 'plan-1',
      goal: '目标',
      sites: [],
      allowedTools: [],
      steps: [{ description: '步骤', sideEffect: 'none' }],
      expectedChanges: [],
      status: 'approved',
      createdAt: 1,
    };
    await mgr.updateMessagePlan('c1', 'plan-1', plan);
    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'plan-1', conversationId: 'c1', plan }),
    );
  });

  it('updateMessageTabClassification() 读取现有行并写回预览状态与结果', async () => {
    const existing = mockMsg('c1', { role: 'tool', toolCallId: 'tc-1', content: '{}' });
    vi.mocked(db.getMessage).mockResolvedValue(existing);
    const preview: TabClassificationPreview = {
      id: existing.id,
      plan: {
        windowId: 7,
        categories: [],
        groups: [],
        unclassified: [],
        failed: [],
        skipped: { pinned: 0, grouped: 0 },
        sentFields: ['hostname', 'title'],
      },
      status: 'dismissed',
      updatedAt: 2,
    };

    await mgr.updateMessageTabClassification('c1', existing.id, preview);

    expect(db.putMessage).toHaveBeenCalledWith({ ...existing, tabClassification: preview });
  });

  it('updateMessageTabClassification() 消息不存在时按会话补写预览行', async () => {
    vi.mocked(db.getMessage).mockResolvedValue(undefined);
    vi.mocked(db.getConversation).mockResolvedValue(mockConv({ id: 'c1' }));
    const preview: TabClassificationPreview = {
      id: 'tab-classify:tc-1',
      plan: {
        windowId: 7,
        categories: [],
        groups: [],
        unclassified: [],
        failed: [],
        skipped: { pinned: 0, grouped: 0 },
        sentFields: ['hostname', 'title'],
      },
      status: 'applied',
      updatedAt: 3,
    };
    await mgr.updateMessageTabClassification('c1', 'tab-classify:tc-1', preview);
    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'tab-classify:tc-1',
        conversationId: 'c1',
        tabClassification: preview,
      }),
    );
  });

  it('updateMessagePlan() 会话不存在时抛错', async () => {
    vi.mocked(db.getMessage).mockResolvedValue(undefined);
    vi.mocked(db.getConversation).mockResolvedValue(undefined);
    await expect(
      mgr.updateMessagePlan('missing-conv', 'missing', {
        id: 'missing',
        goal: '',
        sites: [],
        allowedTools: [],
        steps: [],
        expectedChanges: [],
        status: 'proposed',
        createdAt: 0,
      }),
    ).rejects.toThrow('不存在');
  });

  // #439 会话级草稿与阅读位置
  describe('getChatState()', () => {
    it('返回草稿与阅读位置', async () => {
      vi.mocked(db.getConversation).mockResolvedValue(
        mockConv({
          id: 'c1',
          draft: '写了一半',
          readPosition: { scrollTop: 320, atBottom: false },
        }),
      );

      await expect(mgr.getChatState('c1')).resolves.toEqual({
        draft: '写了一半',
        readPosition: { scrollTop: 320, atBottom: false },
      });
    });

    it('旧会话缺少草稿与阅读位置时给出空值，不抛错', async () => {
      vi.mocked(db.getConversation).mockResolvedValue(mockConv({ id: 'legacy' }));

      await expect(mgr.getChatState('legacy')).resolves.toEqual({
        draft: '',
        readPosition: null,
      });
    });

    it('会话不存在时返回 undefined', async () => {
      vi.mocked(db.getConversation).mockResolvedValue(undefined);
      await expect(mgr.getChatState('missing')).resolves.toBeUndefined();
    });

    it('丢弃结构非法的阅读位置（旧数据/损坏数据保守回退）', async () => {
      vi.mocked(db.getConversation).mockResolvedValue(
        mockConv({
          id: 'broken',
          // 模拟早期/损坏的存储值
          readPosition: { scrollTop: Number.NaN, atBottom: 'yes' } as never,
        }),
      );

      await expect(mgr.getChatState('broken')).resolves.toEqual({
        draft: '',
        readPosition: null,
      });
    });

    it('负滚动位置按 0 归一化', async () => {
      vi.mocked(db.getConversation).mockResolvedValue(
        mockConv({
          id: 'neg',
          readPosition: { scrollTop: -12, atBottom: true } as never,
        }),
      );

      await expect(mgr.getChatState('neg')).resolves.toEqual({
        draft: '',
        readPosition: { scrollTop: 0, atBottom: true },
      });
    });

    it('get()/list() 的 readPosition 与 getChatState() 同样归一化', async () => {
      vi.mocked(db.getConversation).mockResolvedValue(
        mockConv({
          id: 'broken',
          readPosition: { scrollTop: Number.NaN, atBottom: false } as never,
        }),
      );
      vi.mocked(db.listConversationsByUpdatedAt).mockResolvedValue([
        mockConv({
          id: 'broken',
          readPosition: { scrollTop: Number.NaN, atBottom: false } as never,
        }),
      ]);
      vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

      await expect(mgr.get('broken')).resolves.toEqual(
        expect.objectContaining({ readPosition: undefined }),
      );
      const list = await mgr.list();
      expect(list[0]?.readPosition).toBeUndefined();
    });
  });

  describe('saveDraft() / saveReadPosition()', () => {
    it('saveDraft() 只写入草稿字段并返回写入结果', async () => {
      await expect(mgr.saveDraft('c1', '草稿')).resolves.toBe(true);
      expect(db.updateConversationChatState).toHaveBeenCalledWith('c1', { draft: '草稿' });
    });

    it('saveDraft() 空串表示清除草稿', async () => {
      await expect(mgr.saveDraft('c1', '')).resolves.toBe(true);
      expect(db.updateConversationChatState).toHaveBeenCalledWith('c1', { draft: '' });
    });

    it('saveDraft() 会话已被删除时返回 false', async () => {
      vi.mocked(db.updateConversationChatState).mockResolvedValueOnce(false);
      await expect(mgr.saveDraft('gone', '草稿')).resolves.toBe(false);
    });

    it('saveReadPosition() 只写入阅读位置字段', async () => {
      const position = { scrollTop: 64, atBottom: true };
      await expect(mgr.saveReadPosition('c1', position)).resolves.toBe(true);
      expect(db.updateConversationChatState).toHaveBeenCalledWith('c1', {
        readPosition: position,
      });
    });

    it('saveReadPosition() 非法位置不落库（读取侧同样会丢弃）', async () => {
      await expect(
        mgr.saveReadPosition('c1', { scrollTop: Number.NaN, atBottom: false }),
      ).resolves.toBe(true);
      expect(db.updateConversationChatState).not.toHaveBeenCalled();
    });
  });

  // #443 站点线索：只作会话列表展示线索，不参与站点合并或授权
  describe('addSiteHint()', () => {
    it('规范化后写入并返回最新线索列表', async () => {
      vi.mocked(db.appendConversationSiteHint).mockResolvedValue([
        { host: 'camera.example', title: '映像馆' },
      ]);

      await expect(
        mgr.addSiteHint('c1', { host: '  WWW.Camera.Example ', title: ' 映像馆 ' }),
      ).resolves.toEqual([{ host: 'camera.example', title: '映像馆' }]);
      expect(db.appendConversationSiteHint).toHaveBeenCalledWith('c1', {
        host: 'camera.example',
        title: '映像馆',
      });
    });

    it('非法 host 不写入，返回 null', async () => {
      await expect(mgr.addSiteHint('c1', { host: 'chrome://extensions' })).resolves.toBeNull();
      expect(db.appendConversationSiteHint).not.toHaveBeenCalled();
    });

    it('会话不存在时返回 null', async () => {
      vi.mocked(db.appendConversationSiteHint).mockResolvedValueOnce(null);
      await expect(mgr.addSiteHint('gone', { host: 'camera.example' })).resolves.toBeNull();
    });
  });

  it('get()/list() 读取站点线索并过滤损坏的旧值', async () => {
    const broken = mockConv({
      id: 'c1',
      siteHints: [{ host: 'Camera.Example', title: '映像馆' }, { host: '' }, null] as never,
    });
    vi.mocked(db.getConversation).mockResolvedValue(broken);
    vi.mocked(db.listConversationsByUpdatedAt).mockResolvedValue([broken]);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

    await expect(mgr.get('c1')).resolves.toEqual(
      expect.objectContaining({
        siteHints: [{ host: 'camera.example', title: '映像馆' }],
      }),
    );
    const list = await mgr.list();
    expect(list[0]?.siteHints).toEqual([{ host: 'camera.example', title: '映像馆' }]);
  });

  it('update() 保留已有草稿与阅读位置', async () => {
    const position = { scrollTop: 12, atBottom: false };
    vi.mocked(db.getConversation).mockResolvedValue(
      mockConv({ id: 'c1', draft: '保留我', readPosition: position }),
    );

    await mgr.update('c1', { title: '新标题' });

    expect(db.putConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        title: '新标题',
        draft: '保留我',
        readPosition: position,
      }),
    );
  });

  it('saveRunMessage/markRunMessages/deleteRunMessages 保留已知片段并兼容旧消息', async () => {
    const conv = mockConv({ id: 'c-run' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([]);

    await mgr.saveRunMessage('c-run', {
      id: 'draft-1',
      role: 'assistant',
      content: '已知片段',
      timestamp: 10,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'draft-1',
        conversationId: 'c-run',
        content: '已知片段',
        runId: 'run-1',
        runStatus: 'streaming',
      }),
    );

    // 会话不存在时不写孤儿消息
    vi.mocked(db.getConversation).mockResolvedValue(undefined);
    vi.mocked(db.putMessage).mockClear();
    await mgr.saveRunMessage('missing', {
      id: 'draft-x',
      role: 'assistant',
      content: 'x',
      timestamp: 1,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).not.toHaveBeenCalled();

    // 执行者丢失：同 runId 的草稿片段标记为中断，旧消息（无 runStatus）不动
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c-run', {
        id: 'draft-1',
        role: 'assistant',
        content: '已知片段',
        timestamp: 10,
        runId: 'run-1',
        runStatus: 'streaming',
      }),
      mockMsg('c-run', { id: 'old-1', role: 'assistant', content: '旧回复', timestamp: 5 }),
      mockMsg('c-run', {
        id: 'other-run',
        role: 'assistant',
        content: '别轮',
        timestamp: 11,
        runId: 'run-2',
        runStatus: 'streaming',
      }),
    ]);
    await mgr.markRunMessages('c-run', 'run-1', 'interrupted');
    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'draft-1', runStatus: 'interrupted', runId: 'run-1' }),
    );
    expect(db.putMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'old-1' }));
    expect(db.putMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'other-run' }));

    vi.mocked(db.deleteMessage).mockClear();
    await mgr.deleteRunMessages('c-run', 'run-1');
    expect(db.deleteMessage).toHaveBeenCalledWith('draft-1');
    expect(db.deleteMessage).not.toHaveBeenCalledWith('old-1');
    expect(db.deleteMessage).not.toHaveBeenCalledWith('other-run');
  });

  it('saveRunMessage 不覆盖已定稿消息且草稿时间戳排在既有消息之后', async () => {
    const conv = mockConv({ id: 'c-draft' });
    vi.mocked(db.getConversation).mockResolvedValue(conv);
    vi.mocked(db.getMessage).mockResolvedValue(undefined);
    vi.mocked(db.getRecentMessages).mockResolvedValue([
      mockMsg('c-draft', { id: 'user-1', role: 'user', content: '问题', timestamp: 100 }),
    ]);

    await mgr.saveRunMessage('c-draft', {
      id: 'draft-1',
      role: 'assistant',
      content: '片段',
      timestamp: 50,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'draft-1',
        timestamp: 101,
        runId: 'run-1',
        runStatus: 'streaming',
      }),
    );

    // 已定稿的同 ID 最终消息（无 runStatus）不得被迟到的草稿覆盖
    vi.mocked(db.putMessage).mockClear();
    vi.mocked(db.getMessage).mockResolvedValue(
      mockMsg('c-draft', { id: 'draft-1', role: 'assistant', content: '最终', timestamp: 101 }),
    );
    await mgr.saveRunMessage('c-draft', {
      id: 'draft-1',
      role: 'assistant',
      content: '旧片段',
      timestamp: 50,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).not.toHaveBeenCalled();

    // 已存在同一运行草稿：更新内容但保持原时间戳，避免在历史中跳动
    vi.mocked(db.getMessage).mockResolvedValue(
      mockMsg('c-draft', {
        id: 'draft-1',
        role: 'assistant',
        content: '旧片段',
        timestamp: 101,
        runId: 'run-1',
        runStatus: 'streaming',
      }),
    );
    await mgr.saveRunMessage('c-draft', {
      id: 'draft-1',
      role: 'assistant',
      content: '新片段',
      timestamp: 999,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'draft-1', content: '新片段', timestamp: 101 }),
    );

    // 其他运行的草稿也不得覆盖
    vi.mocked(db.putMessage).mockClear();
    vi.mocked(db.getMessage).mockResolvedValue(
      mockMsg('c-draft', {
        id: 'draft-1',
        role: 'assistant',
        content: '别轮',
        timestamp: 101,
        runId: 'run-2',
        runStatus: 'streaming',
      }),
    );
    await mgr.saveRunMessage('c-draft', {
      id: 'draft-1',
      role: 'assistant',
      content: '本轮',
      timestamp: 50,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).not.toHaveBeenCalled();

    // 其他会话的消息 ID 冲突也不得覆盖
    vi.mocked(db.getMessage).mockResolvedValue(
      mockMsg('other-conv', {
        id: 'draft-1',
        role: 'assistant',
        content: '别会话',
        timestamp: 101,
        runId: 'run-1',
        runStatus: 'streaming',
      }),
    );
    await mgr.saveRunMessage('c-draft', {
      id: 'draft-1',
      role: 'assistant',
      content: '本轮',
      timestamp: 50,
      runId: 'run-1',
      runStatus: 'streaming',
    });
    expect(db.putMessage).not.toHaveBeenCalled();
  });

  it('get() 映射 runId/runStatus，旧消息缺省保持 undefined', async () => {
    vi.mocked(db.getConversation).mockResolvedValue(mockConv({ id: 'c2' }));
    vi.mocked(db.getMessagesByConversation).mockResolvedValue([
      mockMsg('c2', {
        id: 'm1',
        role: 'assistant',
        content: '片段',
        timestamp: 1,
        runId: 'run-1',
        runStatus: 'resultUnknown',
      }),
      mockMsg('c2', { id: 'm2', role: 'assistant', content: '旧', timestamp: 2 }),
    ]);
    const conversation = await mgr.get('c2');
    expect(conversation?.messages[0]).toMatchObject({
      runId: 'run-1',
      runStatus: 'resultUnknown',
    });
    expect(conversation?.messages[1]?.runId).toBeUndefined();
    expect(conversation?.messages[1]?.runStatus).toBeUndefined();
  });
});

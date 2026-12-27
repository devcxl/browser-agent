import { describe, it, expect, vi } from 'vitest';
import { ConversationManager } from '../conversation-manager';
import type { Database } from '@/shared/db/database';
import type { DbConversation, DbMessage } from '@/shared/types';
import type { ILlmClient } from '@/shared/types/llm';

function mockConv(overrides: Partial<DbConversation> = {}): DbConversation {
  const now = Date.now();
  return {
    id: `conv-${now}`,
    title: 'Test Conversation',
    titleGenerated: true,
    createdAt: now,
    updatedAt: now,
    summary: null,
    summaryUpToIndex: 0,
    sensitiveDataGrants: {},
    ...overrides,
  };
}

function mockMsg(conversationId: string, overrides: Partial<DbMessage> = {}): DbMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    conversationId,
    role: 'user',
    content: 'Hello',
    timestamp: Date.now(),
    ...overrides,
  };
}

function createMockDb() {
  const mockDb = {
    getConversation: vi.fn(),
    putConversation: vi.fn(),
    updateConversation: vi.fn(),
    touchConversation: vi.fn(),
    updateConversationTitleIfPending: vi.fn().mockResolvedValue(true),
    updateConversationChatState: vi.fn().mockResolvedValue(true),
    listConversationsByUpdatedAt: vi.fn(),
    appendMessages: vi.fn().mockImplementation(async (rows: DbMessage[]) => rows),
    putMessage: vi.fn(),
    getMessage: vi.fn(),
    updateMessageFields: vi.fn(),
    getMessagesByConversation: vi.fn(),
    getRecentMessages: vi.fn().mockResolvedValue([]),
    deleteMessage: vi.fn(),
  };
  return mockDb;
}

function createMockLlm(): ILlmClient {
  return { chat: vi.fn() };
}

describe('ConversationManager 分支覆盖', () => {
  it('saveRunMessage 缺少现有消息与入参时间戳时使用当前时间', async () => {
    const db = createMockDb();
    const mgr = new ConversationManager(db as unknown as Database);
    db.getConversation.mockResolvedValue(mockConv({ id: 'c-run' }));
    db.getMessage.mockResolvedValue(undefined);
    db.getRecentMessages.mockResolvedValue([]);
    const before = Date.now();

    await mgr.saveRunMessage('c-run', {
      id: 'draft-1',
      role: 'assistant',
      content: '片段',
      runId: 'run-1',
      runStatus: 'streaming',
    });

    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'draft-1',
        timestamp: expect.any(Number),
      }),
    );
    const written = db.putMessage.mock.calls[0]![0] as DbMessage;
    expect(written.timestamp).toBeGreaterThanOrEqual(before);
  });

  it('saveRunMessage 持久化非空 toolCalls 为 JSON 字符串', async () => {
    const db = createMockDb();
    const mgr = new ConversationManager(db as unknown as Database);
    db.getConversation.mockResolvedValue(mockConv({ id: 'c-run' }));
    db.getMessage.mockResolvedValue(undefined);
    db.getRecentMessages.mockResolvedValue([]);

    const toolCalls = [{ id: 'tc1', name: 'tab_search', params: { keyword: 'x' } }];
    await mgr.saveRunMessage('c-run', {
      id: 'draft-tools',
      role: 'assistant',
      content: '',
      timestamp: 1,
      toolCalls,
      runId: 'run-1',
      runStatus: 'streaming',
    });

    expect(db.putMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        toolCalls: JSON.stringify(toolCalls),
      }),
    );
  });

  it('markRunMessages 与 deleteRunMessages 对不存在的会话直接返回', async () => {
    const db = createMockDb();
    const mgr = new ConversationManager(db as unknown as Database);
    db.getConversation.mockResolvedValue(undefined);

    await mgr.markRunMessages('missing', 'run-1', 'interrupted');
    await mgr.deleteRunMessages('missing', 'run-1');

    expect(db.putMessage).not.toHaveBeenCalled();
    expect(db.deleteMessage).not.toHaveBeenCalled();
  });

  it('generateTitle 在响应缺少 content 时按空字符串处理并返回 undefined', async () => {
    const db = createMockDb();
    const mgr = new ConversationManager(db as unknown as Database);
    db.getConversation.mockResolvedValue(
      mockConv({ id: 'c1', title: '待生成', titleGenerated: false }),
    );
    db.getMessagesByConversation.mockResolvedValue([
      mockMsg('c1', { role: 'user', content: '问题' }),
      mockMsg('c1', { role: 'assistant', content: '回答' }),
    ]);
    const llm = createMockLlm();
    vi.mocked(llm.chat).mockResolvedValue({
      id: 'r-title',
      choices: [
        {
          message: { role: 'assistant', content: undefined as unknown as string },
          finish_reason: 'stop',
        },
      ],
    });

    await expect(mgr.generateTitle('c1', llm, 'gpt-4o')).resolves.toBeUndefined();
    expect(db.updateConversationTitleIfPending).not.toHaveBeenCalled();
  });
});

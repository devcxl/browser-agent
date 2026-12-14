import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Database } from '@/shared/db/database';
import { ConversationManager } from '@/conversation';
import { ChatView } from '../components/ChatView';
import { useConversationReadPosition } from '../hooks/useConversationReadPosition';
import { mockBrowserStorage } from './test-utils';
import type { UIMessage } from '../types';

// 不 mock 会话存储：验证「滚动 → 落库 → 重新挂载后从 IndexedDB 恢复」的真实往返。

const db = Database.getInstance();
const manager = new ConversationManager(db);
const createdIds: string[] = [];

const MESSAGES: UIMessage[] = [
  { id: 'm1', role: 'user', content: '历史问题', timestamp: 1, status: 'complete' },
  { id: 'm2', role: 'assistant', content: '历史回答', timestamp: 2, status: 'complete' },
];

function PositionHarness({ conversationId }: { conversationId: string }) {
  const { position, ready, save } = useConversationReadPosition(conversationId);
  return (
    <ChatView
      messages={MESSAGES}
      conversationId={conversationId}
      readPosition={position}
      readPositionReady={ready}
      onReadPositionChange={save}
    />
  );
}

function scrollContainer(): HTMLElement {
  return screen.getByTestId('chat-scroll-container');
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserStorage();
  Element.prototype.scrollIntoView = () => {};
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get: () => 2000,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
});

afterEach(async () => {
  delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
  delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
  await Promise.all(createdIds.splice(0).map((id) => manager.delete(id)));
});

async function createConversation(title: string) {
  const conv = await manager.create(title);
  createdIds.push(conv.id);
  return conv;
}

describe('会话阅读位置持久化', () => {
  it('滚动后落库，重新挂载时从 IndexedDB 恢复（不依赖内存缓存）', async () => {
    const conv = await createConversation('阅读位置');

    const first = render(<PositionHarness conversationId={conv.id} />);
    // 无记录：默认停在底部
    await waitFor(() => expect(scrollContainer().scrollTop).toBe(2000));

    // 用户滚动到历史位置
    act(() => {
      scrollContainer().scrollTop = 620;
      fireEvent.scroll(scrollContainer());
    });

    await waitFor(async () => {
      const saved = await db.getConversation(conv.id);
      expect(saved?.readPosition).toEqual({ scrollTop: 620, atBottom: false });
    });
    // 阅读位置不是对话活动
    const record = await db.getConversation(conv.id);
    expect(record?.updatedAt).toBe(conv.updatedAt);

    // 重新挂载（新的 hook 实例、无内存缓存）：必须从数据库恢复
    first.unmount();
    const second = render(<PositionHarness conversationId={conv.id} />);
    await waitFor(() => expect(scrollContainer().scrollTop).toBe(620));

    // 再次滚动回底部：记录更新为 atBottom，切换会话后按底部恢复
    act(() => {
      scrollContainer().scrollTop = 2000;
      fireEvent.scroll(scrollContainer());
    });
    await waitFor(async () => {
      const saved = await db.getConversation(conv.id);
      expect(saved?.readPosition).toEqual({ scrollTop: 2000, atBottom: true });
    });
    second.unmount();
  });
});

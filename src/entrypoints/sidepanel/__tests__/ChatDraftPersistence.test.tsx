import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Database } from '@/shared/db/database';
import { ConversationManager } from '@/conversation';
import { HomeHarness } from './helpers/home-harness';
import { mockBrowserStorage } from './test-utils';

// 不 mock 会话存储：这里验证草稿/阅读位置真的落进 IndexedDB 并能在重新挂载后恢复，
// 同时兼容没有这些字段的旧会话记录。

const db = Database.getInstance();
const manager = new ConversationManager(db);
const createdIds: string[] = [];

function inputValue(): string {
  return (screen.getByTestId('message-input') as HTMLTextAreaElement).value;
}

function renderComposer(conversationId: string, onSend = vi.fn().mockReturnValue(true)) {
  const ui = (id: string) => <HomeHarness conversationId={id} inputProps={{ onSend }} />;
  const utils = render(ui(conversationId));
  return { ...utils, rerenderTo: (id: string) => utils.rerender(ui(id)), onSend };
}

async function createConversation(title: string) {
  const conv = await manager.create(title);
  createdIds.push(conv.id);
  return conv;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserStorage();
  // 聊天流订阅了滚动位置，jsdom 不支持 scrollIntoView
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  await Promise.all(createdIds.splice(0).map((id) => manager.delete(id)));
});

describe('会话草稿持久化', () => {
  it('草稿按会话落库，重新挂载后各自恢复，且不改写会话 updatedAt', async () => {
    const first = await createConversation('甲会话');
    const second = await createConversation('乙会话');

    const { rerenderTo, unmount } = renderComposer(first.id);
    expect(inputValue()).toBe('');

    fireEvent.change(screen.getByTestId('message-input'), { target: { value: '甲的草稿' } });
    rerenderTo(second.id);

    await waitFor(async () => {
      expect((await db.getConversation(first.id))?.draft).toBe('甲的草稿');
    });

    fireEvent.change(screen.getByTestId('message-input'), { target: { value: '乙的草稿' } });
    unmount();

    await waitFor(async () => {
      expect((await db.getConversation(second.id))?.draft).toBe('乙的草稿');
    });

    // 草稿不是对话活动：最近会话排序不因输入漂移；也未写入任何消息行
    const firstRecord = await db.getConversation(first.id);
    expect(firstRecord?.updatedAt).toBe(first.updatedAt);
    await expect(manager.get(first.id)).resolves.toEqual(expect.objectContaining({ messages: [] }));

    // 重新挂载（模拟重新打开侧边栏）后从 IndexedDB 恢复，而不是靠内存缓存
    const remounted = renderComposer(first.id);
    await waitFor(() => expect(inputValue()).toBe('甲的草稿'));
    remounted.rerenderTo(second.id);
    await waitFor(() => expect(inputValue()).toBe('乙的草稿'));
  });

  it('没有草稿/阅读记录的旧会话仍可读取与继续，发送后不留下草稿', async () => {
    const legacy = await createConversation('旧会话');
    await manager.addMessage(legacy.id, {
      id: `legacy-msg-${legacy.id}`,
      role: 'user',
      content: '旧消息',
    });

    const record = await db.getConversation(legacy.id);
    expect(record).not.toHaveProperty('draft');
    expect(record).not.toHaveProperty('readPosition');

    const { onSend } = renderComposer(legacy.id);
    expect(inputValue()).toBe('');

    fireEvent.change(screen.getByTestId('message-input'), { target: { value: '继续追问' } });
    fireEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('继续追问');
    expect(inputValue()).toBe('');

    await waitFor(async () => {
      expect((await db.getConversation(legacy.id))?.draft).toBeUndefined();
    });
  });

  it('页面被隐藏/离开时立即落盘未发送草稿，不等待去抖', async () => {
    const conv = await createConversation('跨站草稿');

    renderComposer(conv.id);
    fireEvent.change(screen.getByTestId('message-input'), {
      target: { value: '离开前最后的输入' },
    });

    // 跨站导航时 React 卸载不保证执行，pagehide 必须触发 flush
    window.dispatchEvent(new Event('pagehide'));

    await waitFor(async () => {
      expect((await db.getConversation(conv.id))?.draft).toBe('离开前最后的输入');
    });
  });
});

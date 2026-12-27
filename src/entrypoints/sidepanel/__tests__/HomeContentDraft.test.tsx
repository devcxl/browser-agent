import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── 会话管理 mock：走真实草稿 hook 与 HomeContent 接线，只替换持久化读写 ──

const mockManager = vi.hoisted(() => ({
  getChatState: vi.fn(),
  saveDraft: vi.fn(),
  saveReadPosition: vi.fn(),
}));

vi.mock('@/conversation', () => ({
  ConversationManager: vi.fn(function () {
    return mockManager;
  }),
}));

vi.mock('../hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({
    voiceState: 'idle',
    errorMessage: null,
    voiceAvailable: false,
    transcriptionProvider: null,
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    cancelRecording: vi.fn(),
    clearError: vi.fn(),
  }),
}));

import { HomeHarness } from './helpers/home-harness';
import { mockBrowserStorage } from './test-utils';
import type { UIMessage } from '../types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function inputValue(): string {
  return (screen.getByTestId('message-input') as HTMLTextAreaElement).value;
}

function typeText(value: string) {
  fireEvent.change(screen.getByTestId('message-input'), { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserStorage();
  Element.prototype.scrollIntoView = () => {};
  mockManager.getChatState.mockResolvedValue({ draft: '', readPosition: null });
  mockManager.saveDraft.mockResolvedValue(true);
  mockManager.saveReadPosition.mockResolvedValue(true);
});

describe('HomeContent 聊天列宽', () => {
  it('消息、输入与工作区容器使用可调列宽变量', async () => {
    const { container } = render(
      <HomeHarness conversationId="c1" inputProps={{ onSend: vi.fn() }} />,
    );
    await waitFor(() => expect(inputValue()).toBe(''));
    const columns = [...container.querySelectorAll('div')].filter((el) =>
      el.className.includes('max-w-[var(--chat-column-width,920px)]'),
    );
    // 首页消息区 + 输入区（以及会话态的消息/工作区/输入区）均使用该列宽
    expect(columns.length).toBeGreaterThanOrEqual(2);
  });
});

describe('HomeContent 会话草稿', () => {
  it('同一站点的两个会话各自恢复草稿，未发送内容不进入 onSend', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) => ({
      draft: id === 'c1' ? '甲的草稿' : '',
      readPosition: null,
    }));
    const onSend = vi.fn();
    const { rerender } = render(<HomeHarness conversationId="c1" inputProps={{ onSend }} />);

    await waitFor(() => expect(inputValue()).toBe('甲的草稿'));

    rerender(<HomeHarness conversationId="c2" inputProps={{ onSend }} />);
    await waitFor(() => expect(inputValue()).toBe(''));
    typeText('乙的草稿');
    expect(inputValue()).toBe('乙的草稿');
    // 只是输入，没有发送：不会调用 onSend（草稿不进入消息历史/模型请求）
    expect(onSend).not.toHaveBeenCalled();

    rerender(<HomeHarness conversationId="c1" inputProps={{ onSend }} />);
    await waitFor(() => expect(inputValue()).toBe('甲的草稿'));

    rerender(<HomeHarness conversationId="c2" inputProps={{ onSend }} />);
    await waitFor(() => expect(inputValue()).toBe('乙的草稿'));
  });

  it('发送只清除当前会话的草稿', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) => ({
      draft: id === 'c1' ? '甲草稿' : '乙草稿',
      readPosition: null,
    }));
    const onSend = vi.fn().mockReturnValue(true);
    const { rerender } = render(<HomeHarness conversationId="c1" inputProps={{ onSend }} />);

    await waitFor(() => expect(inputValue()).toBe('甲草稿'));
    fireEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('甲草稿');
    expect(inputValue()).toBe('');
    await waitFor(() => expect(mockManager.saveDraft).toHaveBeenCalledWith('c1', ''));

    rerender(<HomeHarness conversationId="c2" inputProps={{ onSend }} />);
    await waitFor(() => expect(inputValue()).toBe('乙草稿'));

    rerender(<HomeHarness conversationId="c1" inputProps={{ onSend }} />);
    await waitFor(() => expect(inputValue()).toBe(''));
  });

  it('发送未被接受时保留草稿', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '保留我', readPosition: null });
    const onSend = vi.fn().mockReturnValue(false);
    render(<HomeHarness conversationId="c1" inputProps={{ onSend }} />);

    await waitFor(() => expect(inputValue()).toBe('保留我'));
    fireEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledOnce();
    expect(inputValue()).toBe('保留我');
  });

  it('发送清空后，迟到的载入结果不得回填已清除文本', async () => {
    const pending = deferred<{ draft: string; readPosition: null }>();
    mockManager.getChatState.mockReturnValue(pending.promise);
    const onSend = vi.fn().mockReturnValue(true);
    render(<HomeHarness conversationId="c1" inputProps={{ onSend }} />);

    typeText('要发送的内容');
    fireEvent.click(screen.getByTestId('send-button'));
    expect(inputValue()).toBe('');

    await act(async () => {
      pending.resolve({ draft: '很久以前的草稿', readPosition: null });
    });

    await waitFor(() => expect(inputValue()).toBe(''));
    expect(mockManager.saveDraft).not.toHaveBeenCalledWith('c1', '很久以前的草稿');
  });

  it('切换会话时清空 @ 标签选择，不把上一会话的显式上下文带入新会话', async () => {
    const availableTabs = [{ id: 1, title: '标签一', url: 'https://one.test/' }];
    const { rerender } = render(<HomeHarness conversationId="c1" inputProps={{ availableTabs }} />);

    typeText('@');
    fireEvent.click(screen.getByTestId('mention-tab-option'));
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);

    rerender(<HomeHarness conversationId="c2" inputProps={{ availableTabs }} />);

    await waitFor(() => expect(screen.queryAllByTestId('mention-tab-chip')).toHaveLength(0));
    await waitFor(() => expect(inputValue()).toBe(''));
  });

  it('建议词的发送未被接受时落到草稿，避免点击后毫无反馈', async () => {
    const onSend = vi.fn().mockReturnValue(false);
    const provider = {
      id: 'p1',
      name: 'Provider',
      apiKey: '',
      isLocal: true,
      models: { m1: { id: 'm1', name: 'm1' } },
      defaultModelId: 'm1',
    };
    render(
      <HomeHarness conversationId="c1" isHome activeProvider={provider} inputProps={{ onSend }} />,
    );
    await waitFor(() => expect(inputValue()).toBe(''));

    fireEvent.click(screen.getAllByTestId('suggestion-card')[0]!);

    expect(onSend).toHaveBeenCalledOnce();
    await waitFor(() => expect(inputValue().length).toBeGreaterThan(0));
  });

  it('首次发送（尚未创建会话）创建失败时保留草稿与 @', async () => {
    const pending = deferred<boolean>();
    const availableTabs = [{ id: 1, title: '标签一', url: 'https://one.test/' }];
    const onSend = vi.fn().mockReturnValue(pending.promise);
    render(<HomeHarness conversationId={null} isHome inputProps={{ onSend, availableTabs }} />);

    typeText('@');
    fireEvent.click(screen.getByTestId('mention-tab-option'));
    typeText('首条问题');
    fireEvent.click(screen.getByTestId('send-button'));

    expect(inputValue()).toBe('首条问题');
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);

    await act(async () => {
      pending.resolve(false);
    });

    expect(inputValue()).toBe('首条问题');
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);
  });

  it('首页发送第一条消息切到聊天流时，不会把刚发送的文本读回输入框', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '旧草稿', readPosition: null });
    const onSend = vi.fn().mockReturnValue(true);
    const { rerender } = render(<HomeHarness conversationId="c1" isHome inputProps={{ onSend }} />);
    await waitFor(() => expect(inputValue()).toBe('旧草稿'));

    typeText('已发送的新消息');
    fireEvent.click(screen.getByTestId('send-button'));
    expect(inputValue()).toBe('');

    const messages: UIMessage[] = [
      { id: 'm1', role: 'user', content: '已发送的新消息', timestamp: 1 },
    ];
    // 同一会话从首页形态切到聊天形态：草稿状态只持有一次，不重新读库回填
    rerender(
      <HomeHarness
        conversationId="c1"
        isHome={false}
        messages={messages}
        inputProps={{ onSend }}
      />,
    );

    await waitFor(() => expect(screen.getByText('已发送的新消息')).toBeDefined());
    expect(inputValue()).toBe('');
    expect(mockManager.getChatState).toHaveBeenCalledTimes(1);
  });
});

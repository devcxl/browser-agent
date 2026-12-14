import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── 会话管理 mock：用真实草稿 hook，只替换持久化读写 ──

const mockManager = vi.hoisted(() => ({
  getChatState: vi.fn(),
  saveDraft: vi.fn(),
  saveReadPosition: vi.fn(),
}));

vi.mock('@/conversation', () => ({
  ConversationManager: vi.fn(() => mockManager),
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

import { ConversationMessageInput } from '../components/ConversationMessageInput';
import { mockBrowserStorage } from './test-utils';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type ComposerProps = React.ComponentProps<typeof ConversationMessageInput>;

function renderComposer(conversationId: string | null, overrides: Partial<ComposerProps> = {}) {
  const ui = (id: string | null) => (
    <ConversationMessageInput
      conversationId={id}
      onSend={vi.fn()}
      onAbort={vi.fn()}
      disabled={false}
      isRunning={false}
      providers={[]}
      {...overrides}
    />
  );
  const utils = render(ui(conversationId));
  return { ...utils, rerenderTo: (id: string | null) => utils.rerender(ui(id)) };
}

function inputValue(): string {
  return (screen.getByTestId('message-input') as HTMLTextAreaElement).value;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserStorage();
  mockManager.getChatState.mockResolvedValue({ draft: '', readPosition: null });
  mockManager.saveDraft.mockResolvedValue(true);
  mockManager.saveReadPosition.mockResolvedValue(true);
});

describe('ConversationMessageInput', () => {
  it('同一站点的两个会话各自恢复草稿，未发送内容不进入 onSend', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) => ({
      draft: id === 'c1' ? '甲的草稿' : '',
      readPosition: null,
    }));
    const onSend = vi.fn();
    const { rerenderTo } = renderComposer('c1', { onSend });

    await waitFor(() => expect(inputValue()).toBe('甲的草稿'));

    rerenderTo('c2');
    await waitFor(() => expect(inputValue()).toBe(''));
    fireEvent.change(screen.getByTestId('message-input'), { target: { value: '乙的草稿' } });
    expect(inputValue()).toBe('乙的草稿');
    // 只是输入，没有发送：不会调用 onSend（草稿不进入消息历史/模型请求）
    expect(onSend).not.toHaveBeenCalled();

    rerenderTo('c1');
    await waitFor(() => expect(inputValue()).toBe('甲的草稿'));

    rerenderTo('c2');
    await waitFor(() => expect(inputValue()).toBe('乙的草稿'));
  });

  it('发送只清除当前会话的草稿', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) => ({
      draft: id === 'c1' ? '甲草稿' : '乙草稿',
      readPosition: null,
    }));
    const onSend = vi.fn().mockReturnValue(true);
    const { rerenderTo } = renderComposer('c1', { onSend });

    await waitFor(() => expect(inputValue()).toBe('甲草稿'));
    fireEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('甲草稿');
    expect(inputValue()).toBe('');
    await waitFor(() => expect(mockManager.saveDraft).toHaveBeenCalledWith('c1', ''));

    rerenderTo('c2');
    await waitFor(() => expect(inputValue()).toBe('乙草稿'));

    rerenderTo('c1');
    await waitFor(() => expect(inputValue()).toBe(''));
  });

  it('发送未被接受时保留草稿', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '保留我', readPosition: null });
    const onSend = vi.fn().mockReturnValue(false);
    renderComposer('c1', { onSend });

    await waitFor(() => expect(inputValue()).toBe('保留我'));
    fireEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledOnce();
    expect(inputValue()).toBe('保留我');
  });

  it('切换会话时清空 @ 标签选择，不把上一会话的显式上下文带入新会话', async () => {
    const { rerenderTo } = renderComposer('c1', {
      availableTabs: [{ id: 1, title: '标签一', url: 'https://one.test/' }],
    });

    fireEvent.change(screen.getByTestId('message-input'), { target: { value: '@' } });
    fireEvent.click(screen.getByTestId('mention-tab-option'));
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);

    rerenderTo('c2');
    await waitFor(() => expect(screen.queryAllByTestId('mention-tab-chip')).toHaveLength(0));
    await waitFor(() => expect(inputValue()).toBe(''));
  });

  it('发送清空后，迟到的历史载入结果不得回填已清除文本', async () => {
    const pending = deferred<{ draft: string; readPosition: null }>();
    mockManager.getChatState.mockReturnValue(pending.promise);
    const onSend = vi.fn().mockReturnValue(true);
    renderComposer('c1', { onSend });

    fireEvent.change(screen.getByTestId('message-input'), { target: { value: '要发送的内容' } });
    fireEvent.click(screen.getByTestId('send-button'));
    expect(inputValue()).toBe('');

    await act(async () => {
      pending.resolve({ draft: '很久以前的草稿', readPosition: null });
    });

    await waitFor(() => expect(inputValue()).toBe(''));
    expect(mockManager.saveDraft).not.toHaveBeenCalledWith('c1', '很久以前的草稿');
  });
});

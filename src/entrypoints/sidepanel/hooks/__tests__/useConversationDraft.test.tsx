import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ── 会话管理 mock：用真实 hook + 受控的异步返回复现载入/写入竞争 ──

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

import {
  readActiveConversationDraft,
  transferConversationDraft,
  useConversationDraft,
} from '../useConversationDraft';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function DraftHarness({ conversationId }: { conversationId: string | null }) {
  const { draft, setDraft } = useConversationDraft(conversationId);
  return (
    <div>
      <div data-testid="draft">{draft}</div>
      <input
        data-testid="draft-input"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="button" data-testid="clear" onClick={() => setDraft('')}>
        clear
      </button>
    </div>
  );
}

function type(text: string) {
  fireEvent.change(screen.getByTestId('draft-input'), { target: { value: text } });
}

function draftText() {
  return screen.getByTestId('draft').textContent;
}

/** 推进去抖写入并让串行写入链跑完 */
async function flushWrites() {
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockManager.getChatState.mockResolvedValue({ draft: '', readPosition: null });
  mockManager.saveDraft.mockResolvedValue(true);
  mockManager.saveReadPosition.mockResolvedValue(true);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useConversationDraft', () => {
  it('切换会话时载入该会话保存的草稿', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '写了一半', readPosition: null });
    render(<DraftHarness conversationId="c1" />);

    await act(async () => {});

    expect(draftText()).toBe('写了一半');
  });

  it('没有草稿的旧会话显示空草稿，仍可继续输入并落库', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '', readPosition: null });
    render(<DraftHarness conversationId="legacy" />);
    await act(async () => {});

    expect(draftText()).toBe('');
    type('新的问题');
    await flushWrites();

    expect(mockManager.saveDraft).toHaveBeenLastCalledWith('legacy', '新的问题');
  });

  it('同一站点的两个会话各自恢复草稿，往返不串文本', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) =>
      id === 'c1' ? { draft: '甲草稿', readPosition: null } : { draft: '', readPosition: null },
    );
    const { rerender } = render(<DraftHarness conversationId="c1" />);
    await act(async () => {});
    expect(draftText()).toBe('甲草稿');

    rerender(<DraftHarness conversationId="c2" />);
    await act(async () => {});
    expect(draftText()).toBe('');
    type('乙草稿');
    await flushWrites();

    rerender(<DraftHarness conversationId="c1" />);
    await act(async () => {});
    expect(draftText()).toBe('甲草稿');

    rerender(<DraftHarness conversationId="c2" />);
    await act(async () => {});
    expect(draftText()).toBe('乙草稿');
  });

  it('载入结果晚于用户输入时，不回填旧草稿', async () => {
    const pending = deferred<{ draft: string; readPosition: null }>();
    mockManager.getChatState.mockReturnValue(pending.promise);
    render(<DraftHarness conversationId="c1" />);

    type('用户先输入');
    await act(async () => {
      pending.resolve({ draft: '旧草稿', readPosition: null });
    });
    await flushWrites();

    expect(draftText()).toBe('用户先输入');
  });

  it('发送清空后，迟到的载入结果不得回填已清除草稿', async () => {
    const pending = deferred<{ draft: string; readPosition: null }>();
    mockManager.getChatState.mockReturnValue(pending.promise);
    render(<DraftHarness conversationId="c1" />);

    type('要发送的内容');
    fireEvent.click(screen.getByTestId('clear'));
    await act(async () => {
      pending.resolve({ draft: '很久以前的草稿', readPosition: null });
    });
    await flushWrites();

    expect(draftText()).toBe('');
    // 写入的最终值只能是清除后的空串，不能把旧文本写回存储
    expect(mockManager.saveDraft).toHaveBeenLastCalledWith('c1', '');
  });

  it('清空草稿只影响对应会话', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) => ({
      draft: id === 'c1' ? '甲草稿' : '乙草稿',
      readPosition: null,
    }));
    const { rerender } = render(<DraftHarness conversationId="c1" />);
    await act(async () => {});
    fireEvent.click(screen.getByTestId('clear'));
    await flushWrites();

    rerender(<DraftHarness conversationId="c2" />);
    await act(async () => {});
    expect(draftText()).toBe('乙草稿');
  });

  it('连续输入只按去抖写入最后一次文本', async () => {
    render(<DraftHarness conversationId="c1" />);
    await act(async () => {});

    type('a');
    type('ab');
    type('abc');
    await flushWrites();

    expect(mockManager.saveDraft).toHaveBeenCalledTimes(1);
    expect(mockManager.saveDraft).toHaveBeenCalledWith('c1', 'abc');
  });

  it('切换会话时立即落盘上一会话的最后输入，不丢草稿', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '', readPosition: null });
    const { rerender } = render(<DraftHarness conversationId="c1" />);
    await act(async () => {});

    type('还没到去抖时间');
    rerender(<DraftHarness conversationId="c2" />);
    await act(async () => {});

    expect(mockManager.saveDraft).toHaveBeenCalledWith('c1', '还没到去抖时间');
  });

  it('慢写入串行排队：旧写入完成前不发出新值，最终以最新文本落库', async () => {
    const first = deferred<boolean>();
    mockManager.saveDraft.mockReturnValueOnce(first.promise).mockResolvedValue(true);
    render(<DraftHarness conversationId="c1" />);
    await act(async () => {});

    type('first');
    await flushWrites();
    expect(mockManager.saveDraft).toHaveBeenCalledTimes(1);

    type('second');
    await flushWrites();
    // 旧写入未完成前不并发发出，避免乱序覆盖
    expect(mockManager.saveDraft).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve(true);
    });
    await flushWrites();

    expect(mockManager.saveDraft).toHaveBeenCalledTimes(2);
    expect(mockManager.saveDraft).toHaveBeenLastCalledWith('c1', 'second');
  });

  it('写入失败只告警，不阻断后续保存', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockManager.saveDraft.mockRejectedValueOnce(new Error('quota')).mockResolvedValue(true);
    render(<DraftHarness conversationId="c1" />);
    await act(async () => {});

    type('first');
    await flushWrites();
    type('second');
    await flushWrites();

    expect(warn).toHaveBeenCalled();
    expect(mockManager.saveDraft).toHaveBeenLastCalledWith('c1', 'second');
    warn.mockRestore();
  });

  it('卸载时落盘尚未写入的草稿', async () => {
    const { unmount } = render(<DraftHarness conversationId="c1" />);
    await act(async () => {});
    type('关闭前输入');
    unmount();
    await act(async () => {});

    expect(mockManager.saveDraft).toHaveBeenCalledWith('c1', '关闭前输入');
  });

  it('尚未创建会话时草稿只保留在内存，不写入存储', async () => {
    render(<DraftHarness conversationId={null} />);
    await act(async () => {});

    type('还没选会话');
    await flushWrites();

    expect(draftText()).toBe('还没选会话');
    expect(mockManager.getChatState).not.toHaveBeenCalled();
    expect(mockManager.saveDraft).not.toHaveBeenCalled();
  });

  it('首页未创建会话时的草稿可一次性交接给新视图，并在读取时取到最新文本', async () => {
    const first = render(<DraftHarness conversationId={null} />);
    await act(async () => {});
    type('首页未发送草稿');
    expect(readActiveConversationDraft()).toEqual({
      conversationId: null,
      text: '首页未发送草稿',
    });

    act(() => {
      transferConversationDraft(null, '首页未发送草稿');
    });
    expect(draftText()).toBe('首页未发送草稿');
    first.unmount();

    // 一次性消费：新挂载的无会话视图不会再次领到同一份旧草稿
    render(<DraftHarness conversationId={null} />);
    await act(async () => {});
    expect(draftText()).toBe('');
  });

  it('临时草稿按会话隔离：目标会话尚未挂载时保留，切过去才一次性恢复', async () => {
    const { rerender } = render(<DraftHarness conversationId="c1" />);
    await act(async () => {});
    act(() => {
      transferConversationDraft('c2', '只给 c2 的草稿');
    });
    expect(draftText()).toBe('');

    rerender(<DraftHarness conversationId="c2" />);
    await act(async () => {});
    expect(draftText()).toBe('只给 c2 的草稿');

    rerender(<DraftHarness conversationId="c1" />);
    await act(async () => {});
    expect(draftText()).toBe('');
  });
});

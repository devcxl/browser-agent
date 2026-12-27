import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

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

import { useConversationReadPosition } from '../useConversationReadPosition';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function at(scrollTop: number, atBottom = false) {
  return { scrollTop, atBottom };
}

function PositionHarness({ conversationId }: { conversationId: string | null }) {
  const { position, ready, save } = useConversationReadPosition(conversationId);
  return (
    <div>
      <div data-testid="position">
        {position ? `${position.scrollTop}:${position.atBottom}` : 'none'}
      </div>
      <div data-testid="ready">{String(ready)}</div>
      <button type="button" data-testid="scroll-50" onClick={() => save(at(50))}>
        scroll-50
      </button>
      <button type="button" data-testid="scroll-200" onClick={() => save(at(200, true))}>
        scroll-200
      </button>
    </div>
  );
}

function positionText() {
  return screen.getByTestId('position').textContent;
}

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

describe('useConversationReadPosition', () => {
  it('切换会话时恢复保存的阅读位置', async () => {
    mockManager.getChatState.mockResolvedValue({ draft: '', readPosition: at(320) });
    render(<PositionHarness conversationId="c1" />);

    await act(async () => {});

    expect(positionText()).toBe('320:false');
    expect(screen.getByTestId('ready').textContent).toBe('true');
  });

  it('没有阅读记录的旧会话返回 null 并标记已就绪（默认到底部）', async () => {
    render(<PositionHarness conversationId="legacy" />);
    await act(async () => {});

    expect(positionText()).toBe('none');
    expect(screen.getByTestId('ready').textContent).toBe('true');
  });

  it('同一站点的两个会话各自恢复阅读位置', async () => {
    mockManager.getChatState.mockImplementation(async (id: string) => ({
      draft: '',
      readPosition: id === 'c1' ? at(100) : at(300),
    }));
    const { rerender } = render(<PositionHarness conversationId="c1" />);
    await act(async () => {});
    expect(positionText()).toBe('100:false');

    rerender(<PositionHarness conversationId="c2" />);
    await act(async () => {});
    expect(positionText()).toBe('300:false');

    rerender(<PositionHarness conversationId="c1" />);
    await act(async () => {});
    expect(positionText()).toBe('100:false');
  });

  it('用户先滚动时，迟到的载入结果不覆盖当前阅读位置', async () => {
    const pending = deferred<{ draft: string; readPosition: ReturnType<typeof at> }>();
    mockManager.getChatState.mockReturnValue(pending.promise);
    render(<PositionHarness conversationId="c1" />);

    fireEvent.click(screen.getByTestId('scroll-50'));
    await act(async () => {
      pending.resolve({ draft: '', readPosition: at(900) });
    });
    await flushWrites();

    expect(positionText()).toBe('50:false');
  });

  it('滚动按去抖写入对应会话，不并发产生多条写入', async () => {
    render(<PositionHarness conversationId="c1" />);
    await act(async () => {});

    fireEvent.click(screen.getByTestId('scroll-50'));
    fireEvent.click(screen.getByTestId('scroll-200'));
    await flushWrites();

    expect(mockManager.saveReadPosition).toHaveBeenCalledTimes(1);
    expect(mockManager.saveReadPosition).toHaveBeenCalledWith('c1', at(200, true));
  });

  it('切换会话时立即落盘上一会话的阅读位置', async () => {
    const { rerender } = render(<PositionHarness conversationId="c1" />);
    await act(async () => {});

    fireEvent.click(screen.getByTestId('scroll-50'));
    rerender(<PositionHarness conversationId="c2" />);
    await act(async () => {});

    expect(mockManager.saveReadPosition).toHaveBeenCalledWith('c1', at(50));
  });

  it('载入失败时保守回退到无记录并告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockManager.getChatState.mockRejectedValue(new Error('db closed'));
    render(<PositionHarness conversationId="c1" />);
    await act(async () => {});

    expect(positionText()).toBe('none');
    expect(screen.getByTestId('ready').textContent).toBe('true');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('尚未创建会话时滚动只在内存中，不写入存储', async () => {
    render(<PositionHarness conversationId={null} />);
    await act(async () => {});

    fireEvent.click(screen.getByTestId('scroll-50'));
    await flushWrites();

    expect(mockManager.getChatState).not.toHaveBeenCalled();
    expect(mockManager.saveReadPosition).not.toHaveBeenCalled();
  });
});

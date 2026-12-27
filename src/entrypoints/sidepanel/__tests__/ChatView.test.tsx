import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ChatView } from '../components/ChatView';
import { mockBrowserStorage } from './test-utils';
import type { UIMessage } from '../types';

const MESSAGES: UIMessage[] = [
  { id: 'm1', role: 'user', content: '你好', timestamp: 1, status: 'complete' },
  {
    id: 'm2',
    role: 'assistant',
    content: '你好，有什么可以帮你？',
    timestamp: 2,
    status: 'complete',
  },
];

function scrollContainer(): HTMLElement {
  return screen.getByTestId('chat-scroll-container');
}

function wrappedRender(ui: React.ReactElement) {
  return render(ui);
}

beforeEach(() => {
  mockBrowserStorage();
  // jsdom 不支持 scrollIntoView
  Element.prototype.scrollIntoView = () => {};
  // jsdom 没有布局：给出固定的可视高度与内容高度，便于验证恢复/上报
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get: () => 2000,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
});

afterEach(() => {
  // 原型钩子只服务本文件：还原，避免后续同文件用例依赖假布局
  delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight;
  delete (HTMLElement.prototype as { clientHeight?: unknown }).clientHeight;
});

describe('ChatView', () => {
  it('renders scroll container with expected classes', () => {
    const { container } = wrappedRender(<ChatView messages={[]} />);
    const scrollContainer = container.firstChild as HTMLElement;
    expect(scrollContainer.className).toContain('flex-1');
    expect(scrollContainer.className).toContain('overflow-y-auto');
    expect(scrollContainer.className).toContain('max-w-[var(--chat-column-width,920px)]');
  });

  it('message list does NOT contain max-w-3xl', () => {
    const { container } = wrappedRender(<ChatView messages={[]} />);
    // The inner message-list div should not have max-w-3xl
    const messageList = container.querySelector('.flex-1 > div') as HTMLElement;
    expect(messageList).toBeDefined();
    expect(messageList.className).not.toContain('max-w-3xl');
  });

  it('message list keeps core layout classes', () => {
    const { container } = wrappedRender(<ChatView messages={[]} />);
    const messageList = container.querySelector('.flex-1 > div') as HTMLElement;
    expect(messageList.className).toContain('w-full');
    expect(messageList.className).toContain('mx-auto');
    expect(messageList.className).toContain('flex');
    expect(messageList.className).toContain('flex-col');
    expect(messageList.className).toContain('gap-3');
  });

  it('renders empty state when no messages', () => {
    wrappedRender(<ChatView messages={[]} />);
    // 标准 i18n（browser.i18n mock）渲染 chat.emptyState 的翻译文本
    expect(screen.getByText('开始对话，发送消息给 Browser Agent')).toBeDefined();
  });

  it('renders messages', () => {
    const msg: UIMessage = {
      id: '1',
      role: 'user',
      content: 'hello',
      timestamp: Date.now(),
      status: 'complete',
    };
    wrappedRender(<ChatView messages={[msg]} />);
    expect(screen.getByText('hello')).toBeDefined();
  });

  it('renders multiple messages', () => {
    const msgs: UIMessage[] = [
      { id: '1', role: 'user', content: 'hi', timestamp: Date.now(), status: 'complete' },
      {
        id: '2',
        role: 'assistant',
        content: 'hello there',
        timestamp: Date.now(),
        status: 'complete',
      },
    ];
    wrappedRender(<ChatView messages={msgs} />);
    expect(screen.getByText('hi')).toBeDefined();
    expect(screen.getByText('hello there')).toBeDefined();
  });

  it('按偏好 minimal 隐藏工具调用，只保留回复', async () => {
    const { storage } = mockBrowserStorage();
    storage.preferences = {
      theme: 'system',
      sidebarExpanded: true,
      chatDetailLevel: 'minimal',
    };

    const msg: UIMessage = {
      id: 'pref-1',
      role: 'assistant',
      parts: [
        { type: 'text', text: '已完成' },
        {
          type: 'dynamic-tool',
          toolCallId: 'pref-tool-1',
          toolName: 'tabs_query',
          state: 'output-available',
          input: {},
          output: {},
        },
      ] as any,
      timestamp: Date.now(),
    };

    wrappedRender(<ChatView messages={[msg]} />);

    await waitFor(() => expect(screen.queryByText('tabs_query')).toBeNull());
    expect(screen.getByText('已完成')).toBeDefined();
  });
});

describe('ChatView 嵌入浮窗留白与气泡复用', () => {
  it('嵌入模式仅收紧消息外层留白，气泡结构与配色继续复用 MessageBubble', () => {
    const { container, unmount } = render(<ChatView messages={MESSAGES} embedded />);
    const embeddedScroll = screen.getByTestId('chat-scroll-container');
    expect(embeddedScroll.className).toContain('px-2.5');
    expect(embeddedScroll.className).toContain('pt-3');
    expect(embeddedScroll.className).toContain('pb-2');
    expect(embeddedScroll.className).not.toContain('sm:px-7');

    const bubbles = screen.getAllByTestId('message-bubble');
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0]!.className).toContain('justify-end');
    expect(bubbles[1]!.className).toContain('justify-start');
    // 气泡本体沿用既有 MessageBubble 配色/圆角（未另做嵌入气泡样式）
    const userBubbleText = screen.getByText('你好');
    const userBubble = userBubbleText.closest('.rounded-2xl') as HTMLElement;
    expect(userBubble.className).toContain('bg-primary');
    expect(userBubble.className).toContain('text-on-primary');
    const assistantBubbleText = screen.getByText('你好，有什么可以帮你？');
    const assistantBubble = assistantBubbleText.closest('.rounded-2xl') as HTMLElement;
    expect(assistantBubble.className).toContain('bg-surface-soft');
    expect(assistantBubble.className).toContain('text-ink');
    unmount();

    render(<ChatView messages={MESSAGES} />);
    const normalScroll = screen.getByTestId('chat-scroll-container');
    expect(normalScroll.className).toContain('px-4');
    expect(normalScroll.className).toContain('sm:px-7');
    expect(normalScroll.className).toContain('pt-5');
    expect(container).toBeDefined();
  });
});

// ── 会话级阅读位置 ──────────────────────────────────

describe('ChatView 阅读位置', () => {
  it('切换会话时恢复保存的阅读位置（不强制回到底部）', () => {
    wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 640, atBottom: false }}
      />,
    );

    expect(scrollContainer().scrollTop).toBe(640);
  });

  it('没有阅读记录（旧会话）时停在底部', () => {
    wrappedRender(<ChatView messages={MESSAGES} conversationId="legacy" readPosition={null} />);

    expect(scrollContainer().scrollTop).toBe(2000);
  });

  it('记录标记为底部时按底部恢复，容忍内容高度变化', () => {
    wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 120, atBottom: true }}
      />,
    );

    expect(scrollContainer().scrollTop).toBe(2000);
  });

  it('不同会话各自恢复位置', () => {
    const { rerender } = wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 640, atBottom: false }}
      />,
    );
    expect(scrollContainer().scrollTop).toBe(640);

    rerender(
      <ChatView
        messages={MESSAGES}
        conversationId="c2"
        readPosition={{ scrollTop: 300, atBottom: false }}
      />,
    );
    expect(scrollContainer().scrollTop).toBe(300);
  });

  it('历史尚未载入或阅读位置未就绪时不恢复（避免按空会话滚动）', () => {
    const { rerender } = wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 640, atBottom: false }}
        messagesLoading
      />,
    );
    expect(scrollContainer().scrollTop).toBe(0);

    rerender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 640, atBottom: false }}
        messagesLoading={false}
        readPositionReady={false}
      />,
    );
    expect(scrollContainer().scrollTop).toBe(0);

    // 载入完成后恢复
    rerender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 640, atBottom: false }}
        messagesLoading={false}
        readPositionReady
      />,
    );
    expect(scrollContainer().scrollTop).toBe(640);
  });

  it('用户滚动时上报当前位置（含是否在底部）', async () => {
    const onReadPositionChange = vi.fn();
    wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={null}
        onReadPositionChange={onReadPositionChange}
      />,
    );

    const container = scrollContainer();
    act(() => {
      container.scrollTop = 320;
      fireEvent.scroll(container);
    });

    expect(onReadPositionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scrollTop: 320, atBottom: false }),
    );

    act(() => {
      container.scrollTop = 1450;
      fireEvent.scroll(container);
    });

    expect(onReadPositionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ scrollTop: 1450, atBottom: true }),
    );

    // 滚动事件在 jsdom 里可能延迟到测试结束后派发，先让挂起的更新结算
    await act(async () => {});
  });

  it('未传 conversationId 时保持原来的自动滚动行为', () => {
    wrappedRender(<ChatView messages={MESSAGES} />);
    const container = scrollContainer();
    act(() => {
      container.scrollTop = 0;
      fireEvent.scroll(container);
    });
    // 没有会话归属时不写入任何阅读位置
    expect(container.scrollTop).toBe(0);
  });

  it('阅读位置未就绪时的滚动不上报（避免程序化滚动作废已保存位置）', () => {
    const onReadPositionChange = vi.fn();
    const { rerender } = wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={null}
        readPositionReady={false}
        onReadPositionChange={onReadPositionChange}
      />,
    );

    act(() => {
      scrollContainer().scrollTop = 1450;
      fireEvent.scroll(scrollContainer());
    });
    expect(onReadPositionChange).not.toHaveBeenCalled();

    rerender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={null}
        readPositionReady
        onReadPositionChange={onReadPositionChange}
      />,
    );
    act(() => {
      scrollContainer().scrollTop = 1450;
      fireEvent.scroll(scrollContainer());
    });
    expect(onReadPositionChange).toHaveBeenCalledWith(
      expect.objectContaining({ scrollTop: 1450, atBottom: true }),
    );
  });

  it('历史仍在载入时不上报滚动', () => {
    const onReadPositionChange = vi.fn();
    wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        messagesLoading
        onReadPositionChange={onReadPositionChange}
      />,
    );

    act(() => {
      scrollContainer().scrollTop = 1450;
      fireEvent.scroll(scrollContainer());
    });

    expect(onReadPositionChange).not.toHaveBeenCalled();
  });

  it('恢复位置自身的滚动事件不上报，后续用户滚动仍上报', async () => {
    const onReadPositionChange = vi.fn();
    wrappedRender(
      <ChatView
        messages={MESSAGES}
        conversationId="c1"
        readPosition={{ scrollTop: 640, atBottom: false }}
        onReadPositionChange={onReadPositionChange}
      />,
    );

    // 恢复动作落在 640：紧邻的这条 scroll 事件属于程序化滚动
    act(() => {
      scrollContainer().scrollTop = 640;
      fireEvent.scroll(scrollContainer());
    });
    expect(onReadPositionChange).not.toHaveBeenCalled();

    // 用户滚动到别处：正常上报
    act(() => {
      scrollContainer().scrollTop = 300;
      fireEvent.scroll(scrollContainer());
    });
    expect(onReadPositionChange).toHaveBeenCalledWith(
      expect.objectContaining({ scrollTop: 300, atBottom: false }),
    );

    // 滚动事件在 jsdom 里可能延迟到测试结束后派发，先让挂起的更新结算
    await act(async () => {});
  });

  it('恢复历史阅读位置后，新到达的内容不会把视图拽回底部', () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const saved = { scrollTop: 640, atBottom: false };
    const { rerender } = wrappedRender(
      <ChatView messages={MESSAGES} conversationId="c1" readPosition={saved} />,
    );

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollContainer().scrollTop).toBe(640);

    rerender(
      <ChatView
        messages={[...MESSAGES, { id: 'm3', role: 'assistant', content: '新回复', timestamp: 3 }]}
        conversationId="c1"
        readPosition={saved}
      />,
    );

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollContainer().scrollTop).toBe(640);
    scrollIntoView.mockRestore();
  });
});

describe('ChatView 长会话滚动', () => {
  it('超过 100 条消息时滚动后仍渲染最新消息（不做固定行高虚拟裁剪）', () => {
    const many: UIMessage[] = Array.from({ length: 101 }, (_, i) => ({
      id: `m-${i}`,
      role: 'assistant',
      content: `消息 ${i}`,
      timestamp: i,
      status: 'complete',
    }));
    wrappedRender(<ChatView messages={many} />);
    const container = scrollContainer();

    act(() => {
      container.scrollTop = 2000;
      fireEvent.scroll(container);
    });

    expect(screen.getByText('消息 100')).toBeDefined();
  });

  it('位于底部时新消息到达会滚到底部', () => {
    const { rerender } = wrappedRender(<ChatView messages={MESSAGES} />);
    const container = scrollContainer();

    act(() => {
      container.scrollTop = 1400;
      fireEvent.scroll(container);
    });

    rerender(
      <ChatView
        messages={[...MESSAGES, { id: 'm3', role: 'assistant', content: '最新回复', timestamp: 3 }]}
      />,
    );

    expect(container.scrollTop).toBe(2000);
  });
});

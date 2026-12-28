import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PageTargetPageInfo } from '@/shared/types/page-target';
import type { ProviderConfig } from '@/shared/types';
import type { PageTargetControlProps } from '../components/PageTargetControl';
import { HomeHarness } from './helpers/home-harness';
import { mockBrowserStorage } from './test-utils';

const PROVIDER: ProviderConfig = {
  id: 'p1',
  name: 'Provider',
  apiKey: '',
  isLocal: true,
  models: { m1: { id: 'm1', name: 'Model 1' } },
  defaultModelId: 'm1',
};

const currentPage: PageTargetPageInfo = {
  tabId: 2,
  windowId: 10,
  title: 'Order',
  url: 'https://shop.example/order',
  active: true,
  operable: true,
};

function controlProps(overrides: Partial<PageTargetControlProps> = {}): PageTargetControlProps {
  return {
    currentPage,
    target: null,
    verification: null,
    verifying: false,
    runTarget: null,
    isRunning: false,
    candidates: [currentPage],
    loading: false,
    errorKey: null,
    onRefresh: vi.fn(),
    onPinTab: vi.fn().mockResolvedValue(true),
    onUnpin: vi.fn(),
    onLocate: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserStorage();
  Element.prototype.scrollIntoView = vi.fn();
});

function expectControlBeforeInput() {
  const control = screen.getByTestId('page-target-trigger');
  const input = screen.getByTestId('message-input');
  expect(control.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByTestId('page-target-bar')).toBeNull();
}

describe('HomeContent 操作网页控件接入', () => {
  it('首页与聊天流都在输入框顶部渲染同一个控件，+ 仍保留在底部工具栏', () => {
    const first = render(
      <HomeHarness conversationId={null} isHome pageTargetControlProps={controlProps()} />,
    );
    expectControlBeforeInput();
    expect(screen.getByTestId('add-context-button')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-control')).toBeInTheDocument();
    first.unmount();

    const second = render(
      <HomeHarness
        conversationId="conv-1"
        isHome={false}
        messages={[{ id: 'm1', role: 'user', content: 'hi' }]}
        pageTargetControlProps={controlProps()}
      />,
    );
    expectControlBeforeInput();
    expect(screen.getByTestId('add-context-button')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-control')).toBeInTheDocument();
    second.unmount();
  });

  it('嵌入形态接线：输入区增高、底部工具加大，消息区仅收紧外层留白', () => {
    render(
      <HomeHarness
        conversationId="conv-embedded"
        isHome={false}
        embedded
        messages={[{ id: 'm1', role: 'user', content: '你好' }]}
        pageTargetControlProps={controlProps()}
      />,
    );

    expect(screen.getByTestId('message-input')).toHaveAttribute('rows', '2');
    expect(screen.getByTestId('message-input').className).toContain('min-h-[54px]');
    expect(screen.getByTestId('add-context-button').className).toContain('w-10');
    expect(screen.getByTestId('send-button').className).toContain('w-10');
    const scroll = screen.getByTestId('chat-scroll-container');
    expect(scroll.className).toContain('px-2.5');
    expect(screen.getAllByTestId('message-bubble')).toHaveLength(1);
  });

  it('未传控件 props 时使用默认空状态渲染控件', () => {
    render(<HomeHarness conversationId={null} isHome />);
    expect(screen.getByTestId('page-target-control')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-trigger')).toHaveTextContent('选择操作网页');
  });

  it('打开操作网页弹层会关闭已打开的 @ 标签选择器', async () => {
    const user = userEvent.setup();
    render(
      <HomeHarness
        conversationId={null}
        isHome
        inputProps={{
          availableTabs: [{ id: 1, title: 'Tab One', url: 'https://one.test/' }],
        }}
        pageTargetControlProps={controlProps()}
      />,
    );

    await user.click(screen.getByTestId('add-context-button'));
    expect(screen.getByTestId('mention-tab-picker')).toBeInTheDocument();

    await user.click(screen.getByTestId('page-target-trigger'));
    await waitFor(() => expect(screen.queryByTestId('mention-tab-picker')).toBeNull());
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
  });

  it('在输入区打开模型菜单时收起操作网页弹层', async () => {
    const user = userEvent.setup();
    render(
      <HomeHarness
        conversationId={null}
        isHome
        inputProps={{
          providers: [PROVIDER],
          selectedProviderId: 'p1',
          selectedModelId: 'm1',
        }}
        pageTargetControlProps={controlProps()}
      />,
    );

    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();

    await user.click(screen.getByTestId('model-picker-trigger'));
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    expect(screen.getByTestId('model-picker-popover')).toBeInTheDocument();
  });
});

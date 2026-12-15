import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ConversationNav, groupConversationsByDate } from '../components/ConversationNav';
import type { ConversationSummary } from '../types';
import { mockBrowserStorage } from './test-utils';

beforeEach(() => {
  mockBrowserStorage();
});

const now = Date.now();
const conversations: ConversationSummary[] = [
  {
    id: 'camera',
    title: '挑选相机',
    updatedAt: now,
    siteHints: [
      { host: 'camera.example', title: '映像馆' },
      { host: 'shop.example', title: '商城' },
    ],
  },
  { id: 'flight', title: '查航班', updatedAt: now - 86_400_000 * 2 },
];

function renderNav(overrides: Partial<React.ComponentProps<typeof ConversationNav>> = {}) {
  const props: React.ComponentProps<typeof ConversationNav> = {
    conversations,
    activeId: 'camera',
    loading: false,
    error: null,
    mode: 'persistent',
    open: false,
    onClose: vi.fn(),
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onOpenSettings: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<ConversationNav {...props} />) };
}

describe('groupConversationsByDate', () => {
  it('按更新时间分为今天与更早，保留传入顺序', () => {
    const groups = groupConversationsByDate(conversations, new Date(now));
    expect(groups.map((group) => group.key)).toEqual(['today', 'earlier']);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['camera']);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['flight']);
  });

  it('空分组不返回', () => {
    expect(groupConversationsByDate([], new Date(now))).toEqual([]);
    expect(groupConversationsByDate([conversations[0]!], new Date(now)).map((g) => g.key)).toEqual([
      'today',
    ]);
  });
});

describe('ConversationNav', () => {
  it('常驻模式展示品牌、新建、最近会话分组与底部设置，不出现遮罩', () => {
    renderNav();

    expect(screen.getByTestId('conversation-nav')).toHaveAttribute('data-mode', 'persistent');
    expect(screen.getByText('BrowserAgent')).toBeInTheDocument();
    expect(screen.getByTestId('new-conversation-button')).toHaveTextContent('新建会话');
    expect(screen.getByText('今天')).toBeInTheDocument();
    expect(screen.getByText('更早')).toBeInTheDocument();
    expect(screen.getByText('挑选相机')).toBeInTheDocument();
    expect(screen.getByText('查航班')).toBeInTheDocument();
    expect(screen.getByTestId('settings-button')).toHaveTextContent('设置');
    expect(screen.queryByTestId('drawer-mask')).toBeNull();
    expect(screen.queryByTestId('conversation-nav-close')).toBeNull();
  });

  it('展示站点线索徽标；没有线索的旧会话仍可选择', async () => {
    const user = userEvent.setup();
    const { props } = renderNav();

    const hints = screen.getAllByTestId('conversation-site-hint');
    expect(hints.map((hint) => hint.textContent)).toEqual(['映', '商']);
    expect(hints[0]).toHaveAttribute('title', '相关站点：camera.example');

    await user.click(screen.getByText('查航班'));
    expect(props.onSelect).toHaveBeenCalledWith('flight');
  });

  it('点击会话只上报会话选择，不触发新建或设置动作', async () => {
    const user = userEvent.setup();
    const { props } = renderNav();

    await user.click(screen.getByText('查航班'));

    expect(props.onSelect).toHaveBeenCalledWith('flight');
    expect(props.onNew).not.toHaveBeenCalled();
    expect(props.onOpenSettings).not.toHaveBeenCalled();
  });

  it('高亮当前会话并展示底部设置入口', async () => {
    const user = userEvent.setup();
    const { props } = renderNav();

    const items = screen.getAllByTestId('conversation-item');
    expect(items[0]?.className).toContain('shadow-[inset_2px_0_0_var(--accent)]');
    expect(items[1]?.className).not.toContain('shadow-[inset_2px_0_0_var(--accent)]');
    expect(screen.getByTestId('brand-mark')).toBeInTheDocument();

    await user.click(screen.getByTestId('settings-button'));
    expect(props.onOpenSettings).toHaveBeenCalledOnce();
  });

  it('抽屉模式打开时显示遮罩与收起按钮，点击收起', async () => {
    const user = userEvent.setup();
    const { props } = renderNav({ mode: 'drawer', open: true });

    expect(screen.getByTestId('drawer-mask')).toBeInTheDocument();
    await user.click(screen.getByTestId('conversation-nav-close'));
    expect(props.onClose).toHaveBeenCalledOnce();

    await user.click(screen.getByTestId('drawer-mask'));
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it('抽屉关闭时移出视野且不可交互，常驻模式不受 open 影响', () => {
    const { rerender } = renderNav({ mode: 'drawer', open: false });
    let nav = screen.getByTestId('conversation-nav');
    expect(nav.style.transform).toContain('-100%');
    expect(nav.style.pointerEvents).toBe('none');
    expect(nav).toHaveAttribute('aria-hidden', 'true');
    expect(nav).toHaveAttribute('inert');

    rerender(
      <ConversationNav
        conversations={conversations}
        activeId="camera"
        loading={false}
        error={null}
        mode="persistent"
        open={false}
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    nav = screen.getByTestId('conversation-nav');
    expect(nav).toHaveAttribute('data-mode', 'persistent');
    expect(nav.style.pointerEvents).not.toBe('none');
    expect(nav).not.toHaveAttribute('aria-hidden');
  });

  it('新建、重命名与删除仍可用', async () => {
    const user = userEvent.setup();
    const { props } = renderNav();

    await user.click(screen.getByTestId('new-conversation-button'));
    expect(props.onNew).toHaveBeenCalledOnce();

    await user.click(screen.getAllByText('重命名')[0]!);
    const input = screen.getByDisplayValue('挑选相机');
    await user.clear(input);
    await user.type(input, '相机对比{Enter}');
    expect(props.onRename).toHaveBeenCalledWith('camera', '相机对比');

    await user.click(screen.getAllByText('删除')[0]!);
    expect(props.onDelete).toHaveBeenCalledWith('camera');
  });

  it('加载、错误与空状态不遮挡导航结构', () => {
    const { rerender } = renderNav({ conversations: [], loading: true });
    expect(screen.getByText('加载中...')).toBeInTheDocument();

    rerender(
      <ConversationNav
        conversations={[]}
        activeId={null}
        loading={false}
        error="读取失败"
        mode="persistent"
        open={false}
        onClose={vi.fn()}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );
    expect(screen.getByText('读取失败')).toBeInTheDocument();
    expect(screen.getByText('暂无会话')).toBeInTheDocument();
  });
});

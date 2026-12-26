import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SettingsNav } from '../components/SettingsNav';
import { mockBrowserStorage } from './test-utils';

beforeEach(() => {
  mockBrowserStorage();
});

function renderNav(overrides: Partial<React.ComponentProps<typeof SettingsNav>> = {}) {
  const props: React.ComponentProps<typeof SettingsNav> = {
    mode: 'persistent',
    open: false,
    onClose: vi.fn(),
    activeTab: 'appearance',
    onSelectTab: vi.fn(),
    onReturn: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<SettingsNav {...props} />) };
}

describe('SettingsNav', () => {
  it('常驻布局展示四组十项、当前分类高亮和底部返回会话', async () => {
    const user = userEvent.setup();
    const { props } = renderNav();

    expect(screen.getByTestId('settings-nav-shell')).toHaveAttribute('data-mode', 'persistent');
    const nav = screen.getByTestId('settings-nav');
    expect(nav).toHaveAttribute('aria-label', '设置');
    for (const group of ['界面与入口', '模型与能力', '代理与安全', '数据与隐私']) {
      expect(within(nav).getByText(group)).toBeInTheDocument();
    }
    const tabs = within(nav).getAllByTestId(/^settings-.*-tab$/);
    expect(tabs).toHaveLength(10);
    expect(screen.getByTestId('settings-appearance-tab')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('settings-data-tab')).not.toHaveAttribute('aria-current');

    // 底部返回会话：只上报动作，具体保存校验由上层完成
    const returnButton = screen.getByTestId('settings-return-button');
    expect(returnButton).toHaveTextContent('返回会话');
    await user.click(returnButton);
    expect(props.onReturn).toHaveBeenCalledOnce();

    // 常驻布局不出现抽屉遮罩与收起按钮
    expect(screen.queryByTestId('drawer-mask')).toBeNull();
    expect(screen.queryByTestId('conversation-nav-close')).toBeNull();
  });

  it('点击分类只上报分类键，不直接切换内容或返回', async () => {
    const user = userEvent.setup();
    const { props } = renderNav({ activeTab: 'agent' });

    await user.click(screen.getByTestId('settings-jev-tab'));

    expect(props.onSelectTab).toHaveBeenCalledWith('jev');
    expect(props.onReturn).not.toHaveBeenCalled();
    // 当前高亮由受控属性决定，点击后不会自行改写
    expect(screen.getByTestId('settings-agent-tab')).toHaveAttribute('aria-current', 'page');
  });

  it('抽屉模式打开时显示遮罩、收起与底部返回，收起只上报关闭', async () => {
    const user = userEvent.setup();
    const { props } = renderNav({ mode: 'drawer', open: true, activeTab: 'data' });

    expect(screen.getByTestId('drawer-mask')).toBeInTheDocument();
    expect(screen.getByTestId('settings-data-tab')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('settings-return-button')).toBeInTheDocument();

    await user.click(screen.getByTestId('conversation-nav-close'));
    expect(props.onClose).toHaveBeenCalledOnce();

    await user.click(screen.getByTestId('drawer-mask'));
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it('抽屉关闭时移出视野且不可交互，常驻模式不受 open 影响', () => {
    const { rerender } = renderNav({ mode: 'drawer', open: false });
    let shell = screen.getByTestId('settings-nav-shell');
    expect(shell).toHaveAttribute('aria-hidden', 'true');
    expect(shell).toHaveAttribute('inert');
    expect(shell.style.pointerEvents).toBe('none');

    rerender(
      <SettingsNav
        mode="persistent"
        open={false}
        onClose={vi.fn()}
        activeTab="appearance"
        onSelectTab={vi.fn()}
        onReturn={vi.fn()}
      />,
    );
    shell = screen.getByTestId('settings-nav-shell');
    expect(shell).toHaveAttribute('data-mode', 'persistent');
    expect(shell).not.toHaveAttribute('aria-hidden');
    expect(shell.style.pointerEvents).not.toBe('none');
  });
});

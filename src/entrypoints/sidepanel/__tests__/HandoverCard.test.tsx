import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HandoverCard } from '../components/HandoverCard';
import type { HandoverRequest } from '@/shared/types/handover';
import { createI18nMock } from '@/test/i18n-mock';

const request: HandoverRequest = {
  reason: 'login',
  instructions: '请在打开的页面完成登录，然后回到这里继续。',
  tabId: 12,
  tabTitle: '示例网站登录',
  tabUrl: 'https://example.com/login',
};

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

describe('HandoverCard', () => {
  it('没有接管请求时什么都不渲染', () => {
    const { container } = render(
      <HandoverCard request={null} onComplete={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('展示原因、目标标签与操作说明', () => {
    render(<HandoverCard request={request} onComplete={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByTestId('handover-card')).toBeInTheDocument();
    expect(screen.getByTestId('handover-reason')).toHaveTextContent('登录');
    expect(screen.getByTestId('handover-target')).toHaveTextContent('示例网站登录');
    expect(screen.getByTestId('handover-target')).toHaveTextContent('https://example.com/login');
    expect(screen.getByTestId('handover-instructions')).toHaveTextContent('请在打开的页面完成登录');
  });

  it('原因取自请求，映射为对应文案', () => {
    render(
      <HandoverCard
        request={{ ...request, reason: 'captcha' }}
        onComplete={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByTestId('handover-reason')).toHaveTextContent('人机验证');
  });

  it('目标标签缺少标题/URL 时给出占位文案', () => {
    render(
      <HandoverCard
        request={{ reason: 'other', instructions: '请手动完成' }}
        onComplete={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByTestId('handover-target')).toHaveTextContent('当前标签页');
    expect(screen.queryByTestId('handover-focus-tab')).not.toBeInTheDocument();
  });

  it('点击「我已完成，继续」触发完成回调', async () => {
    const onComplete = vi.fn();
    render(<HandoverCard request={request} onComplete={onComplete} onCancel={vi.fn()} />);

    await userEvent.click(screen.getByTestId('handover-complete'));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('点击「取消任务」触发取消回调', async () => {
    const onCancel = vi.fn();
    render(<HandoverCard request={request} onComplete={vi.fn()} onCancel={onCancel} />);

    await userEvent.click(screen.getByTestId('handover-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('有 tabId 且提供切换回调时可切换到目标标签', async () => {
    const onFocusTab = vi.fn();
    render(
      <HandoverCard
        request={request}
        onComplete={vi.fn()}
        onCancel={vi.fn()}
        onFocusTab={onFocusTab}
      />,
    );

    await userEvent.click(screen.getByTestId('handover-focus-tab'));
    expect(onFocusTab).toHaveBeenCalledWith(request);
  });

  it('嵌入 iframe 时同一组件渲染结果一致（无 embedded 分支）', () => {
    window.history.replaceState({}, '', '/?embedded=1');
    try {
      render(<HandoverCard request={request} onComplete={vi.fn()} onCancel={vi.fn()} />);
      expect(screen.getByTestId('handover-card')).toBeInTheDocument();
      expect(screen.getByTestId('handover-complete')).toBeInTheDocument();
      expect(screen.getByTestId('handover-cancel')).toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('作为布局内卡片渲染，不固定覆盖输入区，长说明内部滚动', () => {
    render(<HandoverCard request={request} onComplete={vi.fn()} onCancel={vi.fn()} />);
    const card = screen.getByTestId('handover-card');
    expect(card.className).not.toMatch(/\bfixed\b/);
    expect(card.className).not.toMatch(/\bz-40\b/);
    expect(screen.getByTestId('handover-instructions').className).toContain('overflow-y-auto');
  });

  it('声明为非模态区域，用户仍可与浏览器页面交互', () => {
    render(<HandoverCard request={request} onComplete={vi.fn()} onCancel={vi.fn()} />);
    const card = screen.getByTestId('handover-card');
    expect(card).toHaveAttribute('role', 'region');
    expect(card).toHaveAttribute('aria-live', 'polite');
  });
});

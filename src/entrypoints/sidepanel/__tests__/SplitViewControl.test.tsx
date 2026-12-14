import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SplitViewControl } from '../components/SplitViewControl';
import { SplitViewNotice } from '../components/SplitViewNotice';
import { createI18nMock } from '@/test/i18n-mock';

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

function renderControl(overrides: Partial<React.ComponentProps<typeof SplitViewControl>> = {}) {
  const props: React.ComponentProps<typeof SplitViewControl> = {
    capability: { supported: true },
    canOpen: true,
    canExit: false,
    busy: false,
    onOpen: vi.fn(),
    onExit: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<SplitViewControl {...props} />) };
}

describe('SplitViewControl', () => {
  it('有有效目标时点按并排请求后台创建', async () => {
    const user = userEvent.setup();
    const { props } = renderControl();

    await user.click(screen.getByTestId('split-view-open'));

    expect(props.onOpen).toHaveBeenCalledOnce();
    expect(screen.getByTestId('split-view-open')).toHaveAttribute(
      'title',
      '在浏览器原生分屏中与原网页并排',
    );
  });

  it('没有有效目标时禁用并说明先选择网页', () => {
    renderControl({ canOpen: false });

    const button = screen.getByTestId('split-view-open');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '请先选择要并排的网页');
  });

  it('不支持环境保留可点击按钮，点击后由提示条说明原因', async () => {
    const user = userEvent.setup();
    const { props } = renderControl({
      capability: { supported: false, reason: 'unsupported' },
      canOpen: false,
    });

    const button = screen.getByTestId('split-view-open');
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('title', '当前浏览器不支持自动分屏，可用悬浮聊天或工具栏标签页');

    await user.click(button);
    expect(props.onOpen).toHaveBeenCalledOnce();
  });

  it('只有可证明由本次创建的配对才显示退出按钮', async () => {
    const user = userEvent.setup();
    const first = renderControl({ canExit: false });
    expect(screen.queryByTestId('split-view-exit')).toBeNull();
    first.unmount();

    const { props } = renderControl({ canExit: true });
    await user.click(screen.getByTestId('split-view-exit'));
    expect(props.onExit).toHaveBeenCalledOnce();
  });

  it('请求进行中禁用两个按钮，避免重复创建或解除', () => {
    renderControl({ canExit: true, busy: true });

    expect(screen.getByTestId('split-view-open')).toBeDisabled();
    expect(screen.getByTestId('split-view-exit')).toBeDisabled();
  });

  it('可证明配对时展示「返回悬浮聊天」入口并触发显式返回', async () => {
    const user = userEvent.setup();
    const onReturnToWidget = vi.fn();
    renderControl({ canReturnToWidget: true, onReturnToWidget });

    const button = screen.getByTestId('split-view-return-widget');
    expect(button).toHaveAttribute('title', '解除本次创建的分屏并在原网页展开悬浮聊天');
    await user.click(button);
    expect(onReturnToWidget).toHaveBeenCalledOnce();
  });

  it('返回进行中禁用返回入口；未证明配对时不展示', () => {
    const busy = renderControl({ canReturnToWidget: true, returnBusy: true });
    expect(screen.getByTestId('split-view-return-widget')).toBeDisabled();
    busy.unmount();

    renderControl({ canReturnToWidget: false });
    expect(screen.queryByTestId('split-view-return-widget')).toBeNull();
  });
});

describe('SplitViewNotice', () => {
  it('展示后台结果说明并可关闭', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<SplitViewNotice messageKey="splitView.status.occupied" onDismiss={onDismiss} />);

    expect(screen.getByTestId('split-view-notice')).toHaveTextContent(
      '当前网页已与其他标签并排，未改动你的分屏布局。',
    );
    await user.click(screen.getByTestId('split-view-notice-dismiss'));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('不支持说明不承诺创建或回退到独立窗口', () => {
    render(<SplitViewNotice messageKey="splitView.status.unsupported" onDismiss={vi.fn()} />);

    expect(screen.getByTestId('split-view-notice')).toHaveTextContent(
      '当前浏览器不支持自动分屏，请继续使用悬浮聊天或工具栏标签页。',
    );
  });
});

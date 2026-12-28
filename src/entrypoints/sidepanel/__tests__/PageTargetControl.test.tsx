import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PageTargetBinding, PageTargetPageInfo } from '@/shared/types/page-target';
import {
  PageTargetControl,
  selectableCandidatePages,
  type PageTargetControlProps,
} from '../components/PageTargetControl';
import { createI18nMock } from '@/test/i18n-mock';

const currentPage: PageTargetPageInfo = {
  tabId: 2,
  windowId: 10,
  title: 'Order',
  url: 'https://shop.example/order',
  active: true,
  operable: true,
};

const productPage: PageTargetPageInfo = {
  tabId: 3,
  windowId: 10,
  title: 'Product',
  url: 'https://shop.example/p',
  active: false,
  operable: true,
};

const productTarget: PageTargetBinding = {
  windowId: 10,
  tabId: 3,
  url: 'https://shop.example/p',
  title: 'Product',
  boundAt: 1,
};

function renderControl(overrides: Partial<PageTargetControlProps> = {}) {
  const props: PageTargetControlProps = {
    currentPage,
    target: null,
    verification: null,
    verifying: false,
    runTarget: null,
    isRunning: false,
    candidates: [currentPage, productPage],
    loading: false,
    errorKey: null,
    onRefresh: vi.fn(),
    onPinTab: vi.fn().mockResolvedValue(true),
    onUnpin: vi.fn(),
    onLocate: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  return { props, ...render(<PageTargetControl {...props} />) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

describe('PageTargetControl 折叠态', () => {
  it('默认跟随当前页：显示当前页标题与「当前页」标记', () => {
    renderControl();
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveTextContent('操作网页 · Order');
    expect(screen.getByTestId('page-target-trigger-tag')).toHaveTextContent('当前页');
    expect(trigger).toHaveAttribute('data-state', 'follow');
  });

  it('固定目标有效时显示固定页与「已固定」标记', () => {
    renderControl({
      target: productTarget,
      verification: { status: 'valid', binding: productTarget },
    });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveTextContent('操作网页 · Product');
    expect(screen.getByTestId('page-target-trigger-tag')).toHaveTextContent('已固定');
    expect(trigger).toHaveAttribute('data-state', 'pinned');
  });

  it('固定目标失效时显示失效态并保留原因', async () => {
    const user = userEvent.setup();
    renderControl({
      target: productTarget,
      verification: { status: 'missing', binding: productTarget },
    });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveTextContent('操作网页失效 · 重新选择');
    expect(trigger).toHaveAttribute('data-state', 'invalid');

    await user.click(trigger);
    expect(screen.getByTestId('page-target-invalid-info')).toHaveTextContent('目标标签已关闭');
    expect(screen.getByTestId('page-target-locate')).toBeDisabled();
    expect(screen.getByTestId('page-target-unpin')).toBeEnabled();
  });

  it('核验中禁用触发器并显示进度', () => {
    renderControl({ verifying: true });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveTextContent('正在核验网页…');
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute('data-state', 'verifying');
  });

  it('当前页不可操作时给出中性提示而不是错误', () => {
    renderControl({
      currentPage: {
        tabId: 1,
        windowId: 10,
        title: 'Browser Agent',
        url: 'chrome-extension://ext/sidepanel.html',
        active: true,
        operable: false,
      },
      candidates: [],
    });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveTextContent('当前页不可操作 · 选择网页');
    expect(trigger).toHaveAttribute('data-state', 'unavailable');
    expect(screen.queryByTestId('page-target-trigger-tag')).toBeNull();
  });

  it('没有当前页时区分读取中与空状态', () => {
    const first = renderControl({ currentPage: null, loading: true, candidates: [] });
    expect(screen.getByTestId('page-target-trigger')).toHaveTextContent('正在读取当前网页…');
    first.unmount();

    renderControl({ currentPage: null, loading: false, candidates: [] });
    expect(screen.getByTestId('page-target-trigger')).toHaveTextContent('选择操作网页');
  });

  it('运行中显示本次运行绑定，不显示跟随/固定标记', () => {
    renderControl({ isRunning: true, runTarget: productTarget });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveTextContent('本次运行 · Product');
    expect(trigger).toHaveAttribute('data-state', 'running');
    expect(screen.queryByTestId('page-target-trigger-tag')).toBeNull();
  });

  it('运行中未绑定网页时显示未绑定提示', () => {
    renderControl({ isRunning: true, runTarget: null });
    expect(screen.getByTestId('page-target-trigger')).toHaveTextContent('本次运行 · 未绑定网页');
  });
});

describe('PageTargetControl 选择弹层', () => {
  it('打开时刷新候选并展示跟随当前页与排除当前页的候选', async () => {
    const user = userEvent.setup();
    const { props } = renderControl();
    await user.click(screen.getByTestId('page-target-trigger'));

    expect(props.onRefresh).toHaveBeenCalledOnce();
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-sheet')).toHaveTextContent('选择操作网页');

    const follow = screen.getByTestId('page-target-follow-current');
    expect(follow).toHaveAttribute('aria-pressed', 'true');
    expect(follow).toHaveTextContent('正在跟随');
    expect(follow).toHaveTextContent('Order');

    const picker = screen.getByTestId('page-target-picker');
    expect(picker).toHaveTextContent('Product');
    expect(picker).not.toHaveTextContent('Order');
  });

  it('选择候选会固定该网页，成功后关闭弹层', async () => {
    const user = userEvent.setup();
    const { props } = renderControl();
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-option-3'));

    expect(props.onPinTab).toHaveBeenCalledWith(3);
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
  });

  it('固定失败时保留弹层并展示错误', async () => {
    const user = userEvent.setup();
    const { props } = renderControl({
      onPinTab: vi.fn().mockResolvedValue(false),
      errorKey: 'pageTarget.status.restricted',
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-option-3'));

    expect(props.onPinTab).toHaveBeenCalledWith(3);
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-error')).toHaveTextContent('目标页面不可操作');
  });

  it('已固定时点击「改用当前页」取消固定并关闭弹层', async () => {
    const user = userEvent.setup();
    const { props } = renderControl({
      target: productTarget,
      verification: { status: 'valid', binding: productTarget },
    });
    await user.click(screen.getByTestId('page-target-trigger'));

    const follow = screen.getByTestId('page-target-follow-current');
    expect(follow).toHaveAttribute('aria-pressed', 'false');
    expect(follow).toHaveTextContent('改用当前页');
    expect(screen.getByTestId('page-target-option-selected')).toHaveTextContent('已选');

    await user.click(follow);
    expect(props.onUnpin).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
  });

  it('固定页失效且当前页不可操作时不能改用当前页，但可取消固定', async () => {
    const user = userEvent.setup();
    const { props } = renderControl({
      currentPage: {
        tabId: 1,
        windowId: 10,
        title: 'Browser Agent',
        url: 'chrome-extension://ext/sidepanel.html',
        active: true,
        operable: false,
      },
      candidates: [],
      target: productTarget,
      verification: { status: 'moved', binding: productTarget },
    });
    await user.click(screen.getByTestId('page-target-trigger'));

    expect(screen.getByTestId('page-target-follow-current')).toBeDisabled();
    expect(screen.getByTestId('page-target-current-reason')).toHaveTextContent(
      '当前页不可操作，仅支持普通 http(s) 网页',
    );
    expect(screen.getByTestId('page-target-locate')).toBeDisabled();
    await user.click(screen.getByTestId('page-target-unpin'));
    expect(props.onUnpin).toHaveBeenCalledOnce();
  });

  it('定位调用成功时关闭弹层，失败时保留', async () => {
    const user = userEvent.setup();
    const first = renderControl({
      target: productTarget,
      verification: { status: 'valid', binding: productTarget },
      onLocate: vi.fn().mockResolvedValue(true),
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-locate'));
    expect(first.props.onLocate).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    first.unmount();

    renderControl({
      target: productTarget,
      verification: { status: 'valid', binding: productTarget },
      onLocate: vi.fn().mockResolvedValue(false),
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-locate'));
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
  });

  it('列表加载失败时可重试，空候选时显示说明', async () => {
    const user = userEvent.setup();
    const { props } = renderControl({ errorKey: 'pageTarget.error.loadFailed' });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-retry'));
    expect(props.onRefresh).toHaveBeenCalledTimes(2);
  });

  it('候选为空时展示空列表说明', async () => {
    const user = userEvent.setup();
    renderControl({ candidates: [currentPage] });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-empty')).toHaveTextContent('当前窗口没有其他可操作网页');
  });

  it('运行中在弹层展示本次运行绑定与影响范围说明', async () => {
    const user = userEvent.setup();
    renderControl({ isRunning: true, runTarget: productTarget });
    await user.click(screen.getByTestId('page-target-trigger'));
    const run = screen.getByTestId('page-target-run-binding');
    expect(run).toHaveTextContent('本次运行：Product');
    expect(run).toHaveTextContent('切换或取消固定只影响下一次运行');
  });

  it('Esc 关闭弹层并回焦触发器，closeSignal 仅收起弹层', async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderControl();
    const trigger = screen.getByTestId('page-target-trigger');
    await user.click(trigger);
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    rerender(<PageTargetControl {...props} closeSignal={1} />);
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
  });

  it('打开与关闭弹层时通知外层用于菜单互斥', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderControl({ onOpenChange });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    await user.click(screen.getByTestId('page-target-sheet-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('点击遮罩关闭弹层', async () => {
    const user = userEvent.setup();
    renderControl();
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-sheet-mask'));
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
  });
});

describe('selectableCandidatePages', () => {
  it('过滤不可操作、当前页与重复标签', () => {
    const result = selectableCandidatePages(
      [
        currentPage,
        productPage,
        { ...productPage },
        {
          ...productPage,
          tabId: 4,
          operable: false,
          url: 'chrome://settings',
        },
      ],
      currentPage,
    );
    expect(result.map((page) => page.tabId)).toEqual([3]);
  });
});

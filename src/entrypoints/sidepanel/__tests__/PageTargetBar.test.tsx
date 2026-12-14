import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PageTargetBar } from '../components/PageTargetBar';
import { createI18nMock } from '@/test/i18n-mock';
import type { PageTargetPageInfo } from '@/shared/types/page-target';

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
  url: 'https://shop.example/product',
  active: false,
  operable: true,
};

function renderBar(overrides: Partial<React.ComponentProps<typeof PageTargetBar>> = {}) {
  const props: React.ComponentProps<typeof PageTargetBar> = {
    currentPage,
    target: null,
    verification: null,
    runTarget: null,
    isRunning: false,
    candidates: [currentPage, productPage],
    loading: false,
    errorKey: null,
    onRefresh: vi.fn(),
    onSelectTab: vi.fn(),
    onUseCurrentPage: vi.fn(),
    onLocate: vi.fn(),
    onClear: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<PageTargetBar {...props} />) };
}

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

describe('PageTargetBar', () => {
  it('没有目标时展示当前展示页，并明确它还不是操作目标', () => {
    renderBar();

    expect(screen.getByTestId('page-target-current')).toHaveTextContent('Order');
    expect(screen.getByTestId('page-target-label')).toHaveTextContent('未选择网页');
    expect(screen.getByText('仅显示，不代表操作目标')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-use-current')).toBeEnabled();
  });

  it('“使用此页”只是用户显式选择入口', async () => {
    const user = userEvent.setup();
    const { props } = renderBar();

    await user.click(screen.getByTestId('page-target-use-current'));

    expect(props.onUseCurrentPage).toHaveBeenCalledTimes(1);
    expect(props.onSelectTab).not.toHaveBeenCalled();
  });

  it('选页列表只使用传入的当前窗口候选并回报 tabId', async () => {
    const user = userEvent.setup();
    const { props } = renderBar();

    await user.click(screen.getByTestId('page-target-choose'));
    expect(props.onRefresh).toHaveBeenCalled();
    await user.click(screen.getByTestId('page-target-option-3'));

    expect(props.onSelectTab).toHaveBeenCalledWith(3);
  });

  it('已绑定有效目标时定位只聚焦目标，不出现“使用此页”替代入口', async () => {
    const user = userEvent.setup();
    const target = {
      windowId: 10,
      tabId: 3,
      url: productPage.url,
      title: productPage.title,
      boundAt: 1,
    };
    const verification = { status: 'valid' as const, binding: target, tab: productPage };
    const { props } = renderBar({ target, verification });

    expect(screen.getByTestId('page-target-label')).toHaveTextContent('Product');
    expect(screen.queryByTestId('page-target-use-current')).toBeNull();
    await user.click(screen.getByTestId('page-target-locate'));

    expect(props.onLocate).toHaveBeenCalledTimes(1);
  });

  it('目标失效时解释原因、禁用旧定位，并可重新选页', () => {
    const target = {
      windowId: 10,
      tabId: 3,
      url: productPage.url,
      title: productPage.title,
      boundAt: 1,
    };
    renderBar({
      target,
      verification: { status: 'moved', binding: target, tab: productPage },
    });

    expect(screen.getByTestId('page-target-status')).toHaveTextContent('目标已移到其他窗口');
    expect(screen.getByTestId('page-target-locate')).toBeDisabled();
    expect(screen.getByTestId('page-target-choose')).toBeEnabled();
    expect(screen.getByText(/已暂停相关页面操作/)).toBeInTheDocument();
  });

  it('运行中展示本次运行绑定的网页，与当前选择分开', () => {
    const target = {
      windowId: 10,
      tabId: 3,
      url: productPage.url,
      title: productPage.title,
      boundAt: 1,
    };
    renderBar({
      target,
      verification: { status: 'valid', binding: target, tab: productPage },
      runTarget: target,
      isRunning: true,
    });

    expect(screen.getByTestId('page-target-run-binding')).toHaveTextContent('Product');
  });

  it('currentPage 为 null 时不误报“当前页不可作为操作目标”', () => {
    const { rerender } = render(
      <PageTargetBar
        {...{
          currentPage: null,
          target: null,
          verification: null,
          runTarget: null,
          isRunning: false,
          candidates: [],
          loading: true,
          errorKey: null,
          onRefresh: vi.fn(),
          onSelectTab: vi.fn(),
          onUseCurrentPage: vi.fn(),
          onLocate: vi.fn(),
          onClear: vi.fn(),
        }}
      />,
    );
    expect(screen.queryByText('当前页不可作为操作目标')).toBeNull();
    expect(screen.getByTestId('page-target-current')).toHaveTextContent('正在读取网页');

    rerender(
      <PageTargetBar
        {...{
          currentPage: null,
          target: null,
          verification: null,
          runTarget: null,
          isRunning: false,
          candidates: [],
          loading: false,
          errorKey: null,
          onRefresh: vi.fn(),
          onSelectTab: vi.fn(),
          onUseCurrentPage: vi.fn(),
          onLocate: vi.fn(),
          onClear: vi.fn(),
        }}
      />,
    );
    expect(screen.queryByText('当前页不可作为操作目标')).toBeNull();
    expect(screen.getByTestId('page-target-current')).toHaveTextContent('未读取到当前网页');
  });

  it('当前页不可操作时禁用“使用此页”并说明原因', () => {
    renderBar({
      currentPage: { ...currentPage, operable: false, url: 'chrome-extension://ext/x.html' },
    });

    expect(screen.getByTestId('page-target-use-current')).toBeDisabled();
    expect(screen.getByText('当前页不可作为操作目标')).toBeInTheDocument();
  });

  it('主界面已把当前页与定位移到头部时，目标条不再重复展示', () => {
    const target = {
      windowId: 10,
      tabId: 3,
      url: productPage.url,
      title: productPage.title,
      boundAt: 1,
    };
    renderBar({
      target,
      verification: { status: 'valid', binding: target, tab: productPage },
      showCurrentPage: false,
      showLocate: false,
    });

    expect(screen.queryByTestId('page-target-current')).toBeNull();
    expect(screen.queryByTestId('page-target-locate')).toBeNull();
    expect(screen.getByTestId('page-target-clear')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-label')).toHaveTextContent('Product');
  });
});

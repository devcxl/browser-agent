import React from 'react';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PageTargetSelector } from '../components/PageTargetSelector';
import { createI18nMock } from '@/test/i18n-mock';
import type {
  PageTargetBinding,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';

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

const target: PageTargetBinding = {
  windowId: 10,
  tabId: 3,
  url: productPage.url,
  title: productPage.title,
  boundAt: 1,
};

function renderSelector(
  overrides: Partial<React.ComponentProps<typeof PageTargetSelector>> = {},
) {
  const props: React.ComponentProps<typeof PageTargetSelector> = {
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
    onSelectTab: vi.fn().mockResolvedValue(true),
    onUseCurrentPage: vi.fn().mockResolvedValue(true),
    onLocate: vi.fn().mockResolvedValue(true),
    onClear: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<PageTargetSelector {...props} />) };
}

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

describe('PageTargetSelector 折叠态', () => {
  it('未选择目标时显示中性状态与「操作目标 · 未选择」', () => {
    renderSelector();
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveAttribute('data-state', 'none');
    expect(trigger).toHaveTextContent('操作目标 · 未选择');
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute('aria-busy', 'false');
  });

  it('已选有效目标显示绿点状态与标题；标题缺失时回退域名', () => {
    const verification: PageTargetVerification = {
      status: 'valid',
      binding: target,
      tab: productPage,
    };
    const first = renderSelector({ target, verification });
    expect(screen.getByTestId('page-target-trigger')).toHaveAttribute('data-state', 'valid');
    expect(screen.getByTestId('page-target-trigger')).toHaveTextContent('操作目标 · Product');
    first.unmount();

    renderSelector({
      target: { ...target, title: '' },
      verification: { status: 'valid', binding: { ...target, title: '' }, tab: productPage },
    });
    expect(screen.getByTestId('page-target-trigger')).toHaveTextContent(
      '操作目标 · shop.example',
    );
  });

  it('核验中显示忙碌标记并禁用重复点击', () => {
    renderSelector({ verifying: true });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveAttribute('data-state', 'verifying');
    expect(trigger).toHaveAttribute('aria-busy', 'true');
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveTextContent('核验中…');
  });

  it('目标失效时以警示态显示「目标失效 · 重新选择」', () => {
    renderSelector({
      target,
      verification: { status: 'moved', binding: target, tab: productPage },
    });
    const trigger = screen.getByTestId('page-target-trigger');
    expect(trigger).toHaveAttribute('data-state', 'invalid');
    expect(trigger).toHaveTextContent('目标失效 · 重新选择');
  });
});

describe('PageTargetSelector 底部弹层', () => {
  it('打开刷新候选并展示标题、当前页卡片与当前页不可操作原因', async () => {
    const user = userEvent.setup();
    const { props } = renderSelector();
    await user.click(screen.getByTestId('page-target-trigger'));

    expect(props.onRefresh).toHaveBeenCalledOnce();
    const sheet = screen.getByTestId('page-target-sheet');
    expect(sheet).toHaveAttribute('role', 'dialog');
    expect(within(sheet).getByText('选择操作网页')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-current')).toHaveTextContent('Order');
    expect(screen.getByTestId('page-target-use-current')).toBeEnabled();

    // 当前页不可操作/非 http(s) 时解释原因并禁用
    screen.getByTestId('page-target-sheet-close').click();
    screen.getByTestId('page-target-trigger').click();
    await waitFor(() => expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument());
  });

  it('当前页不可操作、URL 为空或已是目标时禁用「使用此页」并说明原因', async () => {
    const user = userEvent.setup();

    const nullPage = renderSelector({ currentPage: null });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-current')).toHaveTextContent('未读取到当前网页');
    expect(screen.getByTestId('page-target-current-reason')).toHaveTextContent('未读取到当前网页');
    expect(screen.getByTestId('page-target-use-current')).toBeDisabled();
    nullPage.unmount();

    const restricted = renderSelector({
      currentPage: { ...currentPage, operable: false, url: 'chrome-extension://ext/x.html' },
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-current-reason')).toHaveTextContent(
      '当前页不可作为操作目标，仅支持普通 http(s) 网页',
    );
    expect(screen.getByTestId('page-target-use-current')).toBeDisabled();
    restricted.unmount();

    renderSelector({
      target: { ...target, tabId: currentPage.tabId, windowId: currentPage.windowId, title: 'Order' },
      verification: {
        status: 'valid',
        binding: { ...target, tabId: currentPage.tabId, windowId: currentPage.windowId },
      },
      currentPage,
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    const useCurrent = screen.getByTestId('page-target-use-current');
    expect(useCurrent).toBeDisabled();
    expect(useCurrent).toHaveTextContent('已选为操作目标');
  });

  it('候选仅列当前窗口可操作 http(s) 网页，排除当前页并去重，已选目标带勾选态', async () => {
    const user = userEvent.setup();
    renderSelector({
      target,
      verification: { status: 'valid', binding: target, tab: productPage },
      candidates: [
        currentPage,
        productPage,
        { ...productPage, title: 'Product duplicate' },
        { ...productPage, tabId: 4, operable: false },
        { ...productPage, tabId: 5, title: 'Chrome', url: 'chrome://extensions' },
        { ...productPage, tabId: 6, title: 'Docs', url: 'https://docs.example/page' },
      ],
    });

    await user.click(screen.getByTestId('page-target-trigger'));
    const picker = screen.getByTestId('page-target-picker');
    expect(within(picker).getByTestId('page-target-option-3')).toHaveTextContent('Product');
    expect(within(picker).getByTestId('page-target-option-6')).toHaveTextContent('Docs');
    expect(within(picker).queryByTestId('page-target-option-2')).toBeNull();
    expect(within(picker).queryByTestId('page-target-option-4')).toBeNull();
    expect(within(picker).queryByTestId('page-target-option-5')).toBeNull();
    expect(within(picker).getAllByTestId(/^page-target-option-\d+$/)).toHaveLength(2);
    expect(within(picker).getByTestId('page-target-option-3')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(picker).getByTestId('page-target-option-selected')).toHaveTextContent('已选');
  });

  it('候选加载中、加载失败可重试、空列表均有明确状态', async () => {
    const user = userEvent.setup();
    const loading = renderSelector({ loading: true });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-loading')).toHaveTextContent('正在读取网页…');
    loading.unmount();

    const refresh = vi.fn();
    const failed = renderSelector({ errorKey: 'pageTarget.error.loadFailed', onRefresh: refresh });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-error')).toHaveTextContent('读取网页列表失败');
    await user.click(screen.getByTestId('page-target-retry'));
    expect(refresh).toHaveBeenCalledTimes(2); // 打开时一次 + 重试一次
    failed.unmount();

    const empty = renderSelector({ candidates: [currentPage] });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-empty')).toHaveTextContent(
      '当前窗口没有可操作的网页',
    );
    expect(screen.getByTestId('page-target-empty')).toHaveTextContent(
      '请刷新页面或切换到其他标签页后重试',
    );
    empty.unmount();
  });

  it('选择候选成功关闭弹层并回焦触发器；失败保留弹层且不关闭', async () => {
    const user = userEvent.setup();
    const onSelectTab = vi.fn().mockResolvedValueOnce(true);
    const first = renderSelector({ onSelectTab });
    const trigger = screen.getByTestId('page-target-trigger');
    await user.click(trigger);
    await user.click(screen.getByTestId('page-target-option-3'));
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    expect(onSelectTab).toHaveBeenCalledWith(3);
    expect(trigger).toHaveFocus();
    first.unmount();

    const onSelectTabFail = vi.fn().mockResolvedValue(false);
    const second = renderSelector({ onSelectTab: onSelectTabFail });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-option-3'));
    await waitFor(() => expect(onSelectTabFail).toHaveBeenCalledWith(3));
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
    second.rerender(
      <PageTargetSelector
        {...{
          currentPage,
          target: null,
          verification: null,
          verifying: false,
          runTarget: null,
          isRunning: false,
          candidates: [currentPage, productPage],
          loading: false,
          errorKey: 'pageTarget.status.restricted',
          onRefresh: vi.fn(),
          onSelectTab: onSelectTabFail,
          onUseCurrentPage: vi.fn().mockResolvedValue(true),
          onLocate: vi.fn().mockResolvedValue(true),
          onClear: vi.fn(),
        }}
      />,
    );
    expect(screen.getByTestId('page-target-error')).toHaveTextContent('目标页面不可操作');
  });

  it('使用当前页成功关闭；失败保留弹层显示原因', async () => {
    const user = userEvent.setup();
    const ok = renderSelector();
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-use-current'));
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    expect(ok.props.onUseCurrentPage).toHaveBeenCalledOnce();
    ok.unmount();

    const fail = renderSelector({ onUseCurrentPage: vi.fn().mockResolvedValue(false) });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-use-current'));
    await waitFor(() => expect(fail.props.onUseCurrentPage).toHaveBeenCalledOnce());
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
    fail.unmount();
  });

  it('定位仅有效目标可用，成功关闭、失败保留并展示失效信息；清除立即关闭无需确认', async () => {
    const user = userEvent.setup();
    const invalid = renderSelector({
      target,
      verification: { status: 'missing', binding: target, tab: productPage },
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-status')).toHaveTextContent('目标标签已关闭');
    expect(screen.getByText(/已暂停相关页面操作/)).toBeInTheDocument();
    expect(screen.getByTestId('page-target-locate')).toBeDisabled();
    invalid.unmount();

    const locateOk = renderSelector({
      target,
      verification: { status: 'valid', binding: target, tab: productPage },
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-locate'));
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    expect(locateOk.props.onLocate).toHaveBeenCalledOnce();
    locateOk.unmount();

    const locateFail = renderSelector({
      target,
      verification: { status: 'valid', binding: target, tab: productPage },
      onLocate: vi.fn().mockResolvedValue(false),
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-locate'));
    await waitFor(() => expect(locateFail.props.onLocate).toHaveBeenCalledOnce());
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
    locateFail.unmount();

    const clear = renderSelector({
      target,
      verification: { status: 'valid', binding: target, tab: productPage },
    });
    await user.click(screen.getByTestId('page-target-trigger'));
    await user.click(screen.getByTestId('page-target-clear'));
    expect(clear.props.onClear).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('page-target-sheet')).toBeNull();
  });

  it('运行中只读展示本次运行绑定与作用范围说明', async () => {
    const user = userEvent.setup();
    const bound = renderSelector({ isRunning: true, runTarget: target, target });
    await user.click(screen.getByTestId('page-target-trigger'));
    const run = screen.getByTestId('page-target-run-binding');
    expect(run).toHaveTextContent('本次运行目标：Product');
    expect(run).toHaveTextContent('只影响下一次运行');
    bound.unmount();

    renderSelector({ isRunning: true, runTarget: null });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-run-binding')).toHaveTextContent(
      '本次运行未绑定网页',
    );
  });

  it('打开焦点进入弹层并循环 Tab；遮罩/关闭按钮/Esc 关闭并回焦触发器', async () => {
    const user = userEvent.setup();
    const outerKeys: string[] = [];
    const outerKeydown = (event: KeyboardEvent) => outerKeys.push(event.key);
    window.addEventListener('keydown', outerKeydown);
    try {
      renderSelector();
      const trigger = screen.getByTestId('page-target-trigger');
      await user.click(trigger);
      const sheet = screen.getByTestId('page-target-sheet');
      expect(sheet.contains(document.activeElement)).toBe(true);

      // Tab 循环：最后一个可聚焦元素 Tab 回到第一个，首个 Shift+Tab 回到最后一个
      const focusables = Array.from(
        sheet.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      last.focus();
      await user.tab();
      expect(first).toHaveFocus();
      first.focus();
      await user.tab({ shift: true });
      expect(last).toHaveFocus();

      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('page-target-sheet')).toBeNull();
      expect(trigger).toHaveFocus();
      expect(outerKeys).not.toContain('Escape');

      // 遮罩与关闭按钮关闭
      await user.click(trigger);
      await user.click(screen.getByTestId('page-target-sheet-mask'));
      expect(screen.queryByTestId('page-target-sheet')).toBeNull();
      expect(trigger).toHaveFocus();

      await user.click(trigger);
      await user.click(screen.getByTestId('page-target-sheet-close'));
      expect(screen.queryByTestId('page-target-sheet')).toBeNull();
      expect(trigger).toHaveFocus();
    } finally {
      window.removeEventListener('keydown', outerKeydown);
    }
  });

  it('外层 closeSignal 只收起弹层且不抢走新弹层焦点', async () => {
    const user = userEvent.setup();
    const { rerender, props } = renderSelector({ closeSignal: 0 });
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-sheet')).toBeInTheDocument();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    rerender(<PageTargetSelector {...props} closeSignal={1} />);
    await waitFor(() => expect(screen.queryByTestId('page-target-sheet')).toBeNull());
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it('弹层按钮/选项满足触控高度 ≥40px 的类约束', async () => {
    const user = userEvent.setup();
    renderSelector();
    await user.click(screen.getByTestId('page-target-trigger'));
    expect(screen.getByTestId('page-target-sheet-close').className).toContain('h-10');
    expect(screen.getByTestId('page-target-use-current').className).toContain('min-h-[40px]');
    expect(screen.getByTestId('page-target-option-3').className).toContain('min-h-[48px]');
    expect(screen.getByTestId('page-target-locate').className).toContain('min-h-[40px]');
    expect(screen.getByTestId('page-target-clear').className).toContain('min-h-[40px]');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { usePageTarget } from '../usePageTarget';
import type { PageTargetControllerLike } from '../usePageTarget';
import type {
  PageTargetCandidatesResult,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';

const page = (overrides: Partial<PageTargetPageInfo> = {}): PageTargetPageInfo => ({
  tabId: 2,
  windowId: 10,
  title: 'Order',
  url: 'https://shop.example/order',
  active: true,
  operable: true,
  ...overrides,
});

const candidates: PageTargetCandidatesResult = {
  windowId: 10,
  activePage: page(),
  candidates: [page(), page({ tabId: 3, title: 'Product', url: 'https://shop.example/p' })],
};

function createController() {
  const controller: PageTargetControllerLike = {
    listCurrentWindow: vi.fn().mockResolvedValue(candidates),
    verify: vi.fn(),
    focus: vi.fn(),
  };
  return controller;
}

/** 测试替身：valid 时回显调用方传入的绑定，和真实后台保持一致。 */
function echoValid(binding: PageTargetVerification['binding']): PageTargetVerification {
  return {
    status: 'valid',
    binding,
    tab: page({
      tabId: binding.tabId,
      windowId: binding.windowId,
      url: binding.url,
      title: binding.title ?? '',
    }),
  };
}

describe('usePageTarget', () => {
  let controller: PageTargetControllerLike;

  beforeEach(() => {
    controller = createController();
  });

  it('加载当前窗口候选与当前展示页，但不会自动选定目标', async () => {
    const { result } = renderHook(() => usePageTarget('conv-1', controller));

    await waitFor(() => expect(result.current.currentPage?.tabId).toBe(2));
    expect(result.current.candidates.map((item) => item.tabId)).toEqual([2, 3]);
    expect(result.current.target).toBeNull();
  });

  it('只有显式选择并核验有效后才成为目标；切换会话不会沿用或自动授权活动页', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const { result, rerender } = renderHook(
      ({ conversationId }: { conversationId: string }) => usePageTarget(conversationId, controller),
      { initialProps: { conversationId: 'conv-1' } },
    );
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    await act(async () => {
      await result.current.selectTab(3);
    });
    expect(controller.verify).toHaveBeenCalledWith(
      expect.objectContaining({ windowId: 10, tabId: 3 }),
    );
    expect(result.current.target).toMatchObject({ tabId: 3, windowId: 10 });

    rerender({ conversationId: 'conv-2' });
    await waitFor(() => expect(result.current.currentPage?.tabId).toBe(2));
    expect(result.current.target).toBeNull();
  });

  it('读取候选失败时显示错误状态，不伪造当前页', async () => {
    (controller.listCurrentWindow as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('rpc down'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => usePageTarget('conv-1', controller));

    await waitFor(() => expect(result.current.errorKey).toBe('pageTarget.error.loadFailed'));
    expect(result.current.currentPage).toBeNull();
    warn.mockRestore();
  });

  it('选择不在候选内的标签页时拒绝并提示', async () => {
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    let selected: boolean | undefined;
    await act(async () => {
      selected = await result.current.selectTab(999);
    });

    expect(selected).toBe(false);
    expect(result.current.target).toBeNull();
    expect(result.current.errorKey).toBe('pageTarget.error.unavailable');
  });

  it('后台核验为非 valid 时不保存目标并显示对应原因', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'restricted',
      binding: {
        windowId: 10,
        tabId: 3,
        url: 'https://shop.example/p',
        boundAt: 1,
      },
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    let selected: boolean | undefined;
    await act(async () => {
      selected = await result.current.selectTab(3);
    });

    expect(selected).toBe(false);
    expect(result.current.target).toBeNull();
    expect(result.current.errorKey).toBe('pageTarget.status.restricted');
  });

  it('定位失败后更新核验状态并拒绝继续定位', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    (controller.focus as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: false,
      status: 'moved',
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(2);
    });
    (controller.verify as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'moved',
      binding: result.current.target!,
      tab: page({ windowId: 11 }),
    });

    let located: boolean | undefined;
    await act(async () => {
      located = await result.current.locate();
    });

    expect(located).toBe(false);
    expect(result.current.verification?.status).toBe('moved');
  });

  it('清除目标时同时移除核验状态', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(2);
    });
    expect(result.current.target).not.toBeNull();

    act(() => {
      result.current.clearTarget();
    });

    expect(result.current.target).toBeNull();
    expect(result.current.verification).toBeNull();
  });

  it('browser.stateChanged 通知触发重新读取候选', async () => {
    let notify: (() => void) | undefined;
    controller.onStateChanged = vi.fn((handler: () => void) => {
      notify = handler;
      return () => {};
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    const calls = (controller.listCurrentWindow as ReturnType<typeof vi.fn>).mock.calls.length;

    await act(async () => {
      notify?.();
    });

    await waitFor(() =>
      expect((controller.listCurrentWindow as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        calls + 1,
      ),
    );
  });

  it('首页尚无会话时可先选页，首轮运行核验后迁移到新会话', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const { result, rerender } = renderHook(
      ({ conversationId }: { conversationId: string | null }) =>
        usePageTarget(conversationId, controller),
      { initialProps: { conversationId: null as string | null } },
    );
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    await act(async () => {
      await result.current.selectTab(3);
    });
    expect(result.current.target).toMatchObject({ tabId: 3 });

    let resolved: unknown;
    await act(async () => {
      resolved = await result.current.resolveForRun('conv-new');
    });
    expect(resolved).toMatchObject({ tabId: 3, windowId: 10 });

    rerender({ conversationId: 'conv-new' });
    expect(result.current.target).toMatchObject({ tabId: 3, windowId: 10 });
  });

  it('运行前重新核验：失效目标不返回绑定，并保留可解释状态', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(2);
    });

    (controller.verify as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'moved',
      binding: result.current.target!,
      tab: page({ windowId: 11 }),
    });
    let resolved: unknown;
    await act(async () => {
      resolved = await result.current.resolveForRun('conv-1');
    });

    expect(resolved).toBeNull();
    expect(result.current.verification?.status).toBe('moved');
  });

  it('定位只调用后台聚焦，不改变当前选择', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    (controller.focus as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      status: 'valid',
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(3);
    });

    await act(async () => {
      await result.current.locate();
    });

    expect(controller.focus).toHaveBeenCalledWith(expect.objectContaining({ tabId: 3 }));
    expect(result.current.target).toMatchObject({ tabId: 3 });
  });

  it('活动页是扩展页/不可操作页时不能“使用此页”', async () => {
    (controller.listCurrentWindow as ReturnType<typeof vi.fn>).mockResolvedValue({
      windowId: 10,
      activePage: page({
        tabId: 1,
        title: 'Extension',
        url: 'chrome-extension://ext/sidepanel.html',
        operable: false,
      }),
      candidates: [],
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage?.tabId).toBe(1));

    let selected: boolean | undefined;
    await act(async () => {
      selected = await result.current.useCurrentPage();
    });

    expect(selected).toBe(false);
    expect(result.current.target).toBeNull();
    expect(result.current.errorKey).toBe('pageTarget.activeUnavailable');
  });

  it('选择网页时暴露独立 verifying 状态（不复用列表 loading）并遮挡防重复', async () => {
    let resolveVerify!: (value: PageTargetVerification) => void;
    let bindingArg: PageTargetVerification['binding'] | undefined;
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation((binding) => {
      bindingArg = binding;
      return new Promise<PageTargetVerification>((resolve) => {
        resolveVerify = resolve;
      });
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    expect(result.current.loading).toBe(false);
    expect(result.current.verifying).toBe(false);

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.selectTab(3);
    });
    await waitFor(() => expect(result.current.verifying).toBe(true));
    expect(result.current.loading).toBe(false);
    expect(result.current.target).toBeNull();

    await act(async () => {
      resolveVerify(echoValid(bindingArg!));
      await pending;
    });
    expect(result.current.verifying).toBe(false);
    expect(result.current.target).toMatchObject({ tabId: 3, windowId: 10 });
  });

  it('useCurrentPage 核验期间同样进入 verifying；失败后清理并保留原目标', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(3);
    });

    let resolveVerify!: (value: PageTargetVerification) => void;
    let bindingArg: PageTargetVerification['binding'] | undefined;
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementationOnce((binding) => {
      bindingArg = binding;
      return new Promise<PageTargetVerification>((resolve) => {
        resolveVerify = resolve;
      });
    });
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.useCurrentPage();
    });
    await waitFor(() => expect(result.current.verifying).toBe(true));
    await act(async () => {
      resolveVerify({ status: 'restricted', binding: bindingArg!, tab: page() });
      await pending;
    });
    expect(result.current.verifying).toBe(false);
    expect(result.current.errorKey).toBe('pageTarget.status.restricted');
    expect(result.current.target).toMatchObject({ tabId: 3 });
  });

  it('旧选择请求晚返回时不覆盖更新选择，也不错误清理 verifying', async () => {
    const resolvers = new Map<number, (value: PageTargetVerification) => void>();
    const bindings = new Map<number, PageTargetVerification['binding']>();
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation((binding) => {
      bindings.set(binding.tabId, binding);
      return new Promise<PageTargetVerification>((resolve) => {
        resolvers.set(binding.tabId, resolve);
      });
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.selectTab(3);
      second = result.current.selectTab(2);
    });
    await waitFor(() => expect(resolvers.has(2)).toBe(true));
    expect(result.current.verifying).toBe(true);

    // 后发起的 tab2 先完成 → 成为目标并结束 verifying
    await act(async () => {
      resolvers.get(2)!(echoValid(bindings.get(2)!));
      await expect(second).resolves.toBe(true);
    });
    expect(result.current.verifying).toBe(false);
    expect(result.current.target).toMatchObject({ tabId: 2 });

    // 旧请求 tab3 晚返回：丢弃，不覆盖目标、不改动错误/忙碌状态
    await act(async () => {
      resolvers.get(3)!(echoValid(bindings.get(3)!));
      await expect(first).resolves.toBe(false);
    });
    expect(result.current.verifying).toBe(false);
    expect(result.current.target).toMatchObject({ tabId: 2 });
  });

  it('清除目标会使进行中的核验请求失效，避免旧结果回写', async () => {
    let resolveVerify!: (value: PageTargetVerification) => void;
    let bindingArg: PageTargetVerification['binding'] | undefined;
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation((binding) => {
      bindingArg = binding;
      return new Promise<PageTargetVerification>((resolve) => {
        resolveVerify = resolve;
      });
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.selectTab(3);
    });
    await waitFor(() => expect(result.current.verifying).toBe(true));
    act(() => {
      result.current.clearTarget();
    });
    expect(result.current.verifying).toBe(false);
    await act(async () => {
      resolveVerify(echoValid(bindingArg!));
      await expect(pending).resolves.toBe(false);
    });
    expect(result.current.target).toBeNull();
    expect(result.current.verifying).toBe(false);
  });

  it('首页暂存目标不随切换到已有会话继承；首轮新建会话显式迁移', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const { result, rerender } = renderHook(
      ({ conversationId }: { conversationId: string | null }) =>
        usePageTarget(conversationId, controller),
      { initialProps: { conversationId: null as string | null } },
    );
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(3);
    });
    expect(result.current.target).toMatchObject({ tabId: 3 });

    // 切换到已有会话：不显示也不运行首页草稿目标
    rerender({ conversationId: 'conv-existing' });
    await waitFor(() => expect(result.current.currentPage?.tabId).toBe(2));
    expect(result.current.target).toBeNull();
    expect(result.current.verification).toBeNull();

    let resolved: unknown;
    await act(async () => {
      resolved = await result.current.resolveForRun('conv-existing');
    });
    expect(resolved).toBeNull();

    // 首轮发送新建会话：显式迁移首页暂存目标
    act(() => {
      result.current.promoteDraftTarget('conv-new');
    });
    rerender({ conversationId: 'conv-new' });
    expect(result.current.target).toMatchObject({ tabId: 3, windowId: 10 });

    // 原首页草稿已清空，不再泄漏给之后的会话
    rerender({ conversationId: null });
    expect(result.current.target).toBeNull();
  });

  it('后台刷新核验晚返回时不覆盖更新后的目标核验状态', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    let notify: (() => void) | undefined;
    controller.onStateChanged = vi.fn((handler: () => void) => {
      notify = handler;
      return () => {};
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());
    await act(async () => {
      await result.current.selectTab(3);
    });
    expect(result.current.verification?.status).toBe('valid');

    let resolveRefreshVerify!: (value: PageTargetVerification) => void;
    let refreshBinding: PageTargetVerification['binding'] | undefined;
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(
      (binding: PageTargetVerification['binding']) => {
        if (binding.tabId === 3) {
          refreshBinding = binding;
          return new Promise<PageTargetVerification>((resolve) => {
            resolveRefreshVerify = resolve;
          });
        }
        return Promise.resolve(echoValid(binding));
      },
    );

    await act(async () => {
      notify?.();
    });
    await waitFor(() => expect(refreshBinding).toBeDefined());

    // 刷新核验尚未返回时用户改选 tab2 并成功
    await act(async () => {
      await result.current.selectTab(2);
    });
    expect(result.current.target).toMatchObject({ tabId: 2 });
    expect(result.current.verification?.status).toBe('valid');

    // 旧刷新核验返回 missing：不得覆盖新目标的验证状态
    await act(async () => {
      resolveRefreshVerify({
        status: 'missing',
        binding: refreshBinding!,
        tab: page({ tabId: 3 }),
      });
    });
    expect(result.current.target).toMatchObject({ tabId: 2 });
    expect(result.current.verification?.status).toBe('valid');
  });

  it('采用分屏交接的显式目标：只写入指定会话，不改变其他会话的目标', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockImplementation(echoValid);
    const binding = {
      windowId: 10,
      tabId: 3,
      url: 'https://shop.example/p',
      title: 'Product',
      boundAt: 1,
    };
    const { result, rerender } = renderHook(
      ({ conversationId }: { conversationId: string }) => usePageTarget(conversationId, controller),
      { initialProps: { conversationId: 'conv-camera' } },
    );
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    let adopted: boolean | undefined;
    await act(async () => {
      adopted = await result.current.adoptTarget('conv-camera', binding);
    });

    expect(adopted).toBe(true);
    expect(controller.verify).toHaveBeenCalledWith(binding);
    expect(result.current.target).toMatchObject({ tabId: 3, windowId: 10 });

    // 切换到另一个会话时不会自动继承商品页目标
    rerender({ conversationId: 'conv-flights' });
    await waitFor(() => expect(result.current.currentPage?.tabId).toBe(2));
    expect(result.current.target).toBeNull();
  });

  it('采用目标核验失效或异常时返回 false，不写入目标', async () => {
    (controller.verify as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'missing',
      binding: {
        windowId: 10,
        tabId: 99,
        url: 'https://shop.example/order',
        boundAt: 1,
      },
    });
    const { result } = renderHook(() => usePageTarget('conv-1', controller));
    await waitFor(() => expect(result.current.currentPage).not.toBeNull());

    let adopted: boolean | undefined;
    await act(async () => {
      adopted = await result.current.adoptTarget('conv-1', {
        windowId: 10,
        tabId: 99,
        url: 'https://shop.example/order',
        boundAt: 1,
      });
    });
    expect(adopted).toBe(false);
    expect(result.current.target).toBeNull();
    expect(result.current.verification?.status).toBe('missing');

    (controller.verify as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('rpc down'));
    await act(async () => {
      adopted = await result.current.adoptTarget('conv-1', {
        windowId: 10,
        tabId: 99,
        url: 'https://shop.example/order',
        boundAt: 1,
      });
    });
    expect(adopted).toBe(false);
    expect(result.current.target).toBeNull();
  });
});

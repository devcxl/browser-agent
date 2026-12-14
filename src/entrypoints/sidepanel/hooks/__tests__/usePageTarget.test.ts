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

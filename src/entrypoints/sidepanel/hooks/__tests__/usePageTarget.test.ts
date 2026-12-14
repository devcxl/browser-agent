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
});

import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PageTargetBinding, PageTargetVerification } from '@/shared/types/page-target';
import type { SplitViewControllerLike } from '../useSplitView';
import { useSplitView } from '../useSplitView';

const binding: PageTargetBinding = {
  windowId: 10,
  tabId: 2,
  url: 'https://shop.example/order',
  title: 'Order',
  boundAt: 1,
};

const validVerification: PageTargetVerification = { status: 'valid', binding };

const pair = { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 };

function createController(
  overrides: Partial<SplitViewControllerLike> = {},
): SplitViewControllerLike {
  return {
    capability: vi.fn().mockResolvedValue({ supported: true }),
    open: vi.fn(),
    exit: vi.fn(),
    ...overrides,
  };
}

describe('useSplitView', () => {
  it('挂载时读取运行时能力，不支持时记录原因', async () => {
    const capability = vi.fn().mockResolvedValue({ supported: false, reason: 'unsupported' });
    const { result } = renderHook(() =>
      useSplitView(binding, validVerification, createController({ capability })),
    );

    await waitFor(() =>
      expect(result.current.capability).toEqual({ supported: false, reason: 'unsupported' }),
    );
  });

  it('没有有效目标时不发起创建，只说明需要重新选页', async () => {
    const controller = createController();
    const { result } = renderHook(() => useSplitView(null, null, controller));

    expect(result.current.canOpen).toBe(false);
    await act(async () => {
      await result.current.open();
    });

    expect(controller.open).not.toHaveBeenCalled();
    expect(result.current.noticeKey).toBe('splitView.status.missing');
  });

  it('能力不支持时优先说明原因，不让后台发起创建', async () => {
    const controller = createController({
      capability: vi.fn().mockResolvedValue({ supported: false, reason: 'unsupported' }),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(false));

    await act(async () => {
      await result.current.open();
    });

    expect(controller.open).not.toHaveBeenCalled();
    expect(result.current.noticeKey).toBe('splitView.status.unsupported');
  });

  it('创建成功后保存配对并允许退出', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));

    await act(async () => {
      await result.current.open();
    });

    expect(controller.open).toHaveBeenCalledWith(binding);
    expect(result.current.pair).toEqual(pair);
    expect(result.current.canExit).toBe(true);
    expect(result.current.noticeKey).toBe('splitView.status.created');
  });

  it('复用用户已有分屏时不提供自动退出', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'paired', pair, canExit: false }),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));

    await act(async () => {
      await result.current.open();
    });

    expect(result.current.pair).toEqual(pair);
    expect(result.current.canExit).toBe(false);
    expect(result.current.noticeKey).toBe('splitView.status.paired');
  });

  it('已占用、目标失效与创建失败分别给出可理解提示，不保留新配对', async () => {
    const controller = createController({
      open: vi
        .fn()
        .mockResolvedValueOnce({ status: 'occupied' })
        .mockResolvedValueOnce({ status: 'moved' })
        .mockResolvedValueOnce({ status: 'failed', detail: 'create-rejected' }),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));

    await act(async () => {
      await result.current.open();
    });
    expect(result.current.noticeKey).toBe('splitView.status.occupied');

    await act(async () => {
      await result.current.open();
    });
    expect(result.current.noticeKey).toBe('splitView.status.moved');

    await act(async () => {
      await result.current.open();
    });
    expect(result.current.noticeKey).toBe('splitView.status.failed');
    expect(result.current.pair).toBeNull();
  });

  it('请求异常时提示失败，不伪造成功状态', async () => {
    const controller = createController({
      open: vi.fn().mockRejectedValue(new Error('port closed')),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));

    await act(async () => {
      await result.current.open();
    });

    expect(result.current.noticeKey).toBe('splitView.error.open');
    expect(result.current.pair).toBeNull();
  });

  it('退出成功清除配对并提示未关闭网页', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
      exit: vi.fn().mockResolvedValue({ status: 'released' }),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    await act(async () => {
      await result.current.open();
    });

    await act(async () => {
      await result.current.exit();
    });

    expect(controller.exit).toHaveBeenCalledWith(pair);
    expect(result.current.pair).toBeNull();
    expect(result.current.canExit).toBe(false);
    expect(result.current.noticeKey).toBe('splitView.status.released');
  });

  it('无法证明配对来源时不解除，也不再提供退出', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
      exit: vi.fn().mockResolvedValue({ status: 'unproven', detail: 'not-recorded' }),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    await act(async () => {
      await result.current.open();
    });

    await act(async () => {
      await result.current.exit();
    });

    expect(result.current.noticeKey).toBe('splitView.status.unproven');
    expect(result.current.canExit).toBe(false);
    expect(result.current.pair).toEqual(pair);
  });

  it('退出失败保留配对以便重试', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
      exit: vi.fn().mockRejectedValue(new Error('unsplit failed')),
    });
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    await act(async () => {
      await result.current.open();
    });

    await act(async () => {
      await result.current.exit();
    });

    expect(result.current.noticeKey).toBe('splitView.error.exit');
    expect(result.current.pair).toEqual(pair);
    expect(result.current.canExit).toBe(true);
  });

  it('目标失效时不能打开，但已创建的退出入口仍保留', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
    });
    const { result, rerender } = renderHook(
      ({ verification }: { verification: PageTargetVerification | null }) =>
        useSplitView(binding, verification, controller),
      { initialProps: { verification: validVerification as PageTargetVerification | null } },
    );
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    await act(async () => {
      await result.current.open();
    });

    rerender({ verification: { status: 'missing', binding } });

    expect(result.current.canOpen).toBe(false);
    expect(result.current.canExit).toBe(true);
  });

  it('主界面显式返回悬浮聊天：仅对可证明配对展示并调用后台释放', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
      returnToWidget: vi.fn().mockResolvedValue({ status: 'returned', capability: { supported: true } }),
    });
    const { result } = renderHook(() =>
      useSplitView(binding, validVerification, controller, 'conv-flights'),
    );
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    expect(result.current.canReturnToWidget).toBe(false);

    await act(async () => {
      await result.current.open();
    });
    expect(result.current.canReturnToWidget).toBe(true);

    let returned: boolean | undefined;
    await act(async () => {
      returned = await result.current.returnToWidget();
    });
    expect(returned).toBe(true);
    expect(controller.returnToWidget).toHaveBeenCalledWith({
      pair,
      conversationId: 'conv-flights',
    });
    expect(result.current.pair).toBeNull();
    expect(result.current.canReturnToWidget).toBe(false);
    expect(result.current.returnNoticeKey).toBeNull();
  });

  it('返回无法证明/失败时保留配对并给出原因；请求取消后可重试', async () => {
    const controller = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
      returnToWidget: vi.fn().mockResolvedValueOnce({
        status: 'unproven',
        capability: { supported: true },
      }),
    });
    const { result } = renderHook(() =>
      useSplitView(binding, validVerification, controller, 'conv-1'),
    );
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    await act(async () => {
      await result.current.open();
    });

    let returned: boolean | undefined;
    await act(async () => {
      returned = await result.current.returnToWidget();
    });
    expect(returned).toBe(false);
    expect(result.current.returnNoticeKey).toBe('splitView.status.unproven');
    expect(result.current.pair).toEqual(pair);
    expect(result.current.canReturnToWidget).toBe(true);

    (controller.returnToWidget as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('rpc down'));
    await act(async () => {
      returned = await result.current.returnToWidget();
    });
    expect(returned).toBe(false);
    expect(result.current.returnNoticeKey).toBe('splitView.error.exit');
    expect(result.current.pair).toEqual(pair);

    await act(async () => {
      result.current.dismiss();
    });
    expect(result.current.returnNoticeKey).toBeNull();
  });

  it('未创建配对或控制器不支持返回时不调用后台', async () => {
    const controller = createController();
    const { result } = renderHook(() => useSplitView(binding, validVerification, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(true));
    expect(result.current.canReturnToWidget).toBe(false);
    expect(await result.current.returnToWidget()).toBe(false);

    const noReturn = createController({
      open: vi.fn().mockResolvedValue({ status: 'created', pair, canExit: true }),
    });
    delete noReturn.returnToWidget;
    const view = renderHook(() => useSplitView(binding, validVerification, noReturn));
    await waitFor(() => expect(view.result.current.capability?.supported).toBe(true));
    await act(async () => {
      await view.result.current.open();
    });
    let returned: boolean | undefined;
    await act(async () => {
      returned = await view.result.current.returnToWidget();
    });
    expect(returned).toBe(false);
    expect(view.result.current.returnNoticeKey).toBe('splitView.error.exit');
  });
});

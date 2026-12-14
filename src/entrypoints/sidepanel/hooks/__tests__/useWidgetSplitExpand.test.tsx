import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SplitWidgetExpandResult } from '@/shared/types/split-view';

const flushFields = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../conversation-field-writer', () => ({
  flushConversationFields: flushFields,
}));

import { useWidgetSplitExpand, type WidgetSplitControllerLike } from '../useWidgetSplitExpand';

function setSearch(search: string): void {
  window.history.replaceState({}, '', `/${search}`);
}

function createController(
  overrides: Partial<WidgetSplitControllerLike> = {},
): WidgetSplitControllerLike {
  return {
    capability: vi.fn().mockResolvedValue({ supported: true }),
    expandWidget: vi.fn().mockResolvedValue({ status: 'handedOff', capability: { supported: true } }),
    ...overrides,
  };
}

beforeEach(() => {
  flushFields.mockClear();
  setSearch('?embedded=1&ws=token-1');
});

afterEach(() => {
  setSearch('');
});

describe('useWidgetSplitExpand', () => {
  it('非内嵌模式不探测能力、不可展开且不调用后台', async () => {
    const controller = createController();
    const { result } = renderHook(() => useWidgetSplitExpand(false, controller));
    await act(async () => {});

    expect(controller.capability).not.toHaveBeenCalled();
    expect(result.current.canExpand).toBe(false);
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.expand('conv-1');
    });
    expect(ok).toBe(false);
    expect(controller.expandWidget).not.toHaveBeenCalled();
  });

  it('支持环境可展开；点击先 flush 草稿再带令牌与会话请求后台', async () => {
    const controller = createController();
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() => expect(result.current.canExpand).toBe(true));

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.expand('conv-1');
    });

    expect(ok).toBe(true);
    expect(flushFields).toHaveBeenCalledTimes(1);
    expect(controller.expandWidget).toHaveBeenCalledWith({
      token: 'token-1',
      conversationId: 'conv-1',
    });
    expect(result.current.noticeKey).toBeNull();
  });

  it('无令牌时仍可由后台按发送标签核验；空会话也可展开', async () => {
    setSearch('?embedded=1');
    const controller = createController();
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() => expect(result.current.canExpand).toBe(true));

    await act(async () => {
      await result.current.expand(null);
    });

    expect(controller.expandWidget).toHaveBeenCalledWith({ conversationId: null });
  });

  it('不支持环境禁用展开并给出原因，不触发后台创建', async () => {
    const controller = createController({
      capability: vi.fn().mockResolvedValue({ supported: false, reason: 'unsupported' }),
    });
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() => expect(result.current.capability?.supported).toBe(false));
    expect(result.current.canExpand).toBe(false);

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.expand('conv-1');
    });
    expect(ok).toBe(false);
    expect(result.current.noticeKey).toBe('splitView.status.unsupported');
    expect(controller.expandWidget).not.toHaveBeenCalled();
  });

  it('能力探测失败按不支持降级，浮窗仍可用', async () => {
    const controller = createController({
      capability: vi.fn().mockRejectedValue(new Error('port closed')),
    });
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() =>
      expect(result.current.capability).toEqual({ supported: false, reason: 'unsupported' }),
    );
    expect(result.current.canExpand).toBe(false);
  });

  it.each([
    ['occupied', 'splitView.status.occupied'],
    ['unsupported', 'splitView.status.unsupported'],
    ['missing', 'splitView.status.missing'],
    ['moved', 'splitView.status.moved'],
    ['navigated', 'splitView.status.navigated'],
    ['restricted', 'splitView.status.restricted'],
    ['untrustedWindow', 'splitView.status.untrustedWindow'],
    ['failed', 'splitView.status.handoffFailed'],
  ] as const)('展开失败状态 %s 映射为可理解提示且不交接到主界面', async (status, key) => {
    const controller = createController({
      expandWidget: vi.fn().mockResolvedValue({
        status,
        capability: { supported: true },
      } satisfies SplitWidgetExpandResult),
    });
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() => expect(result.current.canExpand).toBe(true));

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.expand('conv-1');
    });
    expect(ok).toBe(false);
    expect(result.current.noticeKey).toBe(key);
    act(() => result.current.dismiss());
    expect(result.current.noticeKey).toBeNull();
  });

  it('请求异常时提示失败并保持浮窗可用', async () => {
    const controller = createController({
      expandWidget: vi.fn().mockRejectedValue(new Error('rpc failed')),
    });
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() => expect(result.current.canExpand).toBe(true));

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.expand('conv-1');
    });
    expect(ok).toBe(false);
    expect(result.current.noticeKey).toBe('splitView.error.expandFailed');
  });

  it('连续快速点击只发起一次展开', async () => {
    let resolveExpand: ((result: SplitWidgetExpandResult) => void) | undefined;
    const expandWidget = vi.fn(
      () =>
        new Promise<SplitWidgetExpandResult>((resolve) => {
          resolveExpand = resolve;
        }),
    );
    const controller = createController({ expandWidget });
    const { result } = renderHook(() => useWidgetSplitExpand(true, controller));
    await waitFor(() => expect(result.current.canExpand).toBe(true));

    let first: Promise<boolean> | undefined;
    let second: Promise<boolean> | undefined;
    act(() => {
      first = result.current.expand('conv-1');
      second = result.current.expand('conv-1');
    });
    expect(await second!).toBe(false);
    await waitFor(() => expect(expandWidget).toHaveBeenCalledTimes(1));
    expect(result.current.busy).toBe(true);
    await act(async () => {
      resolveExpand?.({ status: 'handedOff', capability: { supported: true } });
      await first;
    });
    expect(await first!).toBe(true);
    expect(result.current.busy).toBe(false);
  });
});

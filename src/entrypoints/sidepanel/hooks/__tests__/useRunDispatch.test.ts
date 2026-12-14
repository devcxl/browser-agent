import { StrictMode, createElement } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useRunDispatch } from '../useRunDispatch';
import type { PageTargetBinding } from '@/shared/types/page-target';

const target: PageTargetBinding = {
  windowId: 10,
  tabId: 2,
  url: 'https://shop.example/order',
  title: 'Order',
  boundAt: 1,
};

describe('useRunDispatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('核验成功后把目标交给运行，并在运行结束后释放派发锁', async () => {
    const resolvePageTarget = vi.fn().mockResolvedValue(target);
    const run = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useRunDispatch({ resolvePageTarget }));

    let dispatched: boolean | undefined;
    await act(async () => {
      dispatched = await result.current.dispatch('conv-1', run);
    });

    expect(dispatched).toBe(true);
    expect(run).toHaveBeenCalledWith('conv-1', target);
    expect(result.current.dispatching).toBe(false);
    expect(result.current.isDispatching()).toBe(false);
  });

  it('StrictMode 二次挂载后仍能复位 dispatching', async () => {
    vi.useRealTimers();
    const resolvePageTarget = vi.fn().mockResolvedValue(target);
    const run = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useRunDispatch({ resolvePageTarget }), {
      wrapper: ({ children }) => createElement(StrictMode, null, children),
    });

    await act(async () => {
      await result.current.dispatch('conv-1', run);
    });

    expect(run).toHaveBeenCalledWith('conv-1', target);
    expect(result.current.dispatching).toBe(false);
    expect(result.current.isDispatching()).toBe(false);
  });

  it('核验挂起超时后按无目标继续，并给出提示回调', async () => {
    const resolvePageTarget = vi.fn().mockReturnValue(new Promise(() => {}));
    const run = vi.fn().mockResolvedValue(undefined);
    const onTargetTimeout = vi.fn();
    const { result } = renderHook(() =>
      useRunDispatch({ resolvePageTarget, onTargetTimeout, timeoutMs: 50 }),
    );

    let promise: Promise<boolean> | undefined;
    act(() => {
      promise = result.current.dispatch('conv-1', run);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
      await promise;
    });

    expect(onTargetTimeout).toHaveBeenCalledWith('conv-1');
    expect(run).toHaveBeenCalledWith('conv-1', null);
    expect(result.current.dispatching).toBe(false);
  });

  it('核验抛错时按无目标继续，不阻断聊天', async () => {
    const resolvePageTarget = vi.fn().mockRejectedValue(new Error('rpc down'));
    const run = vi.fn().mockResolvedValue(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useRunDispatch({ resolvePageTarget }));

    await act(async () => {
      await result.current.dispatch('conv-1', run);
    });

    expect(run).toHaveBeenCalledWith('conv-1', null);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('派发锁存期间重复调用返回 false，调用方据此入队而不是丢消息', async () => {
    vi.useRealTimers();
    let releaseRun: (() => void) | undefined;
    const resolvePageTarget = vi.fn().mockResolvedValue(target);
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseRun = resolve;
        }),
    );
    const { result } = renderHook(() => useRunDispatch({ resolvePageTarget }));

    let first: Promise<boolean> | undefined;
    act(() => {
      first = result.current.dispatch('conv-1', run);
    });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));

    let second: boolean | undefined;
    await act(async () => {
      second = await result.current.dispatch('conv-1', run);
    });
    expect(second).toBe(false);
    expect(result.current.isDispatching()).toBe(true);

    await act(async () => {
      releaseRun?.();
      await first;
    });
    expect(result.current.isDispatching()).toBe(false);
  });
});

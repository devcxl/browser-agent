import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { parseHostInfoMessage, useEmbeddedHostBridge } from '../useEmbeddedHostBridge';

function dispatch(data: unknown, source: Window = window): void {
  window.dispatchEvent(new MessageEvent('message', { data, source }));
}

describe('parseHostInfoMessage', () => {
  it('解析合法 host-info 并裁剪主机名', () => {
    expect(
      parseHostInfoMessage({
        source: 'ba-floating-widget',
        type: 'host-info',
        hostname: '  example.com  ',
        canExpand: false,
      }),
    ).toEqual({ hostname: 'example.com', canExpand: false });
  });

  it('拒绝错误来源/类型/字段', () => {
    expect(parseHostInfoMessage(null)).toBeNull();
    expect(parseHostInfoMessage('host')).toBeNull();
    expect(
      parseHostInfoMessage({ source: 'other', type: 'host-info', hostname: 'a', canExpand: false }),
    ).toBeNull();
    expect(
      parseHostInfoMessage({
        source: 'ba-floating-widget',
        type: 'status',
        hostname: 'a',
        canExpand: false,
      }),
    ).toBeNull();
    expect(
      parseHostInfoMessage({
        source: 'ba-floating-widget',
        type: 'host-info',
        hostname: 1,
        canExpand: false,
      }),
    ).toBeNull();
    expect(
      parseHostInfoMessage({
        source: 'ba-floating-widget',
        type: 'host-info',
        hostname: 'a',
        canExpand: 'yes',
      }),
    ).toBeNull();
    expect(
      parseHostInfoMessage({
        source: 'ba-floating-widget',
        type: 'host-info',
        hostname: '   ',
        canExpand: false,
      }),
    ).toBeNull();
  });
});

describe('useEmbeddedHostBridge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('嵌入模式下接收父窗口 host-info 并回调', () => {
    const onInfo = vi.fn();
    renderHook(() => useEmbeddedHostBridge(true, onInfo));

    act(() => {
      dispatch({
        source: 'ba-floating-widget',
        type: 'host-info',
        hostname: 'example.com',
        canExpand: true,
      });
    });

    expect(onInfo).toHaveBeenCalledWith({ hostname: 'example.com', canExpand: true });
  });

  it('挂载时主动请求宿主信息，避免错过 load 首条消息', () => {
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    renderHook(() => useEmbeddedHostBridge(true, vi.fn()));

    expect(post).toHaveBeenCalledWith(
      { source: 'ba-floating-widget', type: 'host-info-request' },
      '*',
    );
    post.mockRestore();
  });

  it('非嵌入模式不注册监听', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const onInfo = vi.fn();
    renderHook(() => useEmbeddedHostBridge(false, onInfo));

    expect(addSpy.mock.calls.filter(([type]) => type === 'message')).toHaveLength(0);
  });

  it('忽略非父窗口来源与非法消息', () => {
    const onInfo = vi.fn();
    renderHook(() => useEmbeddedHostBridge(true, onInfo));

    act(() => {
      dispatch(
        {
          source: 'ba-floating-widget',
          type: 'host-info',
          hostname: 'evil.example',
          canExpand: true,
        },
        {} as Window,
      );
      dispatch({ source: 'other', type: 'host-info', hostname: 'example.com', canExpand: true });
    });

    expect(onInfo).not.toHaveBeenCalled();
  });

  it('卸载时移除监听', () => {
    const onInfo = vi.fn();
    const { unmount } = renderHook(() => useEmbeddedHostBridge(true, onInfo));
    unmount();

    act(() => {
      dispatch({
        source: 'ba-floating-widget',
        type: 'host-info',
        hostname: 'example.com',
        canExpand: false,
      });
    });

    expect(onInfo).not.toHaveBeenCalled();
  });
});

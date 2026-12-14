import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { parseHostInfoMessage, useEmbeddedHostBridge } from '../useEmbeddedHostBridge';

function dispatch(data: unknown, source: Window = window, origin = 'https://example.com'): void {
  window.dispatchEvent(new MessageEvent('message', { data, source, origin }));
}

const validMessage = {
  source: 'ba-floating-widget',
  type: 'host-info',
  hostname: 'example.com',
};

describe('parseHostInfoMessage', () => {
  it('解析合法 host-info，主机名与 event.origin 一致时返回展示值', () => {
    expect(parseHostInfoMessage(validMessage, 'https://example.com')).toEqual({
      hostname: 'example.com',
    });
  });

  it('忽略协议中多余的能力字段：能力不由宿主页面消息决定', () => {
    expect(
      parseHostInfoMessage({ ...validMessage, canExpand: true }, 'https://example.com'),
    ).toEqual({ hostname: 'example.com' });
  });

  it('origin 与声明主机名不一致时拒绝（禁止冒充其他站点）', () => {
    expect(
      parseHostInfoMessage({ ...validMessage, hostname: 'bank.example' }, 'https://example.com'),
    ).toBeNull();
  });

  it('origin 为 null/非法或主机名为空时拒绝', () => {
    expect(parseHostInfoMessage(validMessage, '')).toBeNull();
    expect(parseHostInfoMessage(validMessage, 'null')).toBeNull();
    expect(parseHostInfoMessage(validMessage, 'not a url')).toBeNull();
    expect(
      parseHostInfoMessage({ ...validMessage, hostname: '   ' }, 'https://example.com'),
    ).toBeNull();
  });

  it('拒绝错误来源/类型/字段', () => {
    expect(parseHostInfoMessage(null, 'https://example.com')).toBeNull();
    expect(parseHostInfoMessage('host', 'https://example.com')).toBeNull();
    expect(
      parseHostInfoMessage(
        { source: 'other', type: 'host-info', hostname: 'example.com' },
        'https://example.com',
      ),
    ).toBeNull();
    expect(
      parseHostInfoMessage(
        { source: 'ba-floating-widget', type: 'status', hostname: 'example.com' },
        'https://example.com',
      ),
    ).toBeNull();
    expect(
      parseHostInfoMessage(
        { source: 'ba-floating-widget', type: 'host-info', hostname: 1 },
        'https://example.com',
      ),
    ).toBeNull();
  });
});

describe('useEmbeddedHostBridge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('嵌入模式下接收父窗口 host-info 并回调（capability 字段被丢弃）', () => {
    const onInfo = vi.fn();
    renderHook(() => useEmbeddedHostBridge(true, onInfo));

    act(() => {
      dispatch({ ...validMessage, canExpand: true });
    });

    expect(onInfo).toHaveBeenCalledWith({ hostname: 'example.com' });
  });

  it('拒绝宿主页脚本伪造的其他站点 hostname', () => {
    const onInfo = vi.fn();
    renderHook(() => useEmbeddedHostBridge(true, onInfo));

    act(() => {
      dispatch({ ...validMessage, hostname: 'bank.example' }, window, 'https://example.com');
    });

    expect(onInfo).not.toHaveBeenCalled();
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
      dispatch(validMessage, {} as Window);
      dispatch(
        { source: 'other', type: 'host-info', hostname: 'example.com' },
        window,
        'https://example.com',
      );
    });

    expect(onInfo).not.toHaveBeenCalled();
  });

  it('卸载时移除监听', () => {
    const onInfo = vi.fn();
    const { unmount } = renderHook(() => useEmbeddedHostBridge(true, onInfo));
    unmount();

    act(() => {
      dispatch(validMessage);
    });

    expect(onInfo).not.toHaveBeenCalled();
  });
});

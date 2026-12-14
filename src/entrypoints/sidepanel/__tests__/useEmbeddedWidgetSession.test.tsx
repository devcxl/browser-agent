import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmbeddedWidgetSession } from '../hooks/useEmbeddedWidgetSession';

const client = vi.hoisted(() => ({
  load: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/shared/widget-session-client', () => ({
  loadWidgetTabSession: client.load,
  updateWidgetTabSession: client.update,
}));

const SESSION = { token: 'token-9', open: false, conversationId: 'conv-9' };

function setSearch(search: string): void {
  window.history.replaceState({}, '', `/${search}`);
}

beforeEach(() => {
  client.load.mockReset().mockResolvedValue(SESSION);
  client.update.mockReset().mockResolvedValue(SESSION);
});

afterEach(() => {
  setSearch('');
});

describe('useEmbeddedWidgetSession', () => {
  it('非嵌入模式不读取也不上报标签会话', async () => {
    setSearch('?embedded=0');
    const { result } = renderHook(() => useEmbeddedWidgetSession(false));

    await act(async () => {});
    expect(client.load).not.toHaveBeenCalled();
    expect(result.current.loaded).toBe(false);

    result.current.reportConversation('conv-x');
    expect(client.update).not.toHaveBeenCalled();
  });

  it('嵌入模式用地址里的令牌读取本标签会话', async () => {
    setSearch('?embedded=1&ws=token-9');
    const { result } = renderHook(() => useEmbeddedWidgetSession(true));

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(client.load).toHaveBeenCalledWith('token-9');
    expect(result.current.conversationId).toBe('conv-9');
    expect(result.current.revision).toBe(1);
  });

  it('用户切换会话后带令牌上报', async () => {
    setSearch('?embedded=1&ws=token-9');
    const { result } = renderHook(() => useEmbeddedWidgetSession(true));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    result.current.reportConversation('conv-next');

    expect(client.update).toHaveBeenCalledWith({ token: 'token-9', conversationId: 'conv-next' });
  });

  it('bfcache 恢复时重新读取；较新记录产生新 revision', async () => {
    setSearch('?embedded=1&ws=token-9');
    const { result } = renderHook(() => useEmbeddedWidgetSession(true));
    await waitFor(() => expect(result.current.revision).toBe(1));

    client.load.mockResolvedValue({ ...SESSION, conversationId: 'conv-new', open: true });
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });

    await waitFor(() => expect(result.current.revision).toBe(2));
    expect(result.current.conversationId).toBe('conv-new');
    // 同时递增重建代次：旧视图的消息/草稿不得继续代表当前会话
    expect(result.current.restoreEpoch).toBe(1);
  });

  it('非 bfcache 的 pageshow 不重复读取', async () => {
    setSearch('?embedded=1&ws=token-9');
    const { result } = renderHook(() => useEmbeddedWidgetSession(true));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    });

    expect(client.load).toHaveBeenCalledTimes(1);
    expect(result.current.restoreEpoch).toBe(0);
  });

  it('读取失败（后台未就绪）保持当前视图，不回退为无会话', async () => {
    setSearch('?embedded=1&ws=token-9');
    const { result } = renderHook(() => useEmbeddedWidgetSession(true));
    await waitFor(() => expect(result.current.revision).toBe(1));

    client.load.mockResolvedValue(null);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });

    await act(async () => {});
    expect(result.current.revision).toBe(1);
    expect(result.current.conversationId).toBe('conv-9');
  });

  it('地址没有令牌时仍按 sender.tab 读取（不传 token）', async () => {
    setSearch('?embedded=1');
    const { result } = renderHook(() => useEmbeddedWidgetSession(true));

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(client.load).toHaveBeenCalledWith(undefined);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const mockRequest = vi.hoisted(() => vi.fn());

vi.mock('@/shared/jsonrpc/client', () => ({
  JsonRpcClient: vi.fn().mockImplementation(function () {
    return { request: mockRequest };
  }),
}));

import { useMentionableTabs } from '../useMentionableTabs';

describe('useMentionableTabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('刷新当前窗口标签页，过滤缺少 id 的项', async () => {
    mockRequest.mockResolvedValue([
      { id: 1, windowId: 10, title: 'A', url: 'https://a.test/', active: true },
      { title: 'no id' },
      { id: 2 },
    ]);

    const { result } = renderHook(() => useMentionableTabs());
    await act(async () => {
      await result.current.refresh();
    });

    expect(mockRequest).toHaveBeenCalledWith('tabs.query', {
      queryInfo: { currentWindow: true },
    });
    expect(result.current.tabs).toEqual([
      { id: 1, windowId: 10, title: 'A', url: 'https://a.test/', active: true },
      { id: 2, active: false },
    ]);
  });

  it('查询失败时清空列表并告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockRequest.mockRejectedValue(new Error('rpc unavailable'));

    const { result } = renderHook(() => useMentionableTabs());
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.tabs).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

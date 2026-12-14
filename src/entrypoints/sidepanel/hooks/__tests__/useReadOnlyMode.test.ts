import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useReadOnlyMode } from '../useReadOnlyMode';
import { mockBrowserStorage } from '../../__tests__/test-utils';

let storage: Record<string, unknown>;
let mock: ReturnType<typeof mockBrowserStorage>;

beforeEach(() => {
  mock = mockBrowserStorage();
  storage = mock.storage;
});

describe('useReadOnlyMode', () => {
  it('默认关闭，开启后写入偏好', async () => {
    const { result } = renderHook(() => useReadOnlyMode());

    await waitFor(() => expect(result.current[0]).toBe(false));

    await act(async () => {
      await result.current[1](true);
    });

    expect(result.current[0]).toBe(true);
    expect(storage.preferences).toMatchObject({ readOnlyMode: true });
  });

  it('读取已保存的开启状态', async () => {
    storage.preferences = {
      theme: 'system',
      sidebarExpanded: true,
      reasoningAutoExpand: false,
      readOnlyMode: true,
    };

    const { result } = renderHook(() => useReadOnlyMode());

    await waitFor(() => expect(result.current[0]).toBe(true));
  });

  it('写入失败时回退到上次有效值并抛出，供保存状态提示', async () => {
    const { result } = renderHook(() => useReadOnlyMode());
    await waitFor(() => expect(result.current[0]).toBe(false));

    mock.local.set.mockRejectedValueOnce(new Error('storage denied'));

    await act(async () => {
      await expect(result.current[1](true)).rejects.toThrow('storage denied');
    });

    // 界面不得显示一个并未落盘的只读开关
    expect(result.current[0]).toBe(false);
  });
});

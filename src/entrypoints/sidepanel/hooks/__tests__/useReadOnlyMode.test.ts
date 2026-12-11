import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useReadOnlyMode } from '../useReadOnlyMode';
import { mockBrowserStorage } from '../../__tests__/test-utils';

let storage: Record<string, unknown>;

beforeEach(() => {
  ({ storage } = mockBrowserStorage());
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
});

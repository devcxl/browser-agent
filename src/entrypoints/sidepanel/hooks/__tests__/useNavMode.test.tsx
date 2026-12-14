import { describe, it, expect, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { NAV_PERSISTENT_MIN_WIDTH, resolveNavMode, useNavMode } from '../useNavMode';

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  window.dispatchEvent(new Event('resize'));
}

afterEach(() => {
  act(() => setViewportWidth(1024));
});

describe('resolveNavMode', () => {
  it('按扩展视图实际宽度在常驻导航与抽屉间切换', () => {
    expect(resolveNavMode(NAV_PERSISTENT_MIN_WIDTH)).toBe('persistent');
    expect(resolveNavMode(NAV_PERSISTENT_MIN_WIDTH - 1)).toBe('drawer');
    expect(resolveNavMode(0)).toBe('drawer');
  });
});

describe('useNavMode', () => {
  it('随窗口宽度双向切换，窄变宽时恢复常驻导航', () => {
    setViewportWidth(1024);
    const { result } = renderHook(() => useNavMode());
    expect(result.current.mode).toBe('persistent');

    act(() => setViewportWidth(420));
    expect(result.current).toMatchObject({ mode: 'drawer', width: 420 });

    act(() => setViewportWidth(760));
    expect(result.current).toMatchObject({ mode: 'persistent', width: 760 });
  });
});

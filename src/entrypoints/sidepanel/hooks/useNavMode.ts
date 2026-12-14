import { useEffect, useState } from 'react';

/** 扩展视图宽于此值时导航常驻；低于该值折叠为抽屉（原型参考约 565px）。 */
export const NAV_PERSISTENT_MIN_WIDTH = 560;

export type NavMode = 'persistent' | 'drawer';

/**
 * 只按扩展视图的实际可用宽度决定布局，不按显示器型号或宿主分屏比例判断。
 * 扩展页与内嵌 iframe 的 `window.innerWidth` 就是其自身可用宽度。
 */
export function resolveNavMode(width: number): NavMode {
  return width >= NAV_PERSISTENT_MIN_WIDTH ? 'persistent' : 'drawer';
}

function readViewportWidth(): number {
  if (typeof window === 'undefined') return NAV_PERSISTENT_MIN_WIDTH;
  return window.innerWidth || NAV_PERSISTENT_MIN_WIDTH;
}

/**
 * 双向响应宽度变化：变宽恢复常驻导航，变窄折叠为抽屉。
 * 只更新模式，不操作焦点、不卸载聊天区，避免抢输入焦点或丢草稿/阅读位置。
 */
export function useNavMode(): { mode: NavMode; width: number } {
  const [width, setWidth] = useState(readViewportWidth);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => setWidth(readViewportWidth());
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  return { mode: resolveNavMode(width), width };
}

import { clampTop, resolveSide } from './drag';
import { BUTTON_SIZE, WIDGET_VIEWPORT_MARGIN, type ButtonPosition } from './widget-geometry';

/** 当前视口下按钮实际可用的 top；只修正显示，不回写持久化配置。 */
export function effectiveTop(top: number, viewportHeight: number): number {
  return clampTop(top, BUTTON_SIZE, viewportHeight);
}

/** 应用吸附定位（无拖拽状态） */
export function applyButtonTransform(
  btn: HTMLButtonElement,
  position: ButtonPosition,
  viewportHeight: number,
): void {
  const style = btn.style;
  const top = effectiveTop(position.top, viewportHeight);

  style.left = 'auto';
  style.right = 'auto';
  style.top = `${top}px`;
  style.bottom = 'auto';

  if (position.side === 'left') {
    style.left = `${WIDGET_VIEWPORT_MARGIN}px`;
  } else {
    style.right = `${WIDGET_VIEWPORT_MARGIN}px`;
  }

  style.transform = 'none';
}

/** 应用拖拽期间的瞬时 transform；基准位置与吸附态一致，避免途中跳回越界坐标 */
export function applyDragTransform(
  btn: HTMLButtonElement,
  position: ButtonPosition,
  offset: { x: number; y: number },
  viewportHeight: number,
): void {
  const top = effectiveTop(position.top, viewportHeight);
  const style = btn.style;

  style.left = 'auto';
  style.right = 'auto';
  if (position.side === 'left') {
    style.left = `${WIDGET_VIEWPORT_MARGIN}px`;
  } else {
    style.right = `${WIDGET_VIEWPORT_MARGIN}px`;
  }
  style.top = `${top}px`;
  style.bottom = 'auto';
  style.transform = `translate(${offset.x}px, ${offset.y}px)`;
}

/** 松手后计算吸附位置。 */
export function computeSnapPosition(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number,
): ButtonPosition {
  return {
    side: resolveSide(clientX, viewportWidth),
    top: clampTop(clientY - BUTTON_SIZE / 2, BUTTON_SIZE, viewportHeight),
  };
}

import { isClick } from './drag';
import { LONG_PRESS_DURATION } from './widget-geometry';

interface Deps {
  getButton: () => HTMLButtonElement | null;
  /** 拖拽中更新瞬时位移 */
  applyDrag: (offset: { x: number; y: number }) => void;
  /** 视为点击：切换面板 */
  onTap: () => void;
  /** 长按且未移动：打开快捷菜单 */
  onLongPress: () => void;
  /** 视为拖拽：按松手坐标吸附 */
  onSnap: (clientX: number, clientY: number) => void;
}

/**
 * 按钮拖拽/点击/长按状态机。
 * 把指针状态从 FloatingWidget 拆出，避免 DOM 组装、定位与手势逻辑挤在一个类里。
 */
export class DragController {
  private isDragging = false;
  private pointerStart = { x: 0, y: 0 };
  private pointerMoved = 0;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private deps: Deps) {}

  pointerDown(e: PointerEvent): void {
    e.preventDefault();
    this.isDragging = true;
    this.pointerStart = { x: e.clientX, y: e.clientY };
    this.pointerMoved = 0;

    const btn = this.deps.getButton();
    if (btn) {
      btn.classList.add('dragging');
      btn.setPointerCapture(e.pointerId);
    }

    this.cancelLongPress();
    this.longPressTimer = setTimeout(() => {
      if (!this.isDragging) return;
      if (isClick(this.pointerMoved)) {
        this.deps.onLongPress();
      }
    }, LONG_PRESS_DURATION);
  }

  pointerMove(e: PointerEvent): void {
    if (!this.isDragging) return;

    const dx = e.clientX - this.pointerStart.x;
    const dy = e.clientY - this.pointerStart.y;
    this.pointerMoved = Math.abs(dx) + Math.abs(dy);

    if (!isClick(this.pointerMoved)) {
      this.cancelLongPress();
    }

    this.deps.applyDrag({ x: dx, y: dy });
  }

  pointerUp(e: PointerEvent): void {
    if (!this.isDragging) return;
    this.isDragging = false;
    this.cancelLongPress();

    const btn = this.deps.getButton();
    if (btn) {
      btn.classList.remove('dragging');
      try {
        btn.releasePointerCapture(e.pointerId);
      } catch {
        /* noop */
      }
    }

    if (isClick(this.pointerMoved)) {
      this.deps.onTap();
    } else {
      this.deps.onSnap(e.clientX, e.clientY);
    }
  }

  cancel(): void {
    this.isDragging = false;
    this.cancelLongPress();
  }

  private cancelLongPress(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }
}

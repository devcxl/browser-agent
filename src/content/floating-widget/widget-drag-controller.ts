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
  /** 手势取消（pointercancel / lostpointercapture）时恢复现场 */
  onCancel?: () => void;
}

/**
 * 按钮拖拽/点击/长按状态机。
 * 把指针状态从 FloatingWidget 拆出，避免 DOM 组装、定位与手势逻辑挤在一个类里。
 *
 * - 位移未超过点击阈值前不进入拖拽态、不驱动按钮/浮窗移动；
 * - 按下后改在 window 上监听 move/up/cancel：按钮被整页元素或 iframe 覆盖时仍能
 *   收到指针移动，不依赖 Pointer Capture 在跨 iframe 场景下的行为；
 * - 同时保留 pointercancel / lostpointercapture 收尾，避免手势卡死。
 */
export class DragController {
  /** 指针是否按下（含尚未超过阈值的微动阶段） */
  private isPointerDown = false;
  /** 是否已超过阈值进入拖拽态 */
  private isDragging = false;
  private pointerId: number | null = null;
  private pointerStart = { x: 0, y: 0 };
  private pointerMoved = 0;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly onWindowMove = (event: PointerEvent) => this.pointerMove(event);
  private readonly onWindowUp = (event: PointerEvent) => this.pointerUp(event);
  private readonly onWindowCancel = () => this.cancel();

  constructor(private deps: Deps) {}

  pointerDown(e: PointerEvent): void {
    e.preventDefault();
    this.isPointerDown = true;
    this.isDragging = false;
    this.pointerId = e.pointerId;
    this.pointerStart = { x: e.clientX, y: e.clientY };
    this.pointerMoved = 0;

    window.addEventListener('pointermove', this.onWindowMove);
    window.addEventListener('pointerup', this.onWindowUp);
    window.addEventListener('pointercancel', this.onWindowCancel);

    this.cancelLongPress();
    this.longPressTimer = setTimeout(() => {
      if (!this.isPointerDown || this.isDragging) return;
      if (isClick(this.pointerMoved)) {
        this.deps.onLongPress();
      }
    }, LONG_PRESS_DURATION);
  }

  private pointerMove(e: PointerEvent): void {
    if (!this.isPointerDown) return;

    const dx = e.clientX - this.pointerStart.x;
    const dy = e.clientY - this.pointerStart.y;
    this.pointerMoved = Math.abs(dx) + Math.abs(dy);

    // 未超过点击阈值：不进入拖拽态，也不驱动按钮/浮窗移动
    if (isClick(this.pointerMoved)) return;

    this.cancelLongPress();
    if (!this.isDragging) {
      this.isDragging = true;
      this.deps.getButton()?.classList.add('dragging');
    }
    this.deps.applyDrag({ x: dx, y: dy });
  }

  private pointerUp(e: PointerEvent): void {
    if (!this.isPointerDown) return;
    const wasDragging = this.isDragging;
    this.isPointerDown = false;
    this.isDragging = false;
    this.cancelLongPress();
    this.removeWindowListeners();

    const btn = this.deps.getButton();
    this.pointerId = null;
    btn?.classList.remove('dragging');

    if (wasDragging) {
      this.deps.onSnap(e.clientX, e.clientY);
    } else if (isClick(this.pointerMoved)) {
      this.deps.onTap();
    }
  }

  /** pointercancel / lostpointercapture：结束手势并恢复拖拽前状态（不触发点击/吸附） */
  cancel(): void {
    if (!this.isPointerDown && !this.isDragging) return;
    const wasDragging = this.isDragging;
    this.isPointerDown = false;
    this.isDragging = false;
    this.cancelLongPress();
    this.removeWindowListeners();

    this.deps.getButton()?.classList.remove('dragging');
    this.pointerId = null;
    this.pointerMoved = 0;
    void wasDragging;
    this.deps.onCancel?.();
  }

  private removeWindowListeners(): void {
    window.removeEventListener('pointermove', this.onWindowMove);
    window.removeEventListener('pointerup', this.onWindowUp);
    window.removeEventListener('pointercancel', this.onWindowCancel);
  }

  private cancelLongPress(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }
}

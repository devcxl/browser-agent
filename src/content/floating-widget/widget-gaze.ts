import type { Vec2 } from './grokbot';
import { computeGaze } from './gaze';
import { GAZE_EPSILON } from './widget-geometry';

interface GazeTarget {
  update(update: { gaze: Vec2 }): void;
}

interface Deps {
  getButton: () => HTMLButtonElement | null;
  getBot: () => GazeTarget | null;
}

/** 眼睛追踪：合并高频 pointermove 到一帧，并跳过微小抖动。 */
export class GazeTracker {
  private rafId: number | null = null;
  private pendingPointer: { x: number; y: number } | null = null;
  private lastGaze: Vec2 = { x: 0, y: 0 };

  constructor(private deps: Deps) {}

  handlePointerMove(e: PointerEvent): void {
    this.pendingPointer = { x: e.clientX, y: e.clientY };
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.applyPending();
    });
  }

  /** 指针离开文档或窗口失焦：取消待执行帧并回正 */
  reset(): void {
    this.cancelFrame();
    this.pendingPointer = null;
    this.lastGaze = { x: 0, y: 0 };
    this.deps.getBot()?.update({ gaze: { x: 0, y: 0 } });
  }

  destroy(): void {
    this.cancelFrame();
    this.pendingPointer = null;
  }

  private applyPending(): void {
    const pointer = this.pendingPointer;
    const btn = this.deps.getButton();
    const bot = this.deps.getBot();
    this.pendingPointer = null;
    // 监听仅在 bot 存在时绑定，且销毁会先取消待执行帧；判空是防御性兜底
    if (!pointer || !btn || !bot) return;

    const rect = btn.getBoundingClientRect();
    const gaze = computeGaze({
      pointerX: pointer.x,
      pointerY: pointer.y,
      centerX: rect.left + rect.width / 2,
      centerY: rect.top + rect.height / 2,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });

    if (
      Math.abs(gaze.x - this.lastGaze.x) < GAZE_EPSILON &&
      Math.abs(gaze.y - this.lastGaze.y) < GAZE_EPSILON
    ) {
      return;
    }

    this.lastGaze = gaze;
    bot.update({ gaze });
  }

  private cancelFrame(): void {
    if (this.rafId === null) return;
    cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }
}

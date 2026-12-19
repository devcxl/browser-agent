import { DEFAULT_ACCENT_COLOR } from '@/shared/accent-palette';
import { PANEL_DEFAULT_HEIGHT, PANEL_DEFAULT_WIDTH } from '@/shared/panel-size';
import { BUTTON_SIZE } from './widget-geometry';

/** 内联 Shadow DOM CSS（约 120 行），零外部依赖 */
export const SHADOW_CSS = /* css */ `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 14px;
  line-height: 1.4;
  pointer-events: none;
}

.float-btn {
  all: unset;
  /* 需严格高于 .panel-container，否则面板覆盖按钮区域时无法再点按钮关闭面板。 */
  position: relative;
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  width: ${BUTTON_SIZE}px;
  height: ${BUTTON_SIZE}px;
  border-radius: 50%;
  /* 头像本体直接可见：按钮自身不加底色/描边，只用 drop-shadow 保留悬浮感 */
  background: transparent;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.28));
  cursor: pointer;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  transition: filter 0.2s ease, transform 0.15s ease;
  position: fixed;
}

.float-btn:hover {
  filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.35));
  transform: scale(1.06);
}

.float-btn:active {
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.22));
  transform: scale(0.96);
}

.float-btn canvas {
  width: ${BUTTON_SIZE}px;
  height: ${BUTTON_SIZE}px;
  display: block;
  pointer-events: none;
  -webkit-user-drag: none;
  user-select: none;
}

.float-btn.dragging {
  transition: none;
  filter: drop-shadow(0 6px 14px rgba(0, 0, 0, 0.32));
}

/* 展开态：球变为收起入口（×），头像暂时隐去 */
.float-btn.is-open {
  background: var(--ba-accent, ${DEFAULT_ACCENT_COLOR});
}

.float-btn.is-open canvas {
  opacity: 0;
}

.float-btn-close {
  display: none;
  position: absolute;
  inset: 0;
  align-items: center;
  justify-content: center;
  font-size: 30px;
  font-weight: 300;
  line-height: 1;
  color: #ffffff;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}

.float-btn.is-open .float-btn-close {
  display: flex;
}

/* Canvas 不可用时的兜底：至少保留可见的圆形点击目标（与头像主体同色） */
.float-btn.avatar-unavailable {
  background: ${DEFAULT_ACCENT_COLOR};
}

.float-btn.avatar-unavailable.is-open {
  background: var(--ba-accent, ${DEFAULT_ACCENT_COLOR});
}

.context-menu {
  position: fixed;
  min-width: 140px;
  background: #ffffff;
  border-radius: 8px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15), 0 0 0 1px rgba(0, 0, 0, 0.06);
  padding: 4px;
  display: none;
  pointer-events: auto;
  z-index: 2147483647;
  animation: menu-fade-in 0.15s ease-out;
}

.context-menu.visible {
  display: block;
}

.context-menu-item {
  all: unset;
  display: block;
  width: 100%;
  padding: 8px 12px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  color: #1a1a1a;
  box-sizing: border-box;
  white-space: nowrap;
}

.context-menu-item:hover {
  background: #f0f0f0;
}

.context-menu-item:active {
  background: #e0e0e0;
}

.panel-container {
  position: fixed;
  width: ${PANEL_DEFAULT_WIDTH}px;
  height: min(${PANEL_DEFAULT_HEIGHT}px, calc(100vh - 24px));
  height: min(${PANEL_DEFAULT_HEIGHT}px, calc(100dvh - 24px));
  max-width: calc(100vw - 24px);
  background: #ffffff;
  border-radius: 18px;
  box-shadow:
    0 12px 46px rgba(17, 49, 51, 0.18),
    0 1px 6px rgba(20, 37, 38, 0.1);
  overflow: hidden;
  pointer-events: auto;
  display: none;
  --panel-enter-x: 28px;
  opacity: 0;
  transform: translateX(var(--panel-enter-x));
  transition: opacity 0.2s ease, transform 0.2s ease;
  /* 必须低于 .float-btn（2147483647）：两者同侧时面板覆盖按钮区域，
     面板若同级或更高会使「再点按钮关闭面板」不可达（spec §7.3）。 */
  z-index: 2147483646;
}

.panel-container[data-ball-side="left"] {
  --panel-enter-x: -28px;
}

.panel-container.open {
  opacity: 1;
  transform: none;
}

/* 拖球手势期间面板让出指针事件，避免 iframe 拦截快速拖动的 pointermove。 */
.panel-container.drag-passthrough,
.panel-container.drag-passthrough iframe,
.panel-container.drag-passthrough .resize-handle {
  pointer-events: none;
}

.panel-container iframe {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
}

/* 边框/边角缩放热区：贴在浮窗内缘，高于 iframe 以便直接拖拽。 */
.resize-handle {
  position: absolute;
  z-index: 5;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: auto;
}

.resize-handle[data-edge="left"],
.resize-handle[data-edge="right"] {
  top: 12px;
  bottom: 12px;
  width: 8px;
  cursor: ew-resize;
}

.resize-handle[data-edge="left"] {
  left: 0;
}

.resize-handle[data-edge="right"] {
  right: 0;
}

.resize-handle[data-edge="top"],
.resize-handle[data-edge="bottom"] {
  left: 12px;
  right: 12px;
  height: 8px;
  cursor: ns-resize;
}

.resize-handle[data-edge="top"] {
  top: 0;
}

.resize-handle[data-edge="bottom"] {
  bottom: 0;
}

.resize-handle[data-edge="nw"],
.resize-handle[data-edge="ne"],
.resize-handle[data-edge="sw"],
.resize-handle[data-edge="se"] {
  width: 16px;
  height: 16px;
}

.resize-handle[data-edge="nw"] { left: 0; top: 0; cursor: nwse-resize; }
.resize-handle[data-edge="ne"] { right: 0; top: 0; cursor: nesw-resize; }
.resize-handle[data-edge="sw"] { left: 0; bottom: 0; cursor: nesw-resize; }
.resize-handle[data-edge="se"] { right: 0; bottom: 0; cursor: nwse-resize; }

/* 球在右时只允许向左侧（远离球）展开：隐藏右边及右侧角 handle。 */
.panel-container[data-ball-side="right"] .resize-handle[data-edge="right"],
.panel-container[data-ball-side="right"] .resize-handle[data-edge="ne"],
.panel-container[data-ball-side="right"] .resize-handle[data-edge="se"] {
  display: none;
}

/* 球在左时只允许向右侧（远离球）展开：隐藏左边及左侧角 handle。 */
.panel-container[data-ball-side="left"] .resize-handle[data-edge="left"],
.panel-container[data-ball-side="left"] .resize-handle[data-edge="nw"],
.panel-container[data-ball-side="left"] .resize-handle[data-edge="sw"] {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .panel-container,
  .panel-container.open {
    transition: none;
    transform: none;
  }
}

@keyframes menu-fade-in {
  from { opacity: 0; transform: scale(0.95); }
  to   { opacity: 1; transform: scale(1); }
}
`;

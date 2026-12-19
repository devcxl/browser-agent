/**
 * 悬浮聊天面板尺寸规则。
 *
 * - 默认 380×640（手机大小）；
 * - 用户可在浮窗边缘直接拖拽缩放，宽度限制 340–560px，高度最低 420px；
 * - 所有尺寸同时受当前视口收敛，保留 12px 安全边距；视口上限优先，不溢出。
 */

export interface PanelSize {
  width: number;
  height: number;
}

export const PANEL_DEFAULT_WIDTH = 380;
export const PANEL_DEFAULT_HEIGHT = 640;
export const PANEL_MIN_WIDTH = 340;
export const PANEL_MAX_WIDTH = 560;
export const PANEL_MIN_HEIGHT = 420;
/** 浮窗与视口边缘的安全边距（px） */
export const PANEL_VIEWPORT_MARGIN = 12;
/** 浮窗与悬浮球之间的水平间距（px） */
export const PANEL_BALL_GAP = 14;

export const PANEL_DEFAULT_SIZE: PanelSize = {
  width: PANEL_DEFAULT_WIDTH,
  height: PANEL_DEFAULT_HEIGHT,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** 归一化已持久化或用户调整的尺寸（只做静态范围，不处理动态视口）。非法值返回 undefined。 */
export function normalizePanelSize(value: unknown): PanelSize | undefined {
  if (!isRecord(value)) return undefined;
  const rawWidth = value.width;
  const rawHeight = value.height;
  if (
    typeof rawWidth !== 'number' ||
    !Number.isFinite(rawWidth) ||
    typeof rawHeight !== 'number' ||
    !Number.isFinite(rawHeight)
  ) {
    return undefined;
  }
  return {
    width: clamp(Math.round(rawWidth), PANEL_MIN_WIDTH, PANEL_MAX_WIDTH),
    height: Math.max(PANEL_MIN_HEIGHT, Math.round(rawHeight)),
  };
}

/** 生成实际渲染尺寸：缺省使用默认 380×640，并受当前视口（减去两侧安全边距）收敛。 */
export function resolvePanelSize(
  size: PanelSize | undefined,
  viewportWidth?: number,
  viewportHeight?: number,
): PanelSize {
  const normalized = normalizePanelSize(size) ?? { ...PANEL_DEFAULT_SIZE };
  let width = normalized.width;
  let height = normalized.height;
  if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const available = Math.max(0, Math.floor(viewportWidth - PANEL_VIEWPORT_MARGIN * 2));
    width = Math.min(width, available);
  }
  if (typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0) {
    const available = Math.max(0, Math.floor(viewportHeight - PANEL_VIEWPORT_MARGIN * 2));
    height = Math.min(height, available);
  }
  return { width: Math.max(0, width), height: Math.max(0, height) };
}

/**
 * 拖拽缩放时的范围收敛。
 *
 * 传入固定边对应的可用空间上限（已扣除安全边距），确保缩放不把浮窗推出视口；
 * 当视口可用空间小于最小尺寸时，视口上限优先。
 */
export function clampResizedPanelSize(
  next: { width: number; height: number },
  maxWidth: number,
  maxHeight: number,
): PanelSize {
  const widthCeiling = Math.max(0, Math.min(PANEL_MAX_WIDTH, maxWidth));
  const heightCeiling = Math.max(0, maxHeight);
  const widthFloor = Math.min(PANEL_MIN_WIDTH, widthCeiling);
  const heightFloor = Math.min(PANEL_MIN_HEIGHT, heightCeiling);
  const rawWidth = Number.isFinite(next.width) ? next.width : widthFloor;
  const rawHeight = Number.isFinite(next.height) ? next.height : heightFloor;
  return {
    width: clamp(Math.round(rawWidth), widthFloor, widthCeiling),
    height: clamp(Math.round(rawHeight), heightFloor, heightCeiling),
  };
}

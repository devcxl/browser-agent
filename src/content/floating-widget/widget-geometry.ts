/** 按钮尺寸（px），与 drag.ts 中 clampTop 的 buttonSize 保持一致 */
export const BUTTON_SIZE = 60;
/** 悬浮球停靠视口边缘的统一安全边距（px） */
export const WIDGET_VIEWPORT_MARGIN = 12;
/** 长按判定阈值（ms） */
export const LONG_PRESS_DURATION = 500;
/** 眼睛追踪：归一化变化低于该值视为抖动，跳过重建帧（约 0.5% 满程） */
export const GAZE_EPSILON = 0.01;
/** 头像眼睛颜色（暖白），不随主色变化 */
export const EYE_COLOR = '#fff7ed';

/** 默认吸附侧 */
export const DEFAULT_SIDE: 'left' | 'right' = 'right';
/** 默认距顶部距离（px） */
export const DEFAULT_TOP = 200;
/**
 * 侧边停靠时的自然转头朝向（弧度）：面向屏幕内侧。
 *
 * 几何与美术基准分析：
 * GrokBot 默认 idle 状态首个表情（expression 0）在未偏转时的自然双眼中心约在 x = 161.2，
 * 相对面部中心 FACE_CENTER (114.27) 自带约 +46.9 坐标单位（约 +0.475 rad）的向右偏转。
 * 为使双眼在两侧停靠时均朝向屏幕内侧、且在视口边缘全幅追踪时双眼完整保留、不触碰圆形边框裁剪：
 * - 面向直视中轴对应的校准偏转角约为 -0.475 rad；
 * - 叠加内向倾斜振幅 ±0.175 rad 后：
 *   - 左侧停靠（向右/内侧看）：-0.475 + 0.175 = -0.30 rad（双眼中心偏右约 +18.3 单位，不产生边缘裁切）
 *   - 右侧停靠（向左/内侧看）：-0.475 - 0.175 = -0.65 rad（双眼中心偏左约 -17.0 单位，清晰面向内侧屏幕）
 */
export const RESTING_TURN_BASE = -0.475;
export const RESTING_TURN_DELTA = 0.175;

export function resolveRestingTurn(side: 'left' | 'right'): number {
  return side === 'left' ? RESTING_TURN_BASE + RESTING_TURN_DELTA : RESTING_TURN_BASE - RESTING_TURN_DELTA;
}

/** 按钮定位接口 */
export interface ButtonPosition {
  side: 'left' | 'right';
  top: number;
}

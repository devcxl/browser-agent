/**
 * 悬浮球 iframe 与外层之间的消息协议常量与类型。
 *
 * 收发两侧（sidepanel / content script）共用同一份定义，避免协议标识与
 * 消息形状在多个文件里各写一遍、改动时漏改。
 */

import type { WidgetStatusReason } from '@/shared/types';

/** 消息来源标识：接收端据此过滤非本扩展的消息 */
export const WIDGET_MESSAGE_SOURCE = 'ba-floating-widget';

/** iframe → 外层：请求关闭面板 */
export interface CloseRequestMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'close-request';
}

/** iframe → 外层：同步 agent 状态，驱动悬浮球表情 */
export interface StatusMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'status';
  state: string;
  /** 仅 idle 转换携带；缺省时接收端按正常完成处理（向后兼容旧发送端） */
  reason?: WidgetStatusReason;
}

/** 标题栏拖拽阶段 */
export const PANEL_DRAG_PHASES = ['start', 'move', 'end'] as const;
export type PanelDragPhase = (typeof PANEL_DRAG_PHASES)[number];

/**
 * iframe → 外层：拖动标题栏。
 *
 * 使用 screenX/screenY 而不是 iframe 内的 client 坐标：拖动时外层会移动
 * iframe，元素自身坐标系随之变化，而屏幕坐标在拖动过程中保持稳定。
 */
export interface PanelDragMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'panel-drag';
  phase: PanelDragPhase;
  screenX: number;
  screenY: number;
}

/**
 * 外层 → iframe：宿主页面信息与主界面展开能力。
 *
 * 只包含宿主站点主机名与能力布尔值，不携带页面正文、会话内容或凭据。
 */
export interface HostInfoMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'host-info';
  hostname: string;
  /** 主界面展开能力是否可用；当前版本固定 false */
  canExpand: boolean;
}

/** iframe → 外层：请求宿主信息（iframe 挂载完成时发送，避免错过 load 时的首条消息） */
export interface HostInfoRequestMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'host-info-request';
}

/** iframe → 外层消息 */
export type WidgetMessage =
  CloseRequestMessage | StatusMessage | PanelDragMessage | HostInfoRequestMessage;

/** 外层 → iframe 消息 */
export type WidgetHostMessage = HostInfoMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 校验标题栏拖拽消息；未知阶段或非有限坐标一律拒绝 */
export function isPanelDragMessage(data: unknown): data is PanelDragMessage {
  if (!isRecord(data)) return false;
  if (data.source !== WIDGET_MESSAGE_SOURCE || data.type !== 'panel-drag') return false;
  if (!PANEL_DRAG_PHASES.includes(data.phase as PanelDragPhase)) return false;
  return Number.isFinite(data.screenX) && Number.isFinite(data.screenY);
}

/** 校验宿主信息消息；主机名必须是字符串，能力位只接受布尔 */
export function isHostInfoMessage(data: unknown): data is HostInfoMessage {
  if (!isRecord(data)) return false;
  return (
    data.source === WIDGET_MESSAGE_SOURCE &&
    data.type === 'host-info' &&
    typeof data.hostname === 'string' &&
    typeof data.canExpand === 'boolean'
  );
}

/** 校验宿主信息请求消息 */
export function isHostInfoRequestMessage(data: unknown): data is HostInfoRequestMessage {
  if (!isRecord(data)) return false;
  return data.source === WIDGET_MESSAGE_SOURCE && data.type === 'host-info-request';
}

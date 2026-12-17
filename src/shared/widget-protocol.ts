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

/**
 * 外层 → iframe：宿主页面信息。
 *
 * `hostname` 来自宿主页面，是不可信的展示数据：禁止用于权限、站点策略、
 * 数据外发或展开能力判断。iframe 侧会与 `event.origin` 解析出的主机名比对，
 * 只允许显示消息来源页面自己的主机名。
 */
export interface HostInfoMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'host-info';
  hostname: string;
}

/** iframe → 外层：请求宿主信息（iframe 挂载完成时发送，避免错过 load 时的首条消息） */
export interface HostInfoRequestMessage {
  source: typeof WIDGET_MESSAGE_SOURCE;
  type: 'host-info-request';
}

/** 外层 → iframe 消息 */
export type WidgetHostMessage = HostInfoMessage;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 校验宿主信息消息；主机名必须是字符串 */
export function isHostInfoMessage(data: unknown): data is HostInfoMessage {
  if (!isRecord(data)) return false;
  return (
    data.source === WIDGET_MESSAGE_SOURCE &&
    data.type === 'host-info' &&
    typeof data.hostname === 'string'
  );
}

/** 校验宿主信息请求消息 */
export function isHostInfoRequestMessage(data: unknown): data is HostInfoRequestMessage {
  if (!isRecord(data)) return false;
  return data.source === WIDGET_MESSAGE_SOURCE && data.type === 'host-info-request';
}

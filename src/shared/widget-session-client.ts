/**
 * 浮窗标签会话的客户端：content script 与内嵌 iframe 共用。
 *
 * - 读取失败、后台未就绪或响应异常都返回 null，界面按“无恢复状态”降级，
 *   不阻断浮窗本身；
 * - 只发送会话 ID 与开合状态，不传消息、草稿或页面内容。
 */

import {
  WIDGET_TAB_SESSION_GET,
  WIDGET_TAB_SESSION_OPEN_INTENT,
  WIDGET_TAB_SESSION_PATCH,
  normalizeWidgetOpenIntentResponse,
  normalizeWidgetTabSessionResponse,
  type WidgetOpenIntentRequest,
  type WidgetOpenIntentResponse,
  type WidgetTabSessionGetRequest,
  type WidgetTabSessionPatchRequest,
  type WidgetTabSessionSnapshot,
} from './widget-session';

function runtimeAvailable(): boolean {
  return (
    typeof browser !== 'undefined' &&
    typeof (browser as { runtime?: { sendMessage?: unknown } }).runtime?.sendMessage === 'function'
  );
}

/** 读取本标签的浮窗会话；失败返回 null（不创建也不猜测记录） */
export async function loadWidgetTabSession(
  token?: string,
): Promise<WidgetTabSessionSnapshot | null> {
  if (!runtimeAvailable()) return null;
  try {
    const request: WidgetTabSessionGetRequest = token
      ? { type: WIDGET_TAB_SESSION_GET, token }
      : { type: WIDGET_TAB_SESSION_GET };
    const response = await browser.runtime.sendMessage(request);
    return normalizeWidgetTabSessionResponse(response);
  } catch {
    return null;
  }
}

/** 上报开合或会话变化；返回后台确认后的最新快照（失败返回 null） */
export async function updateWidgetTabSession(patch: {
  token?: string;
  open?: boolean;
  conversationId?: string | null;
}): Promise<WidgetTabSessionSnapshot | null> {
  if (!runtimeAvailable()) return null;
  try {
    const request: WidgetTabSessionPatchRequest = {
      type: WIDGET_TAB_SESSION_PATCH,
      ...patch,
    };
    const response = await browser.runtime.sendMessage(request);
    return normalizeWidgetTabSessionResponse(response);
  } catch {
    return null;
  }
}

/**
 * 点球打开浮窗前询问后台：主界面已存在时只定位聊天标签，否则打开浮窗。
 * 失败返回 null，由调用方保持本地浮窗可用，不阻断聊天。
 */
export async function requestWidgetOpenIntent(
  token?: string,
): Promise<WidgetOpenIntentResponse | null> {
  if (!runtimeAvailable()) return null;
  try {
    const request: WidgetOpenIntentRequest = {
      type: WIDGET_TAB_SESSION_OPEN_INTENT,
      ...(token ? { token } : {}),
    };
    const response = await browser.runtime.sendMessage(request);
    return normalizeWidgetOpenIntentResponse(response);
  } catch {
    return null;
  }
}

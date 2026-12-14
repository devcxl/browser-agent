/**
 * 标签页级浮窗会话协议（content script / 内嵌 iframe ↔ 后台）。
 *
 * 归属只看顶层标签页：同一标签的跨站跳转、刷新、前进后退共享同一条记录，
 * 另开标签（即使同站）不继承。记录只含会话 ID、开合状态与一个仅供本扩展
 * 页面使用的随机令牌，不含消息、草稿、页面正文或凭据；恢复只重建展示，
 * 不触发运行，也不把草稿或历史交给宿主网页。
 */

/** content script / 内嵌 iframe → 后台：读取本标签的浮窗会话记录 */
export const WIDGET_TAB_SESSION_GET = 'widget-tab-session:get';

/** content script / 内嵌 iframe → 后台：更新开合或会话 ID */
export const WIDGET_TAB_SESSION_PATCH = 'widget-tab-session:patch';

/** 后台 → content script：同步本标签最新的浮窗会话/开合状态（仅展示） */
export const WIDGET_TAB_SESSION_SYNC = 'widget-tab-session:sync';

/** 后台 → content script：迁移/反向收起前探测目标页是否可接收/挂载浮窗 */
export const WIDGET_TAB_SESSION_PING = 'widget-tab-session:ping';

/** content script → 后台：点球打开浮窗前确认主界面是否已存在（存在则只定位） */
export const WIDGET_TAB_SESSION_OPEN_INTENT = 'widget-tab-session:open-intent';

/** 标签会话记录允许的最大令牌/会话 ID 长度（防止异常输入撑大存储） */
const MAX_ID_LENGTH = 128;

export interface WidgetTabSessionSnapshot {
  /** 本标签最近操作的会话；null 表示尚未选择（不按域名或全局最近会话猜测） */
  conversationId: string | null;
  /** 浮窗开合状态；主动收起后导航不自动弹出 */
  open: boolean;
  /**
   * 后台签发的标签令牌。
   *
   * content script 可凭 `sender.tab` 识别标签，内嵌 iframe 在部分浏览器里
   * 拿不到可用的 `sender.tab`，因此把令牌放在 iframe 地址上（`ws` 参数）随页面
   * 生命周期传递。令牌不含会话正文，只能读写本标签的开合与会话 ID。
   */
  token: string;
}

export interface WidgetTabSessionGetRequest {
  type: typeof WIDGET_TAB_SESSION_GET;
  token?: string;
}

export interface WidgetTabSessionPatchRequest {
  type: typeof WIDGET_TAB_SESSION_PATCH;
  token?: string;
  open?: boolean;
  conversationId?: string | null;
}

export interface WidgetTabSessionResponse {
  /** 不存在时返回 null（不猜测替代会话）；调用方按“无可恢复状态”处理 */
  session: WidgetTabSessionSnapshot | null;
}

export interface WidgetTabSessionSyncMessage {
  type: typeof WIDGET_TAB_SESSION_SYNC;
  session: WidgetTabSessionSnapshot;
  /** 展示被迁移/互斥收起：原页下次打开面板时必须重建 iframe 从存储重载，避免旧草稿覆盖 */
  reload?: boolean;
}

export interface WidgetTabSessionPingMessage {
  type: typeof WIDGET_TAB_SESSION_PING;
}

export interface WidgetOpenIntentRequest {
  type: typeof WIDGET_TAB_SESSION_OPEN_INTENT;
  token?: string;
}

export type WidgetOpenIntentResponse =
  | { action: 'open'; session?: WidgetTabSessionSnapshot | null }
  | { action: 'focus-main' }
  | { error: string };

export interface WidgetTabSessionPingResponse {
  ok: true;
}

export interface WidgetTabSessionSyncAck {
  ok: true;
}

export interface WidgetTabSessionErrorResponse {
  error: string;
}

export type WidgetTabSessionResult = WidgetTabSessionResponse | WidgetTabSessionErrorResponse;

/** 会话 ID / 令牌：非空且长度受限的字符串 */
export function isWidgetSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 是否为浮窗会话协议消息（后台据此决定保持消息通道） */
export function isWidgetTabSessionMessage(
  data: unknown,
): data is WidgetTabSessionGetRequest | WidgetTabSessionPatchRequest {
  if (!isRecord(data)) return false;
  return data.type === WIDGET_TAB_SESSION_GET || data.type === WIDGET_TAB_SESSION_PATCH;
}

export function isWidgetTabSessionGetRequest(data: unknown): data is WidgetTabSessionGetRequest {
  if (!isRecord(data) || data.type !== WIDGET_TAB_SESSION_GET) return false;
  return data.token === undefined || isWidgetSessionId(data.token);
}

export function isWidgetTabSessionPatchRequest(
  data: unknown,
): data is WidgetTabSessionPatchRequest {
  if (!isRecord(data) || data.type !== WIDGET_TAB_SESSION_PATCH) return false;
  if (data.token !== undefined && !isWidgetSessionId(data.token)) return false;
  if (data.open !== undefined && typeof data.open !== 'boolean') return false;
  if (
    data.conversationId !== undefined &&
    data.conversationId !== null &&
    !isWidgetSessionId(data.conversationId)
  ) {
    return false;
  }
  // 空 patch 没有意义，也不应凭空创建记录
  return data.open !== undefined || data.conversationId !== undefined;
}

/** 校验后台推送的浮窗会话同步消息 */
export function isWidgetTabSessionSyncMessage(data: unknown): data is WidgetTabSessionSyncMessage {
  if (!isRecord(data) || data.type !== WIDGET_TAB_SESSION_SYNC) return false;
  if (data.reload !== undefined && typeof data.reload !== 'boolean') return false;
  return normalizeWidgetTabSessionResponse({ session: data.session }) !== null;
}

export function isWidgetTabSessionPingMessage(data: unknown): data is WidgetTabSessionPingMessage {
  return isRecord(data) && data.type === WIDGET_TAB_SESSION_PING;
}

export function isWidgetOpenIntentRequest(data: unknown): data is WidgetOpenIntentRequest {
  if (!isRecord(data) || data.type !== WIDGET_TAB_SESSION_OPEN_INTENT) return false;
  return data.token === undefined || isWidgetSessionId(data.token);
}

/** 校验后台返回的打开意图响应；损坏值返回 null，由界面按本地降级打开 */
export function normalizeWidgetOpenIntentResponse(
  value: unknown,
): WidgetOpenIntentResponse | null {
  if (!isRecord(value)) return null;
  if (value.action === 'focus-main') return { action: 'focus-main' };
  if (value.action === 'open') {
    const session = 'session' in value ? normalizeWidgetTabSessionResponse({ session: value.session }) : null;
    return { action: 'open', ...(session ? { session } : {}) };
  }
  if (typeof value.error === 'string') return { error: value.error };
  return null;
}

export function isWidgetTabSessionPingResponse(data: unknown): data is WidgetTabSessionPingResponse {
  return isRecord(data) && data.ok === true;
}

export function isWidgetTabSessionSyncAck(data: unknown): data is WidgetTabSessionSyncAck {
  return isRecord(data) && data.ok === true;
}

/**
 * 校验后台返回的快照。
 *
 * 响应损坏或旧格式一律返回 null：宁可不恢复，也不把错误会话或开合状态
 * 带到界面上。`session: null` 表示本标签没有记录。
 */
export function normalizeWidgetTabSessionResponse(value: unknown): WidgetTabSessionSnapshot | null {
  if (!isRecord(value)) return null;
  const session = value.session;
  if (session === null) return null;
  if (!isRecord(session)) return null;
  if (!isWidgetSessionId(session.token)) return null;
  if (typeof session.open !== 'boolean') return null;
  if (session.conversationId !== null && !isWidgetSessionId(session.conversationId)) return null;
  return {
    token: session.token,
    open: session.open,
    conversationId: session.conversationId,
  };
}

/** 从 iframe 地址读取后台签发的标签令牌；缺失或非法时返回 undefined */
export function readWidgetSessionToken(search: string): string | undefined {
  try {
    const token = new URLSearchParams(search).get('ws');
    return isWidgetSessionId(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

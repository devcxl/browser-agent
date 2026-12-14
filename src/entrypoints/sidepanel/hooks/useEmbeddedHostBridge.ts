import { useEffect } from 'react';
import {
  WIDGET_MESSAGE_SOURCE,
  isHostInfoMessage,
  type HostInfoRequestMessage,
} from '@/shared/widget-protocol';

/**
 * 外层同步给 iframe 的宿主信息。
 *
 * 仅用于标题栏展示，属于不可信数据：宿主页脚本本身也能向 iframe 发送
 * `host-info`（`event.source === window.parent` 并不能证明发送者身份）。
 * 因此只接受与 `event.origin` 主机名一致的值，且禁止用于权限、站点策略、
 * 数据外发或展开能力判断。主界面展开能力后续通过可信扩展通信下发。
 */
export interface EmbeddedHostInfo {
  hostname: string;
}

/** 从消息来源 origin 解析主机名；`null` / 非法 origin 返回 null */
function hostnameFromOrigin(origin: string): string | null {
  if (!origin || origin === 'null') return null;
  try {
    return new URL(origin).hostname || null;
  } catch {
    return null;
  }
}

/**
 * 解析 host-info 消息。
 *
 * 除协议标识与字段类型外，还要求 `data.hostname` 与 `event.origin` 的
 * 主机名完全一致，避免宿主页脚本把当前站点伪造成其他站点。
 */
export function parseHostInfoMessage(data: unknown, origin: string): EmbeddedHostInfo | null {
  if (!isHostInfoMessage(data)) return null;

  const originHostname = hostnameFromOrigin(origin);
  if (!originHostname) return null;

  const hostname = data.hostname.trim().toLowerCase();
  if (!hostname || hostname !== originHostname.toLowerCase()) return null;

  return { hostname: originHostname };
}

/**
 * 嵌入模式下接收外层同步的宿主页面信息。
 *
 * 只接受来自父窗口的消息（event.source === window.parent），并校验协议标识
 * 与 event.origin 主机名；消息仅用于标题栏展示，不携带会话正文或凭据，
 * 也不决定主界面展开能力。
 */
export function useEmbeddedHostBridge(
  isEmbedded: boolean,
  onHostInfo: (info: EmbeddedHostInfo) => void,
): void {
  useEffect(() => {
    if (!isEmbedded) return;

    const handler = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const info = parseHostInfoMessage(event.data, event.origin);
      if (info) onHostInfo(info);
    };

    window.addEventListener('message', handler);

    // 挂载时主动请求一次：外层可能在 iframe load 时已发过 host-info，
    // 而 React effect 尚未注册监听，首条消息会丢失。请求不含任何敏感数据。
    const request: HostInfoRequestMessage = {
      source: WIDGET_MESSAGE_SOURCE,
      type: 'host-info-request',
    };
    window.parent.postMessage(request, '*');

    return () => window.removeEventListener('message', handler);
  }, [isEmbedded, onHostInfo]);
}

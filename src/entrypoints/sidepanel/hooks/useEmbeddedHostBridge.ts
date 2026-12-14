import { useEffect } from 'react';
import {
  WIDGET_MESSAGE_SOURCE,
  isHostInfoMessage,
  type HostInfoRequestMessage,
} from '@/shared/widget-protocol';

/** 外层通过 host-info 同步给 iframe 的宿主信息 */
export interface EmbeddedHostInfo {
  hostname: string;
  canExpand: boolean;
}

/** 解析 host-info 消息；严格校验来源标识、类型与字段 */
export function parseHostInfoMessage(data: unknown): EmbeddedHostInfo | null {
  if (!isHostInfoMessage(data)) return null;
  const hostname = data.hostname.trim().slice(0, 255);
  if (!hostname) return null;
  return { hostname, canExpand: data.canExpand };
}

/**
 * 嵌入模式下接收外层同步的宿主页面信息与展开能力。
 *
 * 只接受来自父窗口的消息（event.source === window.parent），并校验协议标识。
 * 消息仅含主机名与能力位，不携带会话正文或凭据。
 */
export function useEmbeddedHostBridge(
  isEmbedded: boolean,
  onHostInfo: (info: EmbeddedHostInfo) => void,
): void {
  useEffect(() => {
    if (!isEmbedded) return;

    const handler = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const info = parseHostInfoMessage(event.data);
      if (info) onHostInfo(info);
    };

    window.addEventListener('message', handler);

    // 挂载时主动请求一次：外层可能在 iframe load 时已发过 host-info，
    // 而 React effect 尚未注册监听，首条消息会丢失。
    const request: HostInfoRequestMessage = {
      source: WIDGET_MESSAGE_SOURCE,
      type: 'host-info-request',
    };
    window.parent.postMessage(request, '*');

    return () => window.removeEventListener('message', handler);
  }, [isEmbedded, onHostInfo]);
}

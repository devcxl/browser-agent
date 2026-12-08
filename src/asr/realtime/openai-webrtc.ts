import { OPENAI_DEFAULT_ENDPOINT, OpenAiRealtimeError } from './openai-client-secret';

export interface RealtimeConnection {
  send(event: Record<string, unknown>): void;
  close(): void;
}

export interface RealtimeConnectOptions {
  ephemeralKey: string;
  endpoint?: string;
  /** 麦克风音轨；由 WebRTC 直接发送给 Realtime transcription 会话 */
  audio?: MediaStream;
  onEvent: (event: Record<string, unknown>) => void;
  onClose: () => void;
  signal?: AbortSignal;
  /** 测试注入；缺省使用全局 RTCPeerConnection */
  createPeerConnection?: () => RTCPeerConnection;
  fetch?: typeof fetch;
  openTimeoutMs?: number;
}

export type RealtimeConnector = (options: RealtimeConnectOptions) => Promise<RealtimeConnection>;

function resolveCallsUrl(endpoint?: string): string {
  const base = (endpoint ?? OPENAI_DEFAULT_ENDPOINT).trim().replace(/\/+$/, '');
  return `${base}/realtime/calls`;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error ?? 'unknown');
}

/**
 * 建立 OpenAI Realtime transcription 的 WebRTC 连接。
 *
 * - 浏览器生成 SDP offer，用短期 `ek_…` 调 `/v1/realtime/calls` 换 answer；
 * - 事件走 `oai-events` DataChannel；
 * - 长期 API Key 不经过这里。
 */
export const connectOpenAiRealtime: RealtimeConnector = async ({
  ephemeralKey,
  endpoint,
  audio,
  onEvent,
  onClose,
  signal,
  createPeerConnection,
  fetch: fetchImpl = fetch,
  openTimeoutMs = 10_000,
}) => {
  const factory =
    createPeerConnection ??
    (typeof RTCPeerConnection !== 'undefined' ? () => new RTCPeerConnection() : undefined);
  if (!factory) {
    throw new OpenAiRealtimeError(
      'webrtc-unsupported',
      '当前环境不支持 WebRTC，无法建立 Realtime 转写',
    );
  }
  if (signal?.aborted) {
    throw new OpenAiRealtimeError('canceled', 'Realtime 连接已取消');
  }

  const peer = factory();
  let closed = false;
  let channel: RTCDataChannel | null = null;
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let rejectOpenedRef: ((error: Error) => void) | null = null;

  const close = () => {
    if (closed) return;
    closed = true;
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    try {
      channel?.close();
    } catch {
      // 已关闭时忽略
    }
    try {
      peer.close();
    } catch {
      // 已关闭时忽略
    }
  };

  const handleClose = () => {
    if (!closed && rejectOpenedRef) {
      (rejectOpenedRef as (error: Error) => void)(
        new OpenAiRealtimeError('connection-failed', 'Realtime 连接已关闭'),
      );
    }
    close();
    onClose();
  };

  const cleanupAbort = () => signal?.removeEventListener('abort', abort);
  const abort = () => {
    close();
  };
  signal?.addEventListener('abort', abort, { once: true });

  try {
    if (audio) {
      for (const track of audio.getTracks()) {
        peer.addTrack(track, audio);
      }
    }

    const dataChannel = peer.createDataChannel('oai-events');
    channel = dataChannel;
    dataChannel.onmessage = (event) => {
      if (closed) return;
      try {
        const payload = JSON.parse(String(event.data)) as unknown;
        if (payload && typeof payload === 'object') {
          onEvent(payload as Record<string, unknown>);
        }
      } catch {
        // 非 JSON 事件忽略，避免单个坏消息中断会话
      }
    };
    dataChannel.onclose = () => {
      if (!closed) handleClose();
    };

    peer.onconnectionstatechange = () => {
      const state = peer.connectionState;
      if (state === 'failed' || state === 'disconnected' || state === 'closed') {
        if (!closed) handleClose();
      }
    };

    const opened = new Promise<void>((resolve, reject) => {
      rejectOpenedRef = reject;
      openTimer = setTimeout(() => {
        openTimer = null;
        reject(new OpenAiRealtimeError('connection-failed', 'Realtime DataChannel 连接超时'));
      }, openTimeoutMs);
      dataChannel.onopen = () => {
        if (openTimer) {
          clearTimeout(openTimer);
          openTimer = null;
        }
        resolve();
      };
      peer.onconnectionstatechange = () => {
        const state = peer.connectionState;
        if (state === 'failed' || state === 'closed') {
          if (openTimer) {
            clearTimeout(openTimer);
            openTimer = null;
          }
          reject(new OpenAiRealtimeError('connection-failed', `Realtime 连接失败 (${state})`));
        } else if (state === 'disconnected' && !closed) {
          handleClose();
        }
      };
    });
    // fetch 失败时 opened 可能永远不会被 await，提前挂处理器避免未处理拒绝
    void opened.catch(() => {});

    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);

    const response = await fetchImpl(resolveCallsUrl(endpoint), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ephemeralKey}`,
        'Content-Type': 'application/sdp',
      },
      body: offer.sdp,
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new OpenAiRealtimeError(
        'connection-failed',
        `Realtime SDP 交换失败 (HTTP ${response.status})`,
        response.status,
      );
    }
    const answerSdp = await response.text();
    if (!answerSdp.trim()) {
      throw new OpenAiRealtimeError('connection-failed', 'Realtime SDP answer 为空');
    }
    await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    await opened;

    return {
      send: (event) => {
        if (closed || dataChannel.readyState !== 'open') {
          throw new OpenAiRealtimeError('connection-failed', 'Realtime 连接未就绪');
        }
        dataChannel.send(JSON.stringify(event));
      },
      close: () => {
        cleanupAbort();
        close();
      },
    };
  } catch (error) {
    cleanupAbort();
    close();
    throw error instanceof OpenAiRealtimeError
      ? error
      : new OpenAiRealtimeError('connection-failed', errorMessage(error));
  }
};

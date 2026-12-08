import type { AsrProviderConfig } from '@/shared/types/asr';
import type {
  AsrAdapter,
  AsrStreamingHandlers,
  AsrStreamingSession,
} from '../types';

export type BridgeProtocol = 'doubao' | 'qwen';

export type BridgeAsrErrorCode =
  | 'missing-bridge'
  | 'invalid-bridge'
  | 'connection-failed'
  | 'server'
  | 'canceled';

export class BridgeAsrError extends Error {
  constructor(
    readonly code: BridgeAsrErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeAsrError';
  }
}

export interface BridgeAdapterDeps {
  createWebSocket?: (url: string) => WebSocket;
  openTimeoutMs?: number;
}

interface BridgeEvent {
  type?: unknown;
  partial_transcript?: unknown;
  transcript?: unknown;
  text?: unknown;
  error?: { message?: unknown };
  [key: string]: unknown;
}

const DEFAULT_MODEL: Record<BridgeProtocol, string> = {
  doubao: 'seed-asr-realtime-2.0',
  qwen: 'qwen3-asr-flash-realtime',
};

function protocolOf(provider: AsrProviderConfig): BridgeProtocol {
  return provider.type === 'qwen-realtime' ? 'qwen' : 'doubao';
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function textOf(event: BridgeEvent, protocol: BridgeProtocol): string {
  if (protocol === 'doubao' && typeof event.partial_transcript === 'string') {
    return event.partial_transcript;
  }
  if (typeof event.transcript === 'string') return event.transcript;
  if (typeof event.text === 'string') return event.text;
  if (typeof event.partial_transcript === 'string') return event.partial_transcript;
  return '';
}

/**
 * 豆包 / Qwen 实时 ASR 的自托管桥接适配器。
 *
 * 浏览器 WebSocket 无法设置鉴权头，扩展只连接用户配置的 bridgeUrl；
 * 桥接负责注入官方端点所需的 header，并转发厂商事件协议。
 */
export class BridgeStreamingAdapter implements AsrAdapter {
  readonly providerId: string;
  readonly kind = 'streaming';
  readonly capabilities = { interimResults: true, streaming: true };
  private readonly protocol: BridgeProtocol;
  private readonly model: string;
  private readonly createWebSocket: (url: string) => WebSocket;
  private readonly openTimeoutMs: number;

  constructor(
    private readonly provider: AsrProviderConfig,
    deps: BridgeAdapterDeps = {},
  ) {
    this.providerId = provider.id;
    this.protocol = protocolOf(provider);
    this.model = provider.model ?? DEFAULT_MODEL[this.protocol];
    this.createWebSocket =
      deps.createWebSocket ??
      ((url) => {
        const Ctor = (globalThis as unknown as { WebSocket?: typeof WebSocket }).WebSocket;
        if (!Ctor) {
          throw new BridgeAsrError('connection-failed', '当前环境不支持 WebSocket');
        }
        return new Ctor(url);
      });
    this.openTimeoutMs = deps.openTimeoutMs ?? 10_000;
  }

  private sessionConfig(): Record<string, unknown> {
    const language = this.provider.language;
    if (this.protocol === 'doubao') {
      return {
        type: 'session.create',
        session: {
          model: this.model,
          ...(language ? { language } : {}),
          audio: {
            format: { type: 'pcm', rate: 16_000 },
            turn_detection: { type: 'server_vad', silence_duration_ms: 800 },
          },
        },
      };
    }
    return {
      type: 'session.update',
      session: {
        model: this.model,
        ...(language ? { language } : {}),
        input_audio_format: 'pcm',
        sample_rate: 16_000,
        turn_detection: { type: 'server_vad', silence_duration_ms: 800 },
      },
    };
  }

  async startStreaming(handlers: AsrStreamingHandlers): Promise<AsrStreamingSession> {
    const rawUrl = this.provider.bridgeUrl;
    if (!rawUrl) {
      throw new BridgeAsrError(
        'missing-bridge',
        '该 Provider 需要自托管 WebSocket 桥接，请先配置桥接地址',
      );
    }
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new BridgeAsrError('invalid-bridge', '桥接地址不是合法的 WebSocket URL');
    }
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
      throw new BridgeAsrError('invalid-bridge', '桥接地址必须是 ws:// 或 wss://');
    }

    let socket: WebSocket;
    try {
      socket = this.createWebSocket(url.toString());
    } catch (error) {
      throw error instanceof BridgeAsrError
        ? error
        : new BridgeAsrError('connection-failed', String(error));
    }

    let canceled = false;
    let ended = false;
    let finalText = '';

    const finish = () => {
      if (ended) return;
      ended = true;
      handlers.onEnd?.();
    };

    const send = (event: Record<string, unknown>) => {
      if (canceled || socket.readyState !== 1) return;
      socket.send(JSON.stringify(event));
    };

    const closeSocket = () => {
      try {
        socket.close();
      } catch {
        // 已关闭时忽略
      }
    };

    const handleEvent = (event: BridgeEvent) => {
      if (canceled) return;
      switch (event.type) {
        case 'conversation.item.input_audio_transcription.partial':
        case 'conversation.item.input_audio_transcription.text': {
          const text = textOf(event, this.protocol);
          if (text) {
            handlers.onInterim?.(`${finalText}${text}`);
          }
          break;
        }
        case 'conversation.item.input_audio_transcription.completed': {
          const transcript = textOf(event, this.protocol);
          finalText += transcript;
          handlers.onFinal?.(transcript);
          break;
        }
        case 'session.closed':
        case 'session.finished':
          closeSocket();
          finish();
          break;
        case 'error': {
          const message =
            typeof event.error?.message === 'string'
              ? event.error.message
              : '实时 ASR 返回错误';
          handlers.onError?.(new BridgeAsrError('server', message));
          break;
        }
        default:
          break;
      }
    };

    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new BridgeAsrError('connection-failed', '桥接 WebSocket 连接超时'));
      }, this.openTimeoutMs);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new BridgeAsrError('connection-failed', '无法连接 ASR 桥接'));
      };
    });

    socket.onmessage = (event) => {
      if (canceled) return;
      try {
        const payload = JSON.parse(String(event.data)) as unknown;
        if (payload && typeof payload === 'object') {
          handleEvent(payload as BridgeEvent);
        }
      } catch {
        // 非 JSON 消息忽略
      }
    };
    socket.onclose = () => {
      if (!canceled) finish();
    };

    try {
      await opened;
    } catch (error) {
      closeSocket();
      throw error;
    }

    send(this.sessionConfig());

    return {
      sendAudio: (audio) => {
        const bytes = audio instanceof Uint8Array ? audio : new Uint8Array(audio);
        send({ type: 'input_audio_buffer.append', audio: encodeBase64(bytes) });
      },
      commit: () => {
        if (this.protocol === 'qwen') send({ type: 'input_audio_buffer.commit' });
      },
      finish: () => {
        send({
          type: this.protocol === 'doubao' ? 'session.close' : 'session.finish',
        });
      },
      cancel: () => {
        if (canceled) return;
        canceled = true;
        closeSocket();
        finish();
      },
    };
  }
}

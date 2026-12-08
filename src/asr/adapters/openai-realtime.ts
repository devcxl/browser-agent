import type { AsrProviderConfig } from '@/shared/types/asr';
import type {
  AsrAdapter,
  AsrStreamingHandlers,
  AsrStreamingSession,
} from '../types';
import {
  OPENAI_DEFAULT_TRANSCRIPTION_MODEL,
  OpenAiRealtimeError,
} from '../realtime/openai-client-secret';
import type { RealtimeConnector } from '../realtime/openai-webrtc';

export interface OpenAiEphemeralKey {
  value: string;
  expiresAt?: number;
}

export interface OpenAiRealtimeAdapterDeps {
  /** 由后台 RPC 用长期 key 换取；适配器不接触长期 key。 */
  getEphemeralKey: () => Promise<OpenAiEphemeralKey>;
  connect?: RealtimeConnector;
  /** 麦克风音轨；WebRTC 会直接发送。 */
  getAudioStream?: () => MediaStream | undefined;
}

export interface OpenAiRealtimeSessionInput {
  audio?: MediaStream;
  signal?: AbortSignal;
}

interface RealtimeEvent {
  type?: unknown;
  delta?: unknown;
  transcript?: unknown;
  error?: { message?: unknown; code?: unknown };
  [key: string]: unknown;
}

/** OpenAI Realtime transcription 适配器：后台换短期凭证，文档侧 WebRTC + DataChannel。 */
export class OpenAiRealtimeAdapter implements AsrAdapter {
  readonly providerId: string;
  readonly kind = 'streaming';
  readonly capabilities = { interimResults: true, streaming: true };
  private readonly model: string;
  private readonly connect: RealtimeConnector;

  constructor(
    private readonly provider: AsrProviderConfig,
    private readonly deps: OpenAiRealtimeAdapterDeps,
  ) {
    this.providerId = provider.id;
    this.model = provider.model ?? OPENAI_DEFAULT_TRANSCRIPTION_MODEL;
    this.connect = deps.connect ?? ((options) => import('../realtime/openai-webrtc').then(({ connectOpenAiRealtime }) => connectOpenAiRealtime(options)));
  }

  async startStreaming(
    handlers: AsrStreamingHandlers,
    input: OpenAiRealtimeSessionInput = {},
  ): Promise<AsrStreamingSession> {
    const ephemeral = await this.deps.getEphemeralKey();
    if (!ephemeral.value) {
      throw new OpenAiRealtimeError('invalid-response', 'Realtime 短期凭证为空');
    }

    let canceled = false;
    let ended = false;
    let finalText = '';
    let interimText = '';
    const finish = () => {
      if (ended) return;
      ended = true;
      handlers.onEnd?.();
    };

    const handleEvent = (event: RealtimeEvent) => {
      if (canceled) return;
      switch (event.type) {
        case 'conversation.item.input_audio_transcription.delta': {
          const delta =
            typeof event.delta === 'string'
              ? event.delta
              : typeof event.transcript === 'string'
                ? event.transcript
                : '';
          if (delta) {
            interimText += delta;
            handlers.onInterim?.(`${finalText}${interimText}`);
          }
          break;
        }
        case 'conversation.item.input_audio_transcription.completed': {
          const transcript =
            typeof event.transcript === 'string' ? event.transcript : '';
          finalText += transcript;
          interimText = '';
          handlers.onFinal?.(transcript);
          break;
        }
        case 'error': {
          const message =
            typeof event.error?.message === 'string'
              ? event.error.message
              : 'OpenAI Realtime 返回错误';
          handlers.onError?.(new OpenAiRealtimeError('server', message));
          break;
        }
        default:
          break;
      }
    };

    const audio = input.audio ?? this.deps.getAudioStream?.();
    const connection = await this.connect({
      ephemeralKey: ephemeral.value,
      endpoint: this.provider.endpoint,
      ...(audio ? { audio } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      onEvent: (event) => handleEvent(event as RealtimeEvent),
      onClose: () => {
        if (!canceled) finish();
      },
    });

    const send = (event: Record<string, unknown>) => {
      if (canceled) return;
      try {
        connection.send(event);
      } catch (error) {
        handlers.onError?.(
          error instanceof OpenAiRealtimeError
            ? error
            : new OpenAiRealtimeError('connection-failed', String(error)),
        );
      }
    };

    send({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { model: this.model },
            turn_detection: null,
          },
        },
      },
    });

    return {
      commit: () => send({ type: 'input_audio_buffer.commit' }),
      cancel: () => {
        if (canceled) return;
        canceled = true;
        connection.close();
        finish();
      },
    };
  }
}

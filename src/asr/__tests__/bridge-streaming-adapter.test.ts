import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { BridgeAsrError, BridgeStreamingAdapter } from '../adapters/bridge-streaming';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static autoOpen = true;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
  });

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    if (FakeWebSocket.autoOpen) {
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
  }

  emit(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

function provider(
  type: 'doubao-realtime' | 'qwen-realtime',
  overrides: Partial<AsrProviderConfig> = {},
): AsrProviderConfig {
  return {
    id: type,
    name: type,
    kind: 'streaming',
    type,
    bridgeUrl: 'wss://bridge.test/asr',
    ...overrides,
  };
}

function setup(
  type: 'doubao-realtime' | 'qwen-realtime',
  overrides: Partial<AsrProviderConfig> = {},
) {
  FakeWebSocket.instances = [];
  FakeWebSocket.autoOpen = true;
  const adapter = new BridgeStreamingAdapter(provider(type, overrides), {
    createWebSocket: (url) => new FakeWebSocket(url) as unknown as WebSocket,
    openTimeoutMs: 100,
  });
  return { adapter, socket: () => FakeWebSocket.instances.at(-1)! };
}

describe.each(['doubao-realtime', 'qwen-realtime'] as const)(
  'BridgeStreamingAdapter (%s)',
  (type) => {
    it('连接桥接并发送会话配置', async () => {
      const { adapter, socket } = setup(type);
      await adapter.startStreaming({});
      const ws = socket();

      expect(ws.url).toBe('wss://bridge.test/asr');
      expect(adapter.kind).toBe('streaming');
      expect(adapter.capabilities).toEqual({ interimResults: true, streaming: true });
      const config = JSON.parse(ws.send.mock.calls[0]![0] as string) as {
        type: string;
        session: Record<string, unknown>;
      };
      if (type === 'doubao-realtime') {
        expect(config.type).toBe('session.create');
        expect(config.session).toMatchObject({ model: 'seed-asr-realtime-2.0' });
      } else {
        expect(config.type).toBe('session.update');
        expect(config.session).toMatchObject({
          model: 'qwen3-asr-flash-realtime',
          input_audio_format: 'pcm',
          sample_rate: 16_000,
        });
      }
    });

    it('发送 PCM 音频为 base64，并支持 commit/finish', async () => {
      const { adapter, socket } = setup(type);
      const session = await adapter.startStreaming({});
      const ws = socket();

      session.sendAudio?.(new Uint8Array([1, 2, 3]));
      const append = JSON.parse(ws.send.mock.calls[1]![0] as string) as {
        type: string;
        audio: string;
      };
      expect(append).toEqual({
        type: 'input_audio_buffer.append',
        audio: btoa(String.fromCharCode(1, 2, 3)),
      });

      session.sendAudio?.(new Uint8Array([4]).buffer);
      expect(JSON.parse(ws.send.mock.calls[2]![0] as string).audio).toBe(
        btoa(String.fromCharCode(4)),
      );

      session.commit?.();
      if (type === 'qwen-realtime') {
        expect(JSON.parse(ws.send.mock.calls[3]![0] as string)).toEqual({
          type: 'input_audio_buffer.commit',
        });
      } else {
        expect(ws.send).toHaveBeenCalledTimes(3);
      }

      session.finish?.();
      const finishEvent = JSON.parse(ws.send.mock.calls.at(-1)![0] as string) as { type: string };
      expect(finishEvent.type).toBe(
        type === 'doubao-realtime' ? 'session.close' : 'session.finish',
      );
    });

    it('解析 partial/completed 事件并累计最终文本', async () => {
      const { adapter, socket } = setup(type);
      const onInterim = vi.fn();
      const onFinal = vi.fn();
      await adapter.startStreaming({ onInterim, onFinal });
      const ws = socket();

      ws.emit({
        type:
          type === 'doubao-realtime'
            ? 'conversation.item.input_audio_transcription.partial'
            : 'conversation.item.input_audio_transcription.text',
        ...(type === 'doubao-realtime' ? { partial_transcript: '你' } : { text: '你' }),
      });
      expect(onInterim).toHaveBeenLastCalledWith('你');

      ws.emit({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: '你好。',
      });
      expect(onFinal).toHaveBeenCalledWith('你好。');

      ws.emit({
        type:
          type === 'doubao-realtime'
            ? 'conversation.item.input_audio_transcription.partial'
            : 'conversation.item.input_audio_transcription.text',
        ...(type === 'doubao-realtime' ? { partial_transcript: '再' } : { transcript: '再' }),
      });
      expect(onInterim).toHaveBeenLastCalledWith('你好。再');
    });

    it('session.closed/finished 结束会话并关闭连接', async () => {
      const { adapter, socket } = setup(type);
      const onEnd = vi.fn();
      await adapter.startStreaming({ onEnd });
      const ws = socket();

      ws.emit({ type: type === 'doubao-realtime' ? 'session.closed' : 'session.finished' });
      expect(onEnd).toHaveBeenCalledOnce();
      expect(ws.close).toHaveBeenCalled();

      ws.onclose?.();
      expect(onEnd).toHaveBeenCalledOnce();
    });

    it('socket 关闭与 error 事件可恢复', async () => {
      const { adapter, socket } = setup(type);
      const onError = vi.fn();
      const onEnd = vi.fn();
      await adapter.startStreaming({ onError, onEnd });
      const ws = socket();

      ws.emit({ type: 'error', error: { message: 'bad audio' } });
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'server' }));

      ws.emit({ type: 'error' });
      expect(onError).toHaveBeenLastCalledWith(
        expect.objectContaining({ message: '实时 ASR 返回错误' }),
      );

      ws.onclose?.();
      expect(onEnd).toHaveBeenCalledOnce();
    });

    it('cancel 关闭连接并忽略后续事件', async () => {
      const { adapter, socket } = setup(type);
      const onInterim = vi.fn();
      const onEnd = vi.fn();
      const session = await adapter.startStreaming({ onInterim, onEnd });
      const ws = socket();

      session.cancel();
      expect(ws.close).toHaveBeenCalled();
      expect(onEnd).toHaveBeenCalledOnce();

      ws.emit({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: 'x',
      });
      session.cancel();
      expect(onInterim).not.toHaveBeenCalled();
      expect(onEnd).toHaveBeenCalledOnce();
      expect(ws.close).toHaveBeenCalledOnce();
    });

    it('桥接地址缺失或非法时拒绝', async () => {
      const missing = new BridgeStreamingAdapter(provider(type, { bridgeUrl: undefined }), {
        createWebSocket: vi.fn(),
      });
      await expect(missing.startStreaming({})).rejects.toMatchObject({ code: 'missing-bridge' });

      const invalid = new BridgeStreamingAdapter(provider(type, { bridgeUrl: 'not-a-url' }), {
        createWebSocket: vi.fn(),
      });
      await expect(invalid.startStreaming({})).rejects.toMatchObject({ code: 'invalid-bridge' });

      const http = new BridgeStreamingAdapter(provider(type, { bridgeUrl: 'https://x.test' }), {
        createWebSocket: vi.fn(),
      });
      await expect(http.startStreaming({})).rejects.toMatchObject({ code: 'invalid-bridge' });
    });

    it('连接失败与创建异常被包装', async () => {
      const failed = new BridgeStreamingAdapter(provider(type), {
        createWebSocket: () => {
          throw new Error('blocked');
        },
      });
      await expect(failed.startStreaming({})).rejects.toMatchObject({
        code: 'connection-failed',
      });

      FakeWebSocket.instances = [];
      FakeWebSocket.autoOpen = false;
      const adapter = new BridgeStreamingAdapter(provider(type), {
        createWebSocket: (url) => {
          const ws = new FakeWebSocket(url);
          queueMicrotask(() => ws.onerror?.());
          return ws as unknown as WebSocket;
        },
        openTimeoutMs: 100,
      });
      await expect(adapter.startStreaming({})).rejects.toMatchObject({
        code: 'connection-failed',
      });
    });
  },
);

describe.each(['doubao-realtime', 'qwen-realtime'] as const)(
  'BridgeStreamingAdapter edge (%s)',
  (type) => {
    it('包含 language、忽略未知/非 JSON 消息', async () => {
      const { adapter, socket } = setup(type, { language: 'zh-CN' });
      const onError = vi.fn();
      await adapter.startStreaming({ onError });
      const ws = socket();

      const config = JSON.parse(ws.send.mock.calls[0]![0] as string) as {
        session: Record<string, unknown>;
      };
      expect(config.session.language).toBe('zh-CN');

      ws.emit({ type: 'session.created' });
      ws.onmessage?.({ data: 'not-json' } as MessageEvent);
      expect(onError).not.toHaveBeenCalled();
    });

    it('createWebSocket 抛出的 BridgeAsrError 原样传递，默认构造器可用', async () => {
      const original = new BridgeAsrError('connection-failed', 'blocked');
      const adapter = new BridgeStreamingAdapter(provider(type), {
        createWebSocket: () => {
          throw original;
        },
      });
      await expect(adapter.startStreaming({})).rejects.toBe(original);

      const scope = globalThis as unknown as Record<string, unknown>;
      const originalWs = scope.WebSocket;
      FakeWebSocket.autoOpen = true;
      FakeWebSocket.instances = [];
      try {
        scope.WebSocket = FakeWebSocket;
        const defaultAdapter = new BridgeStreamingAdapter(provider(type), {
          openTimeoutMs: 100,
        });
        await defaultAdapter.startStreaming({});
        expect(FakeWebSocket.instances).toHaveLength(1);
      } finally {
        if (originalWs === undefined) delete scope.WebSocket;
        else scope.WebSocket = originalWs;
      }
    });

    it('关闭抛错与未就绪发送被吞掉', async () => {
      const { adapter, socket } = setup(type);
      const session = await adapter.startStreaming({});
      const ws = socket();

      ws.close.mockImplementationOnce(() => {
        throw new Error('already closed');
      });
      ws.readyState = 0;
      session.sendAudio?.(new Uint8Array([1]));
      session.finish?.();
      session.cancel();
      expect(ws.send).toHaveBeenCalledTimes(1);
    });
  },
);

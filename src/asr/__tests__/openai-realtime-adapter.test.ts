import { describe, it, expect, vi } from 'vitest';
import type { AsrProviderConfig } from '@/shared/types/asr';
import { OpenAiRealtimeAdapter } from '../adapters/openai-realtime';
import type { RealtimeConnectOptions } from '../realtime/openai-webrtc';

function provider(overrides: Partial<AsrProviderConfig> = {}): AsrProviderConfig {
  return {
    id: 'oai',
    name: 'OpenAI Realtime',
    kind: 'streaming',
    type: 'openai-realtime',
    model: 'gpt-live-transcribe',
    ...overrides,
  };
}

function setup(overrides: Parameters<typeof provider>[0] = {}) {
  let options: RealtimeConnectOptions | undefined;
  const send = vi.fn();
  const close = vi.fn();
  const connector = vi.fn(async (opts: RealtimeConnectOptions) => {
    options = opts;
    return { send, close };
  });
  const getEphemeralKey = vi.fn(async () => ({ value: 'ek_test' }));
  const adapter = new OpenAiRealtimeAdapter(provider(overrides), {
    getEphemeralKey,
    connect: connector,
  });
  return {
    adapter,
    connector,
    getEphemeralKey,
    send,
    close,
    getOptions: () => options!,
  };
}

describe('OpenAiRealtimeAdapter', () => {
  it('用短期凭证连接并发送 transcription session.update', async () => {
    const { adapter, connector, getEphemeralKey, send, getOptions } = setup();
    const handlers = {};

    await adapter.startStreaming(handlers);

    expect(adapter.kind).toBe('streaming');
    expect(adapter.capabilities).toEqual({ interimResults: true, streaming: true });
    expect(getEphemeralKey).toHaveBeenCalled();
    expect(connector).toHaveBeenCalledWith(expect.objectContaining({ ephemeralKey: 'ek_test' }));
    expect(getOptions().audio).toBeUndefined();
    expect(send).toHaveBeenCalledWith({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: 24_000 },
            transcription: { model: 'gpt-live-transcribe' },
            turn_detection: null,
          },
        },
      },
    });
  });

  it('传递音轨并允许自定义模型', async () => {
    const { adapter, getOptions } = setup({ model: 'custom' });
    const track = {} as MediaStreamTrack;
    const audio = { getTracks: () => [track] } as unknown as MediaStream;

    await adapter.startStreaming({}, { audio });

    expect(getOptions().audio).toBe(audio);
  });

  it('拼接 delta 并只把 completed 作为最终结果', async () => {
    const { adapter, send, getOptions } = setup();
    const onInterim = vi.fn();
    const onFinal = vi.fn();
    await adapter.startStreaming({ onInterim, onFinal });

    getOptions().onEvent({
      type: 'conversation.item.input_audio_transcription.delta',
      delta: '你',
    });
    getOptions().onEvent({
      type: 'conversation.item.input_audio_transcription.delta',
      transcript: '好',
    });
    expect(onInterim.mock.calls).toEqual([['你'], ['你好']]);
    expect(onFinal).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);

    getOptions().onEvent({
      type: 'conversation.item.input_audio_transcription.completed',
      transcript: '你好。',
    });
    expect(onFinal).toHaveBeenCalledWith('你好。');
  });

  it('忽略未知事件与空 delta', async () => {
    const { adapter, getOptions } = setup();
    const onInterim = vi.fn();
    const onFinal = vi.fn();
    const onError = vi.fn();
    await adapter.startStreaming({ onInterim, onFinal, onError });

    getOptions().onEvent({ type: 'session.created' });
    getOptions().onEvent({ type: 'conversation.item.input_audio_transcription.delta' });
    getOptions().onEvent({
      type: 'conversation.item.input_audio_transcription.completed',
    });

    expect(onInterim).not.toHaveBeenCalled();
    expect(onFinal).toHaveBeenCalledWith('');
    expect(onError).not.toHaveBeenCalled();
  });

  it('服务端 error 事件转为 onError', async () => {
    const { adapter, getOptions } = setup();
    const onError = vi.fn();
    await adapter.startStreaming({ onError });

    getOptions().onEvent({ type: 'error', error: { message: 'bad key' } });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'server', message: 'bad key' }),
    );

    getOptions().onEvent({ type: 'error' });
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'OpenAI Realtime 返回错误' }),
    );
  });

  it('commit 发送缓冲区提交，cancel 关闭连接且只结束一次', async () => {
    const { adapter, send, close, getOptions } = setup();
    const onEnd = vi.fn();
    const session = await adapter.startStreaming({ onEnd });

    session.commit?.();
    expect(send).toHaveBeenLastCalledWith({ type: 'input_audio_buffer.commit' });

    session.cancel();
    expect(close).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledOnce();

    getOptions().onClose();
    getOptions().onEvent({ type: 'conversation.item.input_audio_transcription.delta', delta: 'x' });
    session.cancel();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('连接关闭时触发 onEnd，取消后不触发', async () => {
    const { adapter, getOptions } = setup();
    const onEnd = vi.fn();
    await adapter.startStreaming({ onEnd });

    getOptions().onClose();
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it('发送失败转为 onError 且不抛出', async () => {
    const { adapter, send } = setup();
    const onError = vi.fn();
    send.mockImplementationOnce(() => {
      throw new Error('channel closed');
    });
    await adapter.startStreaming({ onError });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'connection-failed' }));
  });

  it('短期凭证为空或获取失败时拒绝', async () => {
    const empty = new OpenAiRealtimeAdapter(provider(), {
      getEphemeralKey: async () => ({ value: '' }),
      connect: vi.fn(),
    });
    await expect(empty.startStreaming({})).rejects.toMatchObject({ code: 'invalid-response' });

    const failed = new OpenAiRealtimeAdapter(provider(), {
      getEphemeralKey: async () => {
        throw new Error('background down');
      },
      connect: vi.fn(),
    });
    await expect(failed.startStreaming({})).rejects.toThrow('background down');
  });

  it('从 getAudioStream 缺省读取音轨', async () => {
    const audio = { getTracks: () => [] } as unknown as MediaStream;
    let options: RealtimeConnectOptions | undefined;
    const adapter = new OpenAiRealtimeAdapter(provider(), {
      getEphemeralKey: async () => ({ value: 'ek' }),
      getAudioStream: () => audio,
      connect: async (opts) => {
        options = opts;
        return { send: vi.fn(), close: vi.fn() };
      },
    });

    await adapter.startStreaming({});
    expect(options?.audio).toBe(audio);
  });

  it('传递取消 signal，取消后 commit 不再发送', async () => {
    const { adapter, send, getOptions } = setup();
    const controller = new AbortController();
    const session = await adapter.startStreaming({}, { signal: controller.signal });
    expect(getOptions().signal).toBe(controller.signal);

    session.cancel();
    send.mockClear();
    session.commit?.();
    expect(send).not.toHaveBeenCalled();
  });

  it('连接发送 OpenAiRealtimeError 时原样上报', async () => {
    const { adapter, send } = setup();
    const { OpenAiRealtimeError } = await import('../realtime/openai-client-secret');
    const onError = vi.fn();
    send.mockImplementationOnce(() => {
      throw new OpenAiRealtimeError('connection-failed', 'closed');
    });
    await adapter.startStreaming({ onError });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'connection-failed', message: 'closed' }),
    );
  });
});

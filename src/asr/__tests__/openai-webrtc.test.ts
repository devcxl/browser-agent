import { describe, it, expect, vi } from 'vitest';
import { connectOpenAiRealtime, type RealtimeConnectOptions } from '../realtime/openai-webrtc';

class FakeDataChannel {
  readyState: RTCDataChannelState = 'connecting';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  send = vi.fn();
  close = vi.fn();

  open() {
    this.readyState = 'open';
    this.onopen?.();
  }

  receive(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

class FakePeer {
  static latest: FakePeer;
  connectionState: RTCPeerConnectionState = 'connecting';
  onconnectionstatechange: (() => void) | null = null;
  channel = new FakeDataChannel();
  addTrack = vi.fn();
  setLocalDescription = vi.fn(async () => {});
  setRemoteDescription = vi.fn(async () => {
    queueMicrotask(() => this.channel.open());
  });
  close = vi.fn(() => {
    this.connectionState = 'closed';
  });

  constructor() {
    FakePeer.latest = this;
  }

  createDataChannel() {
    return this.channel as unknown as RTCDataChannel;
  }

  async createOffer() {
    return { type: 'offer' as RTCSdpType, sdp: 'offer-sdp' };
  }
}

function options(overrides: Partial<RealtimeConnectOptions> = {}): RealtimeConnectOptions {
  return {
    ephemeralKey: 'ek_test',
    onEvent: vi.fn(),
    onClose: vi.fn(),
    createPeerConnection: () => new FakePeer() as unknown as RTCPeerConnection,
    fetch: (async () => new Response('answer-sdp', { status: 200 })) as unknown as typeof fetch,
    openTimeoutMs: 100,
    ...overrides,
  };
}

describe('connectOpenAiRealtime', () => {
  it('交换 SDP、等待 DataChannel 打开并转发事件', async () => {
    const fetchMock = vi.fn(async () => new Response('answer-sdp', { status: 200 }));
    const onEvent = vi.fn();
    const connection = await connectOpenAiRealtime(
      options({ fetch: fetchMock as unknown as typeof fetch, onEvent }),
    );
    const peer = FakePeer.latest;

    expect(peer.setLocalDescription).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/realtime/calls',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer ek_test',
          'Content-Type': 'application/sdp',
        },
        body: 'offer-sdp',
      }),
    );
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({
      type: 'answer',
      sdp: 'answer-sdp',
    });

    connection.send({ type: 'session.update' });
    expect(peer.channel.send).toHaveBeenCalledWith(JSON.stringify({ type: 'session.update' }));

    peer.channel.receive({ type: 'session.created' });
    expect(onEvent).toHaveBeenCalledWith({ type: 'session.created' });
  });

  it('忽略非 JSON 事件', async () => {
    const onEvent = vi.fn();
    await connectOpenAiRealtime(options({ onEvent }));
    const channel = FakePeer.latest.channel;

    channel.onmessage?.({ data: 'not-json' } as MessageEvent);
    channel.onmessage?.({ data: 'null' } as MessageEvent);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('添加麦克风音轨', async () => {
    const track = {} as MediaStreamTrack;
    const audio = { getTracks: () => [track] } as unknown as MediaStream;
    await connectOpenAiRealtime(options({ audio }));
    expect(FakePeer.latest.addTrack).toHaveBeenCalledWith(track, audio);
  });

  it('SDP 交换失败、空 answer、网络错误均抛 connection-failed', async () => {
    await expect(
      connectOpenAiRealtime(
        options({
          fetch: (async () => new Response('x', { status: 500 })) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed', status: 500 });

    await expect(
      connectOpenAiRealtime(
        options({
          fetch: (async () => new Response('', { status: 200 })) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed' });

    await expect(
      connectOpenAiRealtime(
        options({
          fetch: (async () => {
            throw new Error('offline');
          }) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed', message: 'offline' });
  });

  it('取消、DataChannel 关闭与连接失败触发 onClose/拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      connectOpenAiRealtime(options({ signal: controller.signal })),
    ).rejects.toMatchObject({ code: 'canceled' });

    const onClose = vi.fn();
    await connectOpenAiRealtime(options({ onClose }));
    const channel = FakePeer.latest.channel;
    channel.onclose?.();
    expect(onClose).toHaveBeenCalledOnce();

    // 未就绪时发送失败
    const connection = await connectOpenAiRealtime(options());
    const peer = FakePeer.latest;
    peer.channel.readyState = 'connecting';
    expect(() => connection.send({ type: 'x' })).toThrow('未就绪');
  });

  it('缺少 RTCPeerConnection 时明确报错', async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const original = scope.RTCPeerConnection;
    try {
      delete scope.RTCPeerConnection;
      await expect(
        connectOpenAiRealtime({
          ephemeralKey: 'ek',
          onEvent: vi.fn(),
          onClose: vi.fn(),
        }),
      ).rejects.toMatchObject({ code: 'webrtc-unsupported' });
    } finally {
      if (original !== undefined) scope.RTCPeerConnection = original;
    }
  });

  it('DataChannel 打开超时后拒绝', async () => {
    const peer = new FakePeer();
    peer.setRemoteDescription = vi.fn(async () => {});
    await expect(
      connectOpenAiRealtime(
        options({
          createPeerConnection: () => peer as unknown as RTCPeerConnection,
          openTimeoutMs: 5,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed' });
  });

  it('有 signal 时成功连接并在关闭时移除监听', async () => {
    const controller = new AbortController();
    const connection = await connectOpenAiRealtime(options({ signal: controller.signal }));
    connection.close();
    // 关闭后再触发取消不应抛错
    controller.abort();
  });

  it('从全局 RTCPeerConnection 创建连接', async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const original = scope.RTCPeerConnection;
    try {
      scope.RTCPeerConnection = FakePeer as unknown as typeof RTCPeerConnection;
      const connection = await connectOpenAiRealtime({
        ephemeralKey: 'ek',
        onEvent: vi.fn(),
        onClose: vi.fn(),
        fetch: (async () => new Response('answer-sdp', { status: 200 })) as unknown as typeof fetch,
        openTimeoutMs: 100,
      });
      expect(FakePeer.latest.channel.send).toBeDefined();
      connection.close();
    } finally {
      if (original === undefined) delete scope.RTCPeerConnection;
      else scope.RTCPeerConnection = original;
    }
  });

  it('关闭时的异常被吞掉，关闭后的消息忽略', async () => {
    const onEvent = vi.fn();
    const onClose = vi.fn();
    const connection = await connectOpenAiRealtime(options({ onEvent, onClose }));
    const peer = FakePeer.latest;
    peer.channel.close.mockImplementationOnce(() => {
      throw new Error('already closed');
    });
    peer.close.mockImplementationOnce(() => {
      throw new Error('already closed');
    });

    connection.close();
    peer.channel.onmessage?.({ data: JSON.stringify({ type: 'x' }) } as MessageEvent);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('连接状态 failed 时拒绝并关闭', async () => {
    const peer = new FakePeer();
    peer.setRemoteDescription = vi.fn(async () => {
      queueMicrotask(() => {
        peer.connectionState = 'failed';
        peer.onconnectionstatechange?.();
      });
    });
    await expect(
      connectOpenAiRealtime(
        options({
          createPeerConnection: () => peer as unknown as RTCPeerConnection,
          openTimeoutMs: 100,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed' });
  });

  it('非标准网络错误安全降级', async () => {
    await expect(
      connectOpenAiRealtime(
        options({
          fetch: (async () => {
            throw { message: 42 };
          }) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed' });
  });
});

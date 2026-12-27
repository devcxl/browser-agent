import { describe, it, expect, vi } from 'vitest';
import { connectOpenAiRealtime, type RealtimeConnectOptions } from '../realtime/openai-webrtc';

class BranchDataChannel {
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
}

class BranchPeer {
  connectionState: RTCPeerConnectionState = 'connecting';
  channel = new BranchDataChannel();
  addTrack = vi.fn();
  setLocalDescription = vi.fn(async () => {});
  setRemoteDescription = vi.fn(async () => {
    queueMicrotask(() => this.channel.open());
  });
  close = vi.fn();
  handlers: Array<(() => void) | null> = [];
  private currentHandler: (() => void) | null = null;
  private onFirstSet: ((handler: (() => void) | null) => void) | null = null;

  constructor(onFirstSet?: (handler: (() => void) | null) => void) {
    this.onFirstSet = onFirstSet ?? null;
  }

  get onconnectionstatechange() {
    return this.currentHandler;
  }

  set onconnectionstatechange(handler) {
    this.currentHandler = handler;
    this.handlers.push(handler);
    if (this.onFirstSet) {
      const callback = this.onFirstSet;
      this.onFirstSet = null;
      callback(handler);
    }
  }

  createDataChannel() {
    return this.channel as unknown as RTCDataChannel;
  }

  async createOffer() {
    return { type: 'offer' as RTCSdpType, sdp: 'offer-sdp' };
  }
}

function makeOptions(
  peer: BranchPeer,
  overrides: Partial<RealtimeConnectOptions> = {},
): RealtimeConnectOptions {
  return {
    ephemeralKey: 'ek_test',
    onEvent: vi.fn(),
    onClose: vi.fn(),
    createPeerConnection: () => peer as unknown as RTCPeerConnection,
    fetch: (async () => new Response('answer-sdp', { status: 200 })) as unknown as typeof fetch,
    openTimeoutMs: 100,
    ...overrides,
  };
}

describe('connectOpenAiRealtime 分支覆盖', () => {
  it('errorMessage 覆盖非对象、null/undefined 与对象 message 分支', async () => {
    await expect(
      connectOpenAiRealtime(
        makeOptions(new BranchPeer(), {
          fetch: (async () => {
            throw 'plain failure';
          }) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed', message: 'plain failure' });

    await expect(
      connectOpenAiRealtime(
        makeOptions(new BranchPeer(), {
          fetch: (async () => {
            throw null;
          }) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed', message: 'unknown' });

    await expect(
      connectOpenAiRealtime(
        makeOptions(new BranchPeer(), {
          fetch: (async () => {
            throw { message: 'object message' };
          }) as unknown as typeof fetch,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed', message: 'object message' });
  });

  it('重复 close 只关闭一次 peer 与 channel', async () => {
    const peer = new BranchPeer();
    const connection = await connectOpenAiRealtime(makeOptions(peer));

    connection.close();
    connection.close();

    expect(peer.close).toHaveBeenCalledTimes(1);
    expect(peer.channel.close).toHaveBeenCalledTimes(1);
  });

  it('已关闭后 dataChannel.onclose 不再触发 onClose', async () => {
    const peer = new BranchPeer();
    const onClose = vi.fn();
    const connection = await connectOpenAiRealtime(makeOptions(peer, { onClose }));

    connection.close();
    peer.channel.onclose?.();

    expect(onClose).not.toHaveBeenCalled();
  });

  it('重复触发 onopen 时 openTimer 为空也能安全处理', async () => {
    const peer = new BranchPeer();
    const connection = await connectOpenAiRealtime(makeOptions(peer));

    peer.channel.onopen?.();
    peer.channel.onopen?.();

    expect(connection).toBeDefined();
    connection.close();
  });

  it('首个 connectionstatechange 处理器覆盖各连接状态分支', async () => {
    const failedPeer = new BranchPeer();
    const failedOnClose = vi.fn();
    await connectOpenAiRealtime(makeOptions(failedPeer, { onClose: failedOnClose }));
    expect(failedPeer.handlers).toHaveLength(2);

    // connected：条件全部为假
    failedPeer.connectionState = 'connected';
    failedPeer.handlers[0]?.();
    expect(failedOnClose).not.toHaveBeenCalled();

    // failed：触发 handleClose
    failedPeer.connectionState = 'failed';
    failedPeer.handlers[0]?.();
    expect(failedOnClose).toHaveBeenCalledTimes(1);

    // 关闭后再触发：if (!closed) 为假，不再重复 handleClose
    failedPeer.handlers[0]?.();
    expect(failedOnClose).toHaveBeenCalledTimes(1);

    for (const state of ['disconnected', 'closed'] as const) {
      const peer = new BranchPeer();
      const onClose = vi.fn();
      await connectOpenAiRealtime(makeOptions(peer, { onClose }));
      peer.connectionState = state;
      peer.handlers[0]?.();
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  });

  it('DataChannel 打开前连接状态变为 closed 时拒绝', async () => {
    const peer = new BranchPeer();
    peer.setRemoteDescription = vi.fn(async () => {
      queueMicrotask(() => {
        peer.connectionState = 'closed';
        peer.onconnectionstatechange?.();
      });
    });

    await expect(
      connectOpenAiRealtime(makeOptions(peer, { openTimeoutMs: 100 })),
    ).rejects.toMatchObject({
      code: 'connection-failed',
      message: expect.stringContaining('closed'),
    });
  });

  it('连接状态变为 connected 不拒绝也不关闭', async () => {
    const peer = new BranchPeer();
    const onClose = vi.fn();
    const fetchMock = vi.fn(async () => {
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
      return new Response('answer-sdp', { status: 200 });
    });

    const connection = await connectOpenAiRealtime(
      makeOptions(peer, {
        fetch: fetchMock as unknown as typeof fetch,
        onClose,
      }),
    );

    expect(onClose).not.toHaveBeenCalled();
    connection.close();
  });

  it('DataChannel 已打开后连接失败时 openTimer 为空也安全拒绝', async () => {
    const peer = new BranchPeer();
    const connection = await connectOpenAiRealtime(makeOptions(peer));

    peer.connectionState = 'failed';
    peer.onconnectionstatechange?.();

    expect(connection).toBeDefined();
    connection.close();
  });

  it('打开前连接状态变为 disconnected 时关闭并拒绝', async () => {
    const peer = new BranchPeer();
    const onClose = vi.fn();
    const fetchMock = vi.fn(async () => {
      peer.connectionState = 'disconnected';
      peer.onconnectionstatechange?.();
      return new Response('answer-sdp', { status: 200 });
    });

    await expect(
      connectOpenAiRealtime(
        makeOptions(peer, {
          fetch: fetchMock as unknown as typeof fetch,
          onClose,
        }),
      ),
    ).rejects.toMatchObject({ code: 'connection-failed', message: 'Realtime 连接已关闭' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('已关闭后连接状态变为 disconnected 不再触发 handleClose', async () => {
    const peer = new BranchPeer();
    const onClose = vi.fn();
    const connection = await connectOpenAiRealtime(makeOptions(peer, { onClose }));

    connection.close();
    peer.connectionState = 'disconnected';
    peer.onconnectionstatechange?.();

    expect(onClose).not.toHaveBeenCalled();
  });

  it('首个处理器在同步设置时触发，handleClose 在 rejectOpenedRef 为空时仍能关闭', async () => {
    const onClose = vi.fn();
    const peer = new BranchPeer((handler) => {
      peer.connectionState = 'failed';
      handler?.();
    });

    const connection = await connectOpenAiRealtime(makeOptions(peer, { onClose }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(() => connection.send({ type: 'x' })).toThrow('未就绪');
  });
});

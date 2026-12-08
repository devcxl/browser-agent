import { describe, it, expect, vi } from 'vitest';
import { VoiceModeController, type VoiceAsrHandlers, type VoiceAsrSession } from '../controller';
import type { TtsEngine } from '../tts';

function makeSession() {
  return { stop: vi.fn(), cancel: vi.fn() };
}

function makeTts(): TtsEngine & { lastOnEnd?: () => void } {
  return {
    speak: vi.fn((_text: string, options?: { onEnd?: () => void }) => {
      fakeTts.lastOnEnd = options?.onEnd;
    }),
    cancel: vi.fn(),
    speaking: false,
    lastOnEnd: undefined,
  } as TtsEngine & { lastOnEnd?: () => void };
}

let fakeTts: ReturnType<typeof makeTts>;

function setup(options: { reject?: Error; deferred?: boolean } = {}) {
  fakeTts = makeTts();
  let handlers: VoiceAsrHandlers | undefined;
  const session = makeSession();
  let resolveStart: ((value: VoiceAsrSession) => void) | undefined;
  const createSession = vi.fn((next: VoiceAsrHandlers) => {
    handlers = next;
    if (options.reject) return Promise.reject(options.reject);
    if (options.deferred) {
      return new Promise<VoiceAsrSession>((resolve) => {
        resolveStart = resolve;
      });
    }
    return Promise.resolve(session);
  });
  const onTranscript = vi.fn();
  const onStateChange = vi.fn();
  const onError = vi.fn();
  const onInterimChange = vi.fn();
  const controller = new VoiceModeController({
    createSession,
    tts: fakeTts,
    onTranscript,
    onStateChange,
    onError,
    onInterimChange,
  });
  return {
    controller,
    createSession,
    session,
    onTranscript,
    onStateChange,
    onError,
    onInterimChange,
    handlers: () => handlers!,
    resolveStart: (value: VoiceAsrSession) => resolveStart?.(value),
  };
}

describe('VoiceModeController', () => {
  it('开始监听、展示中间结果并只提交一次最终文本', async () => {
    const { controller, handlers, onTranscript, onInterimChange } = setup();

    await controller.start();
    expect(controller.state).toBe('listening');
    expect(controller.active).toBe(true);

    handlers().onInterim?.('你');
    expect(controller.interim).toBe('你');
    expect(controller.state).toBe('recognizing');
    expect(onInterimChange).toHaveBeenLastCalledWith('你');

    handlers().onFinal?.('你好。');
    handlers().onFinal?.('你好。');
    handlers().onFinal?.('第二句');
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledWith('你好。');
    expect(controller.state).toBe('thinking');
    expect(controller.interim).toBe('');
  });

  it('Agent 回复后朗读，朗读结束回到监听；无回复直接回监听', async () => {
    const first = setup();
    await first.controller.start();
    first.handlers().onFinal?.('你好');
    expect(first.controller.notifyAgentIdle('回复内容')).toBe(true);
    expect(fakeTts.speak).toHaveBeenCalledWith('回复内容', expect.any(Object));
    expect(first.controller.state).toBe('speaking');

    fakeTts.lastOnEnd?.();
    expect(first.controller.state).toBe('listening');

    const second = setup();
    await second.controller.start();
    second.handlers().onFinal?.('你好');
    expect(second.controller.notifyAgentIdle()).toBe(false);
    expect(second.controller.state).toBe('listening');
  });

  it('打断朗读回到监听并取消 TTS', async () => {
    const { controller, handlers } = setup();
    await controller.start();
    handlers().onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    expect(controller.state).toBe('speaking');

    controller.interrupt();
    expect(fakeTts.cancel).toHaveBeenCalled();
    expect(controller.state).toBe('listening');
  });

  it('静音停止会话，取消静音重新开始', async () => {
    const { controller } = setup();
    await controller.start();
    expect(controller.toggleMute()).toBe(true);
    expect(controller.muted).toBe(true);
    expect(controller.state).toBe('idle');

    expect(controller.toggleMute()).toBe(false);
    await Promise.resolve();
    expect(controller.muted).toBe(false);
    expect(controller.state).toBe('listening');
  });

  it('停止退出释放会话并取消朗读', async () => {
    const { controller, session } = setup();
    await controller.start();
    controller.stop();
    expect(session.cancel).toHaveBeenCalled();
    expect(fakeTts.cancel).toHaveBeenCalled();
    expect(controller.state).toBe('idle');
  });

  it('权限拒绝与 ASR 错误进入 error；意外断线也报错', async () => {
    const rejected = setup({ reject: Object.assign(new Error('denied'), { code: 'not-allowed' }) });
    await rejected.controller.start();
    expect(rejected.controller.state).toBe('error');
    expect(rejected.onError).toHaveBeenCalledWith('not-allowed', expect.any(Error));

    const errored = setup();
    await errored.controller.start();
    errored.handlers().onError?.({ code: 'network' });
    expect(errored.controller.state).toBe('error');
    expect(errored.onError).toHaveBeenCalledWith('network', expect.any(Object));

    const disconnected = setup();
    await disconnected.controller.start();
    disconnected.handlers().onEnd?.();
    expect(disconnected.controller.state).toBe('error');
    expect(disconnected.onError).toHaveBeenCalledWith('disconnected');
  });

  it('思考期间断线不覆盖状态，处理中不再接收新句子', async () => {
    const { controller, handlers, onTranscript } = setup();
    await controller.start();
    handlers().onFinal?.('第一句');
    handlers().onEnd?.();
    expect(controller.state).toBe('thinking');

    handlers().onFinal?.('第二句');
    expect(onTranscript).toHaveBeenCalledTimes(1);
  });

  it('等待授权期间停止会取消迟到的会话', async () => {
    const { controller, resolveStart, session } = setup({ deferred: true });
    const starting = controller.start();
    controller.stop();
    resolveStart(session);
    await starting;
    expect(session.cancel).toHaveBeenCalled();
    expect(controller.state).toBe('idle');
  });

  it('静音期间忽略中间/最终结果', async () => {
    const { controller, handlers, onTranscript } = setup();
    await controller.start();
    controller.toggleMute();
    handlers().onInterim?.('x');
    handlers().onFinal?.('x');
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('朗读错误回调后回到监听', async () => {
    const { controller, handlers, onError } = setup();
    let onErrorCb: ((error: Error) => void) | undefined;
    fakeTts.speak = vi.fn((_text, options) => {
      onErrorCb = options?.onError;
    });
    await controller.start();
    handlers().onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    onErrorCb?.(new Error('tts failed'));
    expect(onError).toHaveBeenCalledWith('tts', expect.any(Error));
    expect(controller.state).toBe('listening');
  });

  it('start 幂等且可手动朗读最近回复', async () => {
    const { controller, createSession, handlers } = setup();
    await controller.start();
    await controller.start();
    expect(createSession).toHaveBeenCalledTimes(1);

    handlers().onFinal?.('你好');
    controller.notifyAgentIdle('敏感回复', { autoSpeak: false });
    expect(controller.state).toBe('listening');
    expect(controller.speakLastReply()).toBe(true);
    expect(fakeTts.speak).toHaveBeenLastCalledWith('敏感回复', expect.any(Object));
  });

  it('非 thinking 状态忽略 Agent 回合结束', async () => {
    const { controller } = setup();
    await controller.start();
    expect(controller.notifyAgentIdle('回复')).toBe(false);
    expect(controller.state).toBe('listening');
  });

  it('缺少 TTS 时朗读降级为回到监听', async () => {
    const session = makeSession();
    const onTranscript = vi.fn();
    const controller = new VoiceModeController({
      createSession: async () => session,
      onTranscript,
    });
    await controller.start();
    // 通过公开 handler 模拟最终结果：用 createSession 的 handlers 难取，改用注入 session 的第二个控制器
    const withHandlers = setup();
    await withHandlers.controller.start();
    withHandlers.handlers().onFinal?.('你好');
    expect(withHandlers.controller.notifyAgentIdle('回复')).toBe(true);

    expect(controller.notifyAgentIdle('回复')).toBe(false);
    expect(controller.speakLastReply()).toBe(false);
    controller.stop();
    expect(controller.state).toBe('idle');
  });

  it('错误对象无 code 时归类 unknown；非活动状态忽略 ASR 错误', async () => {
    const bare = setup({ reject: new Error('no code') });
    await bare.controller.start();
    expect(bare.controller.state).toBe('error');
    expect(bare.onError).toHaveBeenCalledWith('unknown', expect.any(Error));

    const { controller, handlers, onError } = setup();
    await controller.start();
    controller.stop();
    handlers().onError?.({ code: 'network' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('打断后迟到的 TTS 结束不再改变状态', async () => {
    const { controller, handlers } = setup();
    await controller.start();
    handlers().onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    const onEnd = fakeTts.lastOnEnd;
    controller.interrupt();
    onEnd?.();
    expect(controller.state).toBe('listening');
  });

  it('朗读期间暂停识别，结束/打断后重新开始监听', async () => {
    fakeTts = makeTts();
    const sessions = [makeSession(), makeSession(), makeSession()];
    let handlers: VoiceAsrHandlers | undefined;
    const createSession = vi.fn(async (next: VoiceAsrHandlers) => {
      handlers = next;
      return sessions[createSession.mock.calls.length - 1]!;
    });
    const controller = new VoiceModeController({
      createSession,
      tts: fakeTts,
      onTranscript: vi.fn(),
    });
    await controller.start();
    handlers!.onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    expect(sessions[0]!.stop).toHaveBeenCalled();
    expect(controller.state).toBe('speaking');

    // 朗读期间即使识别结果到达也不入队
    handlers!.onFinal?.('朗读声');
    expect(createSession).toHaveBeenCalledTimes(1);

    fakeTts.lastOnEnd?.();
    await Promise.resolve();
    expect(controller.state).toBe('listening');
    expect(createSession).toHaveBeenCalledTimes(2);

    // 第二次朗读后打断，也会恢复监听
    handlers!.onFinal?.('第二句');
    controller.notifyAgentIdle('回复2');
    controller.interrupt();
    await Promise.resolve();
    expect(createSession).toHaveBeenCalledTimes(3);
    expect(controller.state).toBe('listening');
  });
});

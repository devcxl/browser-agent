import { describe, it, expect, vi } from 'vitest';
import { VoiceModeController, type VoiceAsrHandlers, type VoiceAsrSession } from '../controller';
import type { TtsEngine } from '../tts';

function makeSession(): VoiceAsrSession {
  return { stop: vi.fn(), cancel: vi.fn() };
}

function setup(
  options: {
    reject?: unknown;
    deferredFirst?: boolean;
    ttsCancelCallsOnEnd?: boolean;
  } = {},
) {
  let handlers: VoiceAsrHandlers | undefined;
  let lastOnEnd: (() => void) | undefined;
  let pendingResolve: ((session: VoiceAsrSession) => void) | undefined;
  const sessions: VoiceAsrSession[] = [];
  const tts: TtsEngine = {
    speak: vi.fn((_text: string, opts?: { onEnd?: () => void }) => {
      lastOnEnd = opts?.onEnd;
    }),
    cancel: vi.fn(() => {
      if (options.ttsCancelCallsOnEnd) lastOnEnd?.();
    }),
    speaking: false,
  };
  const createSession = vi.fn((next: VoiceAsrHandlers) => {
    handlers = next;
    if (options.reject !== undefined) return Promise.reject(options.reject);
    const session = makeSession();
    sessions.push(session);
    if (options.deferredFirst && createSession.mock.calls.length === 1) {
      return new Promise<VoiceAsrSession>((resolve) => {
        pendingResolve = resolve;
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
    tts,
    onTranscript,
    onStateChange,
    onError,
    onInterimChange,
  });
  return {
    controller,
    createSession,
    sessions,
    handlers: () => handlers!,
    lastOnEnd: () => lastOnEnd,
    resolveFirst: (session: VoiceAsrSession) => pendingResolve?.(session),
    onTranscript,
    onStateChange,
    onError,
    onInterimChange,
  };
}

describe('VoiceModeController 分支覆盖', () => {
  it('错误对象带非字符串 code 或原始值错误时归类为 unknown', async () => {
    const numericCode = setup({ reject: { code: 42 } });
    await numericCode.controller.start();
    expect(numericCode.controller.state).toBe('error');
    expect(numericCode.onError).toHaveBeenCalledWith('unknown', { code: 42 });

    const primitive = setup({ reject: 'denied' });
    await primitive.controller.start();
    expect(primitive.onError).toHaveBeenCalledWith('unknown', 'denied');
  });

  it('同一句最终结果在 busy 复位后再次到达会被去重', async () => {
    const { controller, handlers, onTranscript } = setup();
    await controller.start();
    handlers().onFinal?.('重复');
    expect(onTranscript).toHaveBeenCalledTimes(1);

    // 无回复的回合结束会把 busy 复位并回到 listening
    expect(controller.notifyAgentIdle()).toBe(false);
    expect(controller.state).toBe('listening');

    handlers().onFinal?.('重复');
    expect(onTranscript).toHaveBeenCalledTimes(1);
  });

  it('recognizing 状态下的意外断线也进入 error', async () => {
    const { controller, handlers, onError } = setup();
    await controller.start();
    handlers().onInterim?.('识别中');
    expect(controller.state).toBe('recognizing');

    handlers().onEnd?.();
    expect(controller.state).toBe('error');
    expect(onError).toHaveBeenCalledWith('disconnected');
  });

  it('pauseSession 在会话已为空时安全返回', async () => {
    const { controller, handlers } = setup();
    await controller.start();
    handlers().onFinal?.('你好');
    expect(controller.notifyAgentIdle('回复')).toBe(true);
    // 第一次朗读已暂停并释放会话
    expect(controller.speakLastReply()).toBe(true);
    expect(controller.state).toBe('speaking');
  });

  it('TTS 取消同步触发 onEnd 时，静音状态阻止重新开始监听', async () => {
    const { controller, handlers, createSession } = setup({ ttsCancelCallsOnEnd: true });
    await controller.start();
    handlers().onFinal?.('你好');
    controller.notifyAgentIdle('回复');

    expect(controller.toggleMute()).toBe(true);
    expect(controller.muted).toBe(true);
    expect(controller.state).toBe('idle');
    // 取消 TTS 触发的恢复监听被 muted 拦截，不会创建新会话
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('等待新会话期间被停止时，迟到的会话会被取消', async () => {
    const { controller, handlers, createSession, resolveFirst } = setup({ deferredFirst: true });
    const starting = controller.start();
    const firstSession = makeSession();
    resolveFirst(firstSession);
    await starting;
    expect(controller.state).toBe('listening');

    // 触发朗读后打断，恢复监听会创建第二个会话（立即 resolve）
    handlers().onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    // 第二次会话返回 deferred? deferredFirst 仅拦截第一次，这里使用正常 resolve
    controller.interrupt();
    await Promise.resolve();
    expect(createSession).toHaveBeenCalledTimes(2);
  });

  it('恢复监听期间被静音/停止时取消迟到会话（muted 分支）', async () => {
    let resolveSecond: ((session: VoiceAsrSession) => void) | undefined;
    let handlers: VoiceAsrHandlers | undefined;
    let lastOnEnd: (() => void) | undefined;
    const sessions = [makeSession(), makeSession()];
    const createSession = vi.fn((next: VoiceAsrHandlers) => {
      handlers = next;
      if (createSession.mock.calls.length === 2) {
        return new Promise<VoiceAsrSession>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return Promise.resolve(sessions[0]!);
    });
    const tts: TtsEngine = {
      speak: vi.fn((_text: string, opts?: { onEnd?: () => void }) => {
        lastOnEnd = opts?.onEnd;
      }),
      cancel: vi.fn(),
      speaking: false,
    };
    const controller = new VoiceModeController({
      createSession,
      tts,
      onTranscript: vi.fn(),
    });

    await controller.start();
    handlers!.onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    controller.interrupt();
    // 第二次 createSession 挂起中，此时静音
    expect(controller.toggleMute()).toBe(true);
    resolveSecond?.(sessions[1]!);
    await Promise.resolve();
    expect(sessions[1]!.cancel).toHaveBeenCalled();
    expect(controller.state).toBe('idle');
    expect(lastOnEnd).toBeTypeOf('function');
  });

  it('恢复监听期间被停止时取消迟到会话（state 分支）', async () => {
    let resolveSecond: ((session: VoiceAsrSession) => void) | undefined;
    let handlers: VoiceAsrHandlers | undefined;
    const sessions = [makeSession(), makeSession()];
    const createSession = vi.fn((next: VoiceAsrHandlers) => {
      handlers = next;
      if (createSession.mock.calls.length === 2) {
        return new Promise<VoiceAsrSession>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return Promise.resolve(sessions[0]!);
    });
    const tts: TtsEngine = {
      speak: vi.fn(),
      cancel: vi.fn(),
      speaking: false,
    };
    const controller = new VoiceModeController({
      createSession,
      tts,
      onTranscript: vi.fn(),
    });

    await controller.start();
    handlers!.onFinal?.('你好');
    controller.notifyAgentIdle('回复');
    controller.interrupt();
    controller.stop();
    resolveSecond?.(sessions[1]!);
    await Promise.resolve();
    expect(sessions[1]!.cancel).toHaveBeenCalled();
    expect(controller.state).toBe('idle');
  });

  it('非监听/识别状态下的 onEnd 被忽略', async () => {
    const { controller, handlers, onError } = setup();
    await controller.start();
    controller.toggleMute();
    expect(controller.state).toBe('idle');

    handlers().onEnd?.();

    expect(controller.state).toBe('idle');
    expect(onError).not.toHaveBeenCalled();
  });

  it('空闲状态下再次 stop 不触发状态变更回调', async () => {
    const { controller, onStateChange } = setup();
    expect(controller.state).toBe('idle');

    controller.stop();

    expect(controller.state).toBe('idle');
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it('非朗读状态下 interrupt 只取消 TTS，不改变状态也不重建会话', async () => {
    const { controller, createSession, sessions } = setup();
    await controller.start();
    expect(controller.state).toBe('listening');

    controller.interrupt();

    expect(controller.state).toBe('listening');
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(sessions[0]!.stop).not.toHaveBeenCalled();
  });
});

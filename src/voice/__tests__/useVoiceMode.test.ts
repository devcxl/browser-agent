import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { BrowserSpeechAdapter } from '@/asr/adapters/browser-native';
import type { TtsEngine } from '../tts';
import { useVoiceMode } from '../useVoiceMode';

function makeAdapter() {
  let handlers: Parameters<BrowserSpeechAdapter['start']>[0] | undefined;
  const session = { stop: vi.fn(), cancel: vi.fn() };
  const start = vi.fn(async (next: Parameters<BrowserSpeechAdapter['start']>[0]) => {
    handlers = next;
    return session;
  });
  return {
    adapter: { start } as unknown as BrowserSpeechAdapter,
    session,
    start,
    handlers: () => handlers!,
  };
}

function makeTts() {
  const speak = vi.fn();
  const cancel = vi.fn();
  const tts: TtsEngine & { onEnd?: () => void } = {
    speak: vi.fn((_text, options) => {
      tts.onEnd = options?.onEnd;
      speak(_text, options);
    }),
    cancel,
    speaking: false,
  };
  return { tts, speak, cancel };
}

describe('useVoiceMode', () => {
  it('连接浏览器流式识别，只把最终文本交给 Agent，并在回合结束后朗读', async () => {
    const fakeAdapter = makeAdapter();
    const fakeTts = makeTts();
    const onTranscript = vi.fn();

    const { result, rerender } = renderHook(
      (props: { agentStatus: string; assistantText?: string }) =>
        useVoiceMode({
          onTranscript,
          agentStatus: props.agentStatus,
          ...(props.assistantText ? { assistantText: props.assistantText } : {}),
          createAdapter: () => fakeAdapter.adapter,
          createTts: () => fakeTts.tts,
        }),
      { initialProps: { agentStatus: 'idle', assistantText: undefined as string | undefined } },
    );

    expect(result.current.ttsAvailable).toBe(true);
    await act(async () => {
      await result.current.start();
    });
    expect(fakeAdapter.start).toHaveBeenCalledOnce();
    expect(result.current.state).toBe('listening');

    act(() => fakeAdapter.handlers().onInterim?.('你'));
    expect(result.current.state).toBe('recognizing');
    expect(result.current.interim).toBe('你');

    act(() => fakeAdapter.handlers().onFinal?.('你好。'));
    expect(onTranscript).toHaveBeenCalledWith('你好。');
    expect(result.current.state).toBe('thinking');

    rerender({ agentStatus: 'running', assistantText: undefined });
    rerender({ agentStatus: 'idle', assistantText: '回复内容' });
    expect(fakeTts.speak).toHaveBeenCalledWith('回复内容', expect.any(Object));
    expect(result.current.state).toBe('speaking');

    act(() => fakeTts.tts.onEnd?.());
    expect(result.current.state).toBe('listening');
  });

  it('停止与静音释放会话', async () => {
    const fakeAdapter = makeAdapter();
    const fakeTts = makeTts();
    const { result } = renderHook(() =>
      useVoiceMode({
        onTranscript: vi.fn(),
        agentStatus: 'idle',
        createAdapter: () => fakeAdapter.adapter,
        createTts: () => fakeTts.tts,
      }),
    );

    await act(async () => {
      await result.current.start();
    });
    act(() => result.current.toggleMute());
    expect(result.current.muted).toBe(true);
    expect(result.current.state).toBe('idle');

    act(() => result.current.toggleMute());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.muted).toBe(false);

    act(() => result.current.stop());
    expect(result.current.state).toBe('idle');
    expect(fakeTts.cancel).toHaveBeenCalled();
  });

  it('适配器错误与朗读不可用时安全降级', async () => {
    const rejected = {
      start: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { code: 'not-allowed' });
      }),
    } as unknown as BrowserSpeechAdapter;
    const first = renderHook(() =>
      useVoiceMode({
        onTranscript: vi.fn(),
        agentStatus: 'idle',
        createAdapter: () => rejected,
        createTts: () => makeTts().tts,
      }),
    );
    await act(async () => {
      await first.result.current.start();
    });
    expect(first.result.current.state).toBe('error');
    expect(first.result.current.errorCode).toBe('not-allowed');

    const second = renderHook(() =>
      useVoiceMode({
        onTranscript: vi.fn(),
        agentStatus: 'idle',
        createAdapter: () => makeAdapter().adapter,
        createTts: () => undefined,
      }),
    );
    expect(second.result.current.ttsAvailable).toBe(false);
    expect(second.result.current.speakLast()).toBe(false);

    const third = renderHook(() =>
      useVoiceMode({
        onTranscript: vi.fn(),
        agentStatus: 'idle',
        createAdapter: () => makeAdapter().adapter,
      }),
    );
    expect(third.result.current.ttsAvailable).toBe(false);
  });

  it('敏感回复不自动朗读，只保留手动朗读', async () => {
    const fakeAdapter = makeAdapter();
    const fakeTts = makeTts();
    const { result, rerender } = renderHook(
      (props: { agentStatus: string; assistantText?: string; assistantSensitivity?: 'sensitive' }) =>
        useVoiceMode({
          onTranscript: vi.fn(),
          agentStatus: props.agentStatus,
          ...(props.assistantText ? { assistantText: props.assistantText } : {}),
          ...(props.assistantSensitivity
            ? { assistantSensitivity: props.assistantSensitivity }
            : {}),
          createAdapter: () => fakeAdapter.adapter,
          createTts: () => fakeTts.tts,
        }),
      {
        initialProps: {
          agentStatus: 'idle',
          assistantText: undefined as string | undefined,
          assistantSensitivity: undefined as 'sensitive' | undefined,
        },
      },
    );

    await act(async () => {
      await result.current.start();
    });
    act(() => fakeAdapter.handlers().onFinal?.('你好'));
    rerender({ agentStatus: 'running', assistantText: undefined, assistantSensitivity: undefined });
    rerender({
      agentStatus: 'idle',
      assistantText: '敏感回复',
      assistantSensitivity: 'sensitive',
    });

    expect(fakeTts.speak).not.toHaveBeenCalled();
    expect(result.current.state).toBe('listening');
    expect(result.current.speakLast()).toBe(true);
    expect(fakeTts.speak).toHaveBeenCalledWith('敏感回复', expect.any(Object));
  });
});

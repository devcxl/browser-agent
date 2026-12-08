import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserSpeechAdapter } from '@/asr/adapters/browser-native';
import { BrowserTts, shouldAutoSpeak, type TtsEngine } from './tts';
import { VoiceModeController } from './controller';
import type { VoiceModeState } from './state-machine';
import type { SensitivityLevel } from '@/shared/types/tool';

export interface UseVoiceModeOptions {
  onTranscript: (text: string) => void;
  /** 最近一条助手回复，用于朗读 */
  assistantText?: string;
  assistantSensitivity?: SensitivityLevel;
  agentStatus: string;
  language?: string;
  /** 测试注入 */
  createAdapter?: () => BrowserSpeechAdapter;
  createTts?: () => TtsEngine | undefined;
}

export interface UseVoiceModeReturn {
  state: VoiceModeState;
  interim: string;
  muted: boolean;
  errorCode: string | null;
  ttsAvailable: boolean;
  start: () => Promise<void>;
  stop: () => void;
  toggleMute: () => void;
  interrupt: () => void;
  speakLast: () => boolean;
}

function createDefaultTts(language?: string): TtsEngine | undefined {
  try {
    return new BrowserTts(language ? { lang: language } : {});
  } catch {
    return undefined;
  }
}

/**
 * 纯语音模式 Hook：浏览器流式识别 → 最终文本交给现有 Agent → 浏览器 TTS 朗读。
 * 默认不后台常听；关闭/静音释放识别会话。
 */
export function useVoiceMode({
  onTranscript,
  assistantText,
  assistantSensitivity,
  agentStatus,
  language,
  createAdapter,
  createTts,
}: UseVoiceModeOptions): UseVoiceModeReturn {
  const [state, setState] = useState<VoiceModeState>('idle');
  const [interim, setInterim] = useState('');
  const [muted, setMuted] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const tts = useMemo(
    () => (createTts ? createTts() : createDefaultTts(language)),
    // 只创建一次；语言在会话期间不变
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const ttsAvailable = tts !== undefined;
  const controllerRef = useRef<VoiceModeController | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  const assistantTextRef = useRef(assistantText);
  const assistantSensitivityRef = useRef(assistantSensitivity);
  const lastStateRef = useRef<VoiceModeState>('idle');
  const sawAgentRunningRef = useRef(false);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);
  useEffect(() => {
    assistantTextRef.current = assistantText;
  }, [assistantText]);
  useEffect(() => {
    assistantSensitivityRef.current = assistantSensitivity;
  }, [assistantSensitivity]);

  const getController = useCallback(() => {
    if (controllerRef.current) return controllerRef.current;
    const adapter = (createAdapter ?? (() => new BrowserSpeechAdapter({ language })))();
    const controller = new VoiceModeController({
      createSession: (handlers) => adapter.start(handlers),
      ...(tts ? { tts } : {}),
      onTranscript: (text) => onTranscriptRef.current(text),
      onStateChange: (next) => setState(next),
      onInterimChange: setInterim,
      onError: (code) => {
        setErrorCode(code);
      },
    });
    controllerRef.current = controller;
    return controller;
  }, [createAdapter, language, tts]);

  useEffect(() => {
    const previous = lastStateRef.current;
    lastStateRef.current = state;
    if (agentStatus !== 'idle') {
      sawAgentRunningRef.current = true;
      return;
    }
    // 只有真正观察到 Agent 从运行回到空闲，才朗读回复；避免首个 thinking 立刻结束
    if (previous === 'thinking' && state === 'thinking' && sawAgentRunningRef.current) {
      sawAgentRunningRef.current = false;
      controllerRef.current?.notifyAgentIdle(assistantTextRef.current, {
        autoSpeak: shouldAutoSpeak(assistantSensitivityRef.current),
      });
    }
  }, [agentStatus, state]);

  const start = useCallback(async () => {
    setErrorCode(null);
    await getController().start();
  }, [getController]);

  const stop = useCallback(() => {
    controllerRef.current?.stop();
    setState('idle');
    setInterim('');
    setMuted(false);
  }, []);

  const toggleMute = useCallback(() => {
    const next = controllerRef.current?.toggleMute() ?? false;
    setMuted(next);
  }, []);

  const interrupt = useCallback(() => {
    controllerRef.current?.interrupt();
  }, []);

  const speakLast = useCallback(() => controllerRef.current?.speakLastReply() ?? false, []);

  useEffect(
    () => () => {
      controllerRef.current?.stop();
      tts?.cancel();
    },
    [tts],
  );

  return {
    state,
    interim,
    muted,
    errorCode,
    ttsAvailable,
    start,
    stop,
    toggleMute,
    interrupt,
    speakLast,
  };
}

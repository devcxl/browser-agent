import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AsrProviderConfig, AsrSettings } from '@/shared/types/asr';
import { normalizeAsrSettings } from '@/shared/asr-settings';
import { asrErrorKey } from '@/shared/asr-error-messages';
import {
  BrowserSpeechAdapter,
  BrowserSpeechError,
  type BrowserSpeechSession,
} from '@/asr/adapters/browser-native';
import { createAsrAdapter } from '@/asr';
import type { AsrAdapter } from '@/asr/types';

export type VoiceState = 'idle' | 'requesting' | 'recording' | 'transcribing' | 'error';

/** 当前实际使用的识别服务，供输入框明确展示 */
export interface VoiceTranscriptionProvider {
  id: string;
  name: string;
  model: string;
}

export interface UseVoiceInputOptions {
  /** 独立的 ASR 设置；不再复用聊天 Provider 的 sttModel */
  asrSettings: AsrSettings;
  onTranscribed: (text: string) => void;
  t?: (key: string, vars?: Record<string, string | number>) => string;
  /** 测试注入；缺省使用浏览器 SpeechRecognition 适配器 */
  createBrowserAdapter?: (options?: { processLocally?: boolean }) => BrowserSpeechAdapter;
  /** 测试注入；缺省按 ASR Provider 类型创建适配器 */
  createFileAdapter?: (provider: AsrProviderConfig) => AsrAdapter | null;
}

export interface UseVoiceInputReturn {
  voiceState: VoiceState;
  errorMessage: string | null;
  /** 最近一次失败是否由麦克风权限被拒引起（用于展示权限引导入口）。 */
  micPermissionRequired?: boolean;
  voiceAvailable: boolean;
  transcriptionProvider: VoiceTranscriptionProvider | null;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  cancelRecording: () => void;
  clearError: () => void;
}

const BROWSER_STOP_TIMEOUT_MS = 30_000;

const RECORDING_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.5',
  'audio/mp4',
  'audio/aac',
  'audio/ogg;codecs=opus',
  'audio/wav',
];

function selectBestMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
  for (const mime of RECORDING_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function releaseStream(
  streamRef: React.MutableRefObject<MediaStream | null>,
  recorderRef: React.MutableRefObject<MediaRecorder | null>,
  chunksRef: React.MutableRefObject<Blob[]>,
) {
  if (streamRef.current) {
    streamRef.current.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }
  recorderRef.current = null;
  chunksRef.current = [];
}

function selectedProvider(settings: AsrSettings): AsrProviderConfig | null {
  return (
    settings.providers.find((provider) => provider.id === settings.providerId) ??
    settings.providers[0] ??
    null
  );
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

export function useVoiceInput({
  asrSettings,
  onTranscribed,
  t,
  createBrowserAdapter,
  createFileAdapter,
}: UseVoiceInputOptions): UseVoiceInputReturn {
  const settings = useMemo(() => normalizeAsrSettings(asrSettings), [asrSettings]);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [micPermissionRequired, setMicPermissionRequired] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<BrowserSpeechSession | null>(null);
  const finalsRef = useRef<string[]>([]);
  const fileAdapterRef = useRef<AsrAdapter | null>(null);
  const onTranscribedRef = useRef(onTranscribed);
  const voiceStateRef = useRef<VoiceState>('idle');
  /** 取消/重开时递增；异步结果只在代数未变时生效，避免过时转写写回 */
  const generationRef = useRef(0);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const browserStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const clearBrowserStopTimer = useCallback(() => {
    if (browserStopTimerRef.current !== null) {
      clearTimeout(browserStopTimerRef.current);
      browserStopTimerRef.current = null;
    }
  }, []);

  const setVoiceStateSync = useCallback((state: VoiceState) => {
    voiceStateRef.current = state;
    if (mountedRef.current) setVoiceState(state);
  }, []);

  const browserAdapter = useMemo(
    () =>
      createBrowserAdapter
        ? createBrowserAdapter({ processLocally: true })
        : new BrowserSpeechAdapter({ processLocally: true }),
    [createBrowserAdapter],
  );

  const provider = selectedProvider(settings);
  const providerAdapter = useMemo(() => {
    if (!provider) return null;
    return createFileAdapter ? createFileAdapter(provider) : createAsrAdapter(provider);
  }, [provider, createFileAdapter]);
  const providerSupportsFile = typeof providerAdapter?.transcribeFile === 'function';
  const useProviderEngine = settings.defaultEngine === 'provider' && provider !== null;

  const transcriptionProvider = useMemo<VoiceTranscriptionProvider | null>(() => {
    if (useProviderEngine) {
      if (!provider) return null;
      return {
        id: provider.id,
        name: provider.name,
        model: provider.model ?? provider.type,
      };
    }
    if (!browserAdapter.supported) return null;
    return {
      id: 'browser',
      name: t?.('asr.engine.browser') ?? '浏览器识别（本机优先）',
      model: t?.('asr.browserLocalShort') ?? '本机识别',
    };
  }, [browserAdapter, provider, t, useProviderEngine]);

  const mediaRecorderAvailable =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices !== 'undefined' &&
    typeof navigator.mediaDevices.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined';

  const voiceAvailable = useMemo(() => {
    if (!transcriptionProvider) return false;
    // 浏览器识别由 SpeechRecognition 自己采集音频，不依赖 MediaRecorder
    if (!useProviderEngine) return true;
    // 流式 Provider 保留入口，点击时明确说明暂不支持输入框听写
    if (!providerSupportsFile) return true;
    return mediaRecorderAvailable;
  }, [mediaRecorderAvailable, providerSupportsFile, transcriptionProvider, useProviderEngine]);

  const applyError = useCallback(
    (error: unknown, fallbackKey: string) => {
      const code = errorCode(error);
      if (code === 'not-allowed') setMicPermissionRequired(true);
      if (code) {
        setErrorMessage(t?.(asrErrorKey(code)) ?? errorMessageOf(error));
        return;
      }
      const message = errorMessageOf(error);
      setErrorMessage(t?.(fallbackKey, { message }) ?? message);
    },
    [t],
  );

  const transcribeBlob = useCallback(
    async (blob: Blob, adapter: AsrAdapter, generation: number) => {
      if (!adapter.transcribeFile) return;
      const controller = new AbortController();
      transcribeAbortRef.current = controller;

      try {
        const result = await adapter.transcribeFile({ audio: blob, signal: controller.signal });
        if (
          generation !== generationRef.current ||
          controller.signal.aborted ||
          !mountedRef.current
        ) {
          return;
        }
        if (result.text.trim()) onTranscribedRef.current(result.text.trim());
        setVoiceStateSync('idle');
      } catch (error) {
        if (
          generation !== generationRef.current ||
          controller.signal.aborted ||
          !mountedRef.current
        ) {
          return;
        }
        applyError(error, 'voice.transcribeFailed');
        setVoiceStateSync('error');
      } finally {
        if (transcribeAbortRef.current === controller) transcribeAbortRef.current = null;
      }
    },
    [applyError, setVoiceStateSync],
  );

  const startBrowser = useCallback(
    async (generation: number) => {
      setVoiceStateSync('requesting');

      const begin = (adapter: BrowserSpeechAdapter) =>
        adapter.start({
          onFinal: (text) => {
            if (generation !== generationRef.current) return;
            if (text.trim()) finalsRef.current.push(text.trim());
          },
          onError: (error) => {
            if (generation !== generationRef.current) return;
            clearBrowserStopTimer();
            recognitionRef.current = null;
            applyError(error, 'voice.transcribeFailed');
            if (mountedRef.current) setVoiceState('error');
            voiceStateRef.current = 'error';
          },
          onEnd: () => {
            if (generation !== generationRef.current) return;
            clearBrowserStopTimer();
            recognitionRef.current = null;
            const text = finalsRef.current.join(' ').replace(/\s+/g, ' ').trim();
            finalsRef.current = [];
            if (voiceStateRef.current === 'error') return;
            if (text) onTranscribedRef.current(text);
            setVoiceStateSync('idle');
          },
        });

      const startWithFallback = async () => {
        try {
          return await begin(browserAdapter);
        } catch (error) {
          // 只有用户明确同意在线识别，且本机语言包/服务不可用时才回退；
          // 其余错误保持失败，绝不静默把音频交给浏览器在线服务。
          const canFallback =
            settings.browserOnlineConsent === true &&
            error instanceof BrowserSpeechError &&
            (error.code === 'language-pack-required' || error.code === 'service-not-allowed');
          if (!canFallback) throw error;
          const onlineAdapter = createBrowserAdapter
            ? createBrowserAdapter({ processLocally: false })
            : new BrowserSpeechAdapter({ processLocally: false });
          return await begin(onlineAdapter);
        }
      };

      try {
        const session = await startWithFallback();

        if (generation !== generationRef.current) {
          session.cancel();
          return;
        }
        recognitionRef.current = session;
        setVoiceStateSync('recording');
      } catch (error) {
        if (generation !== generationRef.current) return;
        applyError(error, 'voice.startFailed');
        if (error instanceof BrowserSpeechError && error.code === 'not-allowed') {
          setMicPermissionRequired(true);
        }
        setVoiceStateSync('error');
      }
    },
    [
      applyError,
      browserAdapter,
      clearBrowserStopTimer,
      createBrowserAdapter,
      settings.browserOnlineConsent,
      setVoiceStateSync,
    ],
  );

  const startRecording = useCallback(async () => {
    // 幂等保护：requesting/recording/transcribing 状态下禁止重复触发
    if (
      voiceStateRef.current === 'requesting' ||
      voiceStateRef.current === 'recording' ||
      voiceStateRef.current === 'transcribing'
    ) {
      return;
    }

    const generation = generationRef.current + 1;
    generationRef.current = generation;
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;
    recognitionRef.current?.cancel();
    recognitionRef.current = null;
    finalsRef.current = [];
    releaseStream(streamRef, recorderRef, chunksRef);
    setErrorMessage(null);
    setMicPermissionRequired(false);

    if (!useProviderEngine) {
      if (!browserAdapter.supported) {
        setErrorMessage(t?.('asr.errors.unsupported') ?? '当前浏览器不支持语音识别');
        setVoiceStateSync('error');
        return;
      }
      await startBrowser(generation);
      return;
    }

    fileAdapterRef.current = providerAdapter;
    if (!provider || !providerAdapter?.transcribeFile) {
      setErrorMessage(
        t?.('voice.asrProviderUnavailable') ??
          '该 ASR Provider 暂不支持输入框听写，请改用浏览器识别或文件转写 Provider',
      );
      setVoiceStateSync('error');
      return;
    }
    if (!mediaRecorderAvailable) {
      setErrorMessage(t?.('asr.errors.unsupported') ?? '当前环境不支持录音');
      setVoiceStateSync('error');
      return;
    }

    setVoiceStateSync('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // 等待权限期间已被取消：立即归还麦克风，不启动录音
      if (generation !== generationRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const mimeType = selectBestMimeType();
      const recorder = new MediaRecorder(stream, { mimeType: mimeType || undefined });
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };
      recorder.onstop = () => {};

      recorder.start();

      // 构造 recorder 期间被取消：不进入 recording
      if (generation !== generationRef.current) {
        try {
          recorder.onstop = () => {};
          recorder.stop();
        } catch {
          // recorder 尚未进入可停止状态时忽略
        }
        releaseStream(streamRef, recorderRef, chunksRef);
        return;
      }

      setVoiceStateSync('recording');
    } catch (error) {
      if (generation !== generationRef.current) return;
      releaseStream(streamRef, recorderRef, chunksRef);
      const domError = error as DOMException;
      if (domError.name === 'NotAllowedError' || domError.name === 'PermissionDeniedError') {
        setMicPermissionRequired(true);
        setErrorMessage(
          t?.('voice.micDenied') ?? '麦克风权限被拒绝，请在浏览器设置中允许访问麦克风',
        );
      } else if (domError.name === 'NotFoundError') {
        setErrorMessage(t?.('voice.noMic') ?? '未检测到麦克风设备');
      } else {
        setErrorMessage(
          t?.('voice.startFailed', { message: domError.message }) ??
            `无法启动录音: ${domError.message}`,
        );
      }
      setVoiceStateSync('error');
    }
  }, [
    browserAdapter,
    provider,
    mediaRecorderAvailable,
    providerAdapter,
    setVoiceStateSync,
    startBrowser,
    t,
    useProviderEngine,
  ]);

  const stopRecording = useCallback(() => {
    if (voiceStateRef.current !== 'recording') return;

    if (!useProviderEngine) {
      setVoiceStateSync('transcribing');
      recognitionRef.current?.stop();
      // 兜底：底层未派发 onend 时避免永久停在 transcribing。
      clearBrowserStopTimer();
      browserStopTimerRef.current = setTimeout(() => {
        browserStopTimerRef.current = null;
        if (voiceStateRef.current !== 'transcribing') return;
        recognitionRef.current?.cancel();
        recognitionRef.current = null;
        setVoiceStateSync('idle');
      }, BROWSER_STOP_TIMEOUT_MS);
      return;
    }

    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;

    const generation = generationRef.current;
    setVoiceStateSync('transcribing');

    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: recorder.mimeType });
      const adapter = fileAdapterRef.current;
      // 停止录音后立即释放麦克风，不等转写网络请求结束
      releaseStream(streamRef, recorderRef, chunksRef);

      if (generation !== generationRef.current) return;
      if (!adapter) {
        setErrorMessage(t?.('voice.providerLost') ?? 'ASR Provider 配置丢失');
        setVoiceStateSync('error');
        return;
      }

      void transcribeBlob(blob, adapter, generation);
    };

    recorder.stop();
  }, [clearBrowserStopTimer, setVoiceStateSync, t, transcribeBlob, useProviderEngine]);

  const cancelRecording = useCallback(() => {
    const state = voiceStateRef.current;
    if (state === 'idle' || state === 'error') return;

    // 使等待中的 getUserMedia 与在途转写全部失效
    generationRef.current += 1;
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;
    finalsRef.current = [];

    clearBrowserStopTimer();
    recognitionRef.current?.cancel();
    recognitionRef.current = null;

    const recorder = recorderRef.current;
    if (recorder && recorder.state === 'recording') {
      recorder.onstop = () => {};
      try {
        recorder.stop();
      } catch {
        // 已停止时忽略
      }
    }

    releaseStream(streamRef, recorderRef, chunksRef);
    setVoiceStateSync('idle');
  }, [clearBrowserStopTimer, setVoiceStateSync]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
    setMicPermissionRequired(false);
    setVoiceStateSync('idle');
  }, [setVoiceStateSync]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      clearBrowserStopTimer();
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
      recognitionRef.current?.cancel();
      recognitionRef.current = null;
      if (recorderRef.current && recorderRef.current.state === 'recording') {
        recorderRef.current.onstop = () => {};
        try {
          recorderRef.current.stop();
        } catch {
          // 已停止时忽略
        }
      }
      releaseStream(streamRef, recorderRef, chunksRef);
    };
  }, [clearBrowserStopTimer]);

  useEffect(() => {
    onTranscribedRef.current = onTranscribed;
  }, [onTranscribed]);

  return {
    voiceState,
    errorMessage,
    micPermissionRequired,
    voiceAvailable,
    transcriptionProvider,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError,
  };
}

import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import type { ProviderConfig } from '@/shared/types';
import { SttClient } from '@/provider';

export type VoiceState = 'idle' | 'requesting' | 'recording' | 'transcribing' | 'error';

/** 当前实际使用的转写服务，供输入框明确展示 */
export interface VoiceTranscriptionProvider {
  id: string;
  name: string;
  model: string;
}

export interface UseVoiceInputOptions {
  providers: ProviderConfig[];
  onTranscribed: (text: string) => void;
  t?: (key: string, vars?: Record<string, string | number>) => string;
  /** 当前聊天选中的 Provider；若它配置了 sttModel，则优先用它转写 */
  preferredProviderId?: string;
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

function selectProvider(
  providers: ProviderConfig[],
  preferredProviderId?: string,
): ProviderConfig | null {
  const candidates = providers.filter((provider) => provider.sttModel);
  if (candidates.length === 0) return null;
  return (
    candidates.find((provider) => provider.id === preferredProviderId) ??
    candidates.find((provider) => provider.isDefault) ??
    candidates[0]!
  );
}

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

export function useVoiceInput({
  providers,
  onTranscribed,
  t,
  preferredProviderId,
}: UseVoiceInputOptions): UseVoiceInputReturn {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [micPermissionRequired, setMicPermissionRequired] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const selectedProviderRef = useRef<ProviderConfig | null>(null);
  const onTranscribedRef = useRef(onTranscribed);
  const voiceStateRef = useRef<VoiceState>('idle');
  /** 取消/重开时递增；异步结果只在代数未变时生效，避免过时转写写回 */
  const generationRef = useRef(0);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const setVoiceStateSync = useCallback((state: VoiceState) => {
    voiceStateRef.current = state;
    if (mountedRef.current) setVoiceState(state);
  }, []);

  const transcriptionProvider = useMemo<VoiceTranscriptionProvider | null>(() => {
    const provider = selectProvider(providers, preferredProviderId);
    if (!provider?.sttModel) return null;
    return { id: provider.id, name: provider.name, model: provider.sttModel };
  }, [providers, preferredProviderId]);

  const voiceAvailable = useMemo(() => {
    return (
      transcriptionProvider !== null &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices !== 'undefined' &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof MediaRecorder !== 'undefined'
    );
  }, [transcriptionProvider]);

  const transcribeBlob = useCallback(
    async (blob: Blob, provider: ProviderConfig, generation: number) => {
      const controller = new AbortController();
      transcribeAbortRef.current = controller;

      try {
        const text = await new SttClient(provider).transcribe(blob, controller.signal);
        if (generation !== generationRef.current || !mountedRef.current) return;
        onTranscribedRef.current(text);
        setVoiceStateSync('idle');
      } catch (err) {
        if (
          generation !== generationRef.current ||
          controller.signal.aborted ||
          !mountedRef.current
        ) {
          return;
        }
        setErrorMessage(
          t?.('voice.transcribeFailed', { message: (err as Error).message }) ??
            `语音识别失败: ${(err as Error).message}`,
        );
        setVoiceStateSync('error');
      } finally {
        if (transcribeAbortRef.current === controller) transcribeAbortRef.current = null;
      }
    },
    [setVoiceStateSync, t],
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
    releaseStream(streamRef, recorderRef, chunksRef);
    setErrorMessage(null);
    setMicPermissionRequired(false);

    const provider = selectProvider(providers, preferredProviderId);
    if (!provider) {
      setErrorMessage(
        t?.('voice.noSttModel') ?? '未配置语音模型，请在设置中为 Provider 添加 sttModel',
      );
      setVoiceStateSync('error');
      return;
    }
    selectedProviderRef.current = provider;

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
    } catch (err) {
      if (generation !== generationRef.current) return;
      releaseStream(streamRef, recorderRef, chunksRef);
      const error = err as DOMException;
      if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
        setMicPermissionRequired(true);
        setErrorMessage(
          t?.('voice.micDenied') ?? '麦克风权限被拒绝，请在浏览器设置中允许访问麦克风',
        );
      } else if (error.name === 'NotFoundError') {
        setErrorMessage(t?.('voice.noMic') ?? '未检测到麦克风设备');
      } else {
        setErrorMessage(
          t?.('voice.startFailed', { message: error.message }) ?? `无法启动录音: ${error.message}`,
        );
      }
      setVoiceStateSync('error');
    }
  }, [preferredProviderId, providers, setVoiceStateSync, t]);

  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;

    const generation = generationRef.current;
    setVoiceStateSync('transcribing');

    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: recorder.mimeType });
      const provider = selectedProviderRef.current;
      // 停止录音后立即释放麦克风，不等转写网络请求结束
      releaseStream(streamRef, recorderRef, chunksRef);

      if (generation !== generationRef.current) return;
      if (!provider) {
        setErrorMessage(t?.('voice.providerLost') ?? 'Provider 配置丢失');
        setVoiceStateSync('error');
        return;
      }

      void transcribeBlob(blob, provider, generation);
    };

    recorder.stop();
  }, [setVoiceStateSync, t, transcribeBlob]);

  const cancelRecording = useCallback(() => {
    const state = voiceStateRef.current;
    if (state === 'idle' || state === 'error') return;

    // 使等待中的 getUserMedia 与在途转写全部失效
    generationRef.current += 1;
    transcribeAbortRef.current?.abort();
    transcribeAbortRef.current = null;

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
  }, [setVoiceStateSync]);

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
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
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
  }, []);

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

import type { AsrProviderConfig } from '@/shared/types/asr';
import { DoubaoFileAdapter } from './adapters/doubao-file';
import { QwenFileAdapter } from './adapters/qwen-file';
import { DeepSeekFileAdapter } from './adapters/deepseek-file';
import { OpenAiCompatibleFileAdapter } from './adapters/openai-compatible-file';
import type { AsrAdapter } from './types';

export { DeepSeekAsrError, DeepSeekFileAdapter } from './adapters/deepseek-file';
export { DoubaoAsrError, DoubaoFileAdapter, DOUBAO_MAX_BYTES } from './adapters/doubao-file';
export type { DoubaoAsrErrorCode } from './adapters/doubao-file';
export {
  QwenAsrError,
  QwenFileAdapter,
  QWEN_ASR_MAX_BYTES,
  QWEN_ASR_MAX_SECONDS,
  normalizeQwenLanguage,
} from './adapters/qwen-file';
export type { QwenAsrErrorCode } from './adapters/qwen-file';
export { OpenAiRealtimeAdapter } from './adapters/openai-realtime';
export { createOpenAiRealtimeAdapter } from './client-factory';
export type {
  OpenAiEphemeralKey,
  OpenAiRealtimeAdapterDeps,
  OpenAiRealtimeSessionInput,
} from './adapters/openai-realtime';
export {
  OPENAI_DEFAULT_ENDPOINT,
  OPENAI_DEFAULT_TRANSCRIPTION_MODEL,
  OpenAiRealtimeError,
  buildClientSecretRequest,
  exchangeOpenAiClientSecret,
} from './realtime/openai-client-secret';
export type { OpenAiClientSecret } from './realtime/openai-client-secret';
export { connectOpenAiRealtime } from './realtime/openai-webrtc';
export type {
  RealtimeConnectOptions,
  RealtimeConnection,
  RealtimeConnector,
} from './realtime/openai-webrtc';
export type { DeepSeekAsrErrorCode } from './adapters/deepseek-file';
export { encodeWavPcm16 } from './audio/wav-encoder';
export { resampleLinear, transcodeToWav } from './audio/transcode';
export type { AudioDecoder, DecodedAudioLike, TranscodeResult } from './audio/transcode';
export { OpenAiCompatibleFileAdapter } from './adapters/openai-compatible-file';
export { AsrTranscriptionClient } from './transcription-client';
export type { AsrTranscriptionConfig } from './transcription-client';
export {
  BrowserSpeechAdapter,
  BrowserSpeechError,
  mapBrowserSpeechError,
} from './adapters/browser-native';
export type {
  BrowserSpeechAdapterOptions,
  BrowserSpeechAvailability,
  BrowserSpeechErrorCode,
  BrowserSpeechRecognition,
  BrowserSpeechRecognitionConstructor,
  BrowserSpeechResultEvent,
  BrowserSpeechSession,
  BrowserSpeechSessionHandlers,
} from './adapters/browser-native';
export { planVoiceInput } from './engine-selection';
export type { ResolveVoiceInputOptions, VoiceInputPlan } from './engine-selection';
export type {
  AsrAdapter,
  AsrAdapterFactory,
  AsrCapabilities,
  AsrFileInput,
  AsrResult,
  AsrStreamingHandlers,
  AsrStreamingSession,
} from './types';

/** 按 Provider 类型创建适配器；后续切片会补齐 deepseek / realtime / bridge。 */
export function createAsrAdapter(provider: AsrProviderConfig): AsrAdapter | null {
  if (provider.type === 'openai-compatible') {
    return new OpenAiCompatibleFileAdapter(provider);
  }
  if (provider.type === 'deepseek') {
    return new DeepSeekFileAdapter(provider);
  }
  if (provider.type === 'doubao') {
    return new DoubaoFileAdapter(provider);
  }
  if (provider.type === 'qwen') {
    return new QwenFileAdapter(provider);
  }
  return null;
}

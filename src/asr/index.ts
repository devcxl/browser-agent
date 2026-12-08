import type { AsrProviderConfig } from '@/shared/types/asr';
import { DeepSeekFileAdapter } from './adapters/deepseek-file';
import { OpenAiCompatibleFileAdapter } from './adapters/openai-compatible-file';
import type { AsrAdapter } from './types';

export { DeepSeekAsrError, DeepSeekFileAdapter } from './adapters/deepseek-file';
export type { DeepSeekAsrErrorCode } from './adapters/deepseek-file';
export { encodeWavPcm16 } from './audio/wav-encoder';
export { resampleLinear, transcodeToWav } from './audio/transcode';
export type { AudioDecoder, DecodedAudioLike, TranscodeResult } from './audio/transcode';
export { OpenAiCompatibleFileAdapter } from './adapters/openai-compatible-file';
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
  return null;
}

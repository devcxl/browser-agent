import type { AsrProviderConfig } from '@/shared/types/asr';
import { OpenAiCompatibleFileAdapter } from './adapters/openai-compatible-file';
import type { AsrAdapter } from './types';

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
  return null;
}

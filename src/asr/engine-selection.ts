import type { AsrSettings } from '@/shared/types/asr';
import type { BrowserSpeechAvailability } from './adapters/browser-native';

export type VoiceInputPlan =
  | { kind: 'browser'; processLocally: true }
  | { kind: 'browser-online'; processLocally: false }
  | { kind: 'provider'; providerId: string }
  | {
      kind: 'choice';
      reason: 'language-pack-required' | 'browser-unavailable';
      availability: BrowserSpeechAvailability;
      providerId?: string;
    }
  | { kind: 'none'; reason: 'unsupported' | 'no-provider' };

export interface ResolveVoiceInputOptions {
  settings: AsrSettings;
  /** 当前环境是否存在 SpeechRecognition 构造器 */
  supported: boolean;
  /** 本机语言包可用性（processLocally = true 的检测结果） */
  localAvailability: BrowserSpeechAvailability;
}

/**
 * 根据 ASR 设置与浏览器能力决定本次语音输入的去向。
 *
 * - 显式选择手动 Provider 时直接使用；
 * - 默认浏览器识别且本机语言包可用时，强制本机；
 * - 语言包缺失/浏览器不可用时返回 `choice`，由 UI 让用户显式选择安装、
 *   在线识别（需已记录同意）或手动 Provider；
 * - 只有用户此前明确同意在线识别时，才在语言包不可用时回退在线；
 *   其余情况绝不静默切换。
 */
export function planVoiceInput({
  settings,
  supported,
  localAvailability,
}: ResolveVoiceInputOptions): VoiceInputPlan {
  const providerId =
    settings.providers.find((provider) => provider.id === settings.providerId)?.id ??
    settings.providers[0]?.id;

  if (settings.defaultEngine === 'provider') {
    return providerId ? { kind: 'provider', providerId } : { kind: 'none', reason: 'no-provider' };
  }

  if (!supported || localAvailability === 'unavailable') {
    if (settings.browserOnlineConsent === true) {
      return { kind: 'browser-online', processLocally: false };
    }
    if (!supported) {
      return { kind: 'none', reason: 'unsupported' };
    }
    return {
      kind: 'choice',
      reason: 'browser-unavailable',
      availability: localAvailability,
      ...(providerId ? { providerId } : {}),
    };
  }

  if (localAvailability === 'available') {
    return { kind: 'browser', processLocally: true };
  }

  return {
    kind: 'choice',
    reason: 'language-pack-required',
    availability: localAvailability,
    ...(providerId ? { providerId } : {}),
  };
}

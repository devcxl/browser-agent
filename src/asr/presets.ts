import type { AsrProviderType } from '@/shared/types/asr';

/**
 * ASR Provider 预设。
 *
 * 预设只固定端点与模型等稳定字段；密钥/桥接地址仍由用户填写。
 * OpenAI-compatible 作为高级选项保留完整手填能力。
 */
export interface AsrPreset {
  id: string;
  /** 显示名称的 i18n key */
  nameKey: string;
  type: AsrProviderType;
  endpoint?: string;
  model?: string;
  /** 是否必须填写 API Key */
  requiresKey: boolean;
  /** 需要自托管 WebSocket 桥接 */
  bridge?: boolean;
  keyUrl?: string;
  docsUrl?: string;
  /** 额外说明的 i18n key */
  noteKey?: string;
}

export const ASR_PRESETS: AsrPreset[] = [
  {
    id: 'openai-realtime',
    nameKey: 'asr.presets.openaiRealtime',
    type: 'openai-realtime',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-live-transcribe',
    requiresKey: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs/guides/realtime',
  },
  {
    id: 'deepseek-file',
    nameKey: 'asr.presets.deepseek',
    type: 'deepseek',
    endpoint: 'https://api.deepseek.com/v1',
    requiresKey: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    docsUrl: 'https://api-docs.deepseek.com/',
  },
  {
    id: 'doubao-realtime',
    nameKey: 'asr.presets.doubao',
    type: 'doubao-realtime',
    requiresKey: false,
    bridge: true,
    keyUrl: 'https://console.volcengine.com/ark',
    noteKey: 'asr.bridgeWarning',
  },
  {
    id: 'qwen-realtime',
    nameKey: 'asr.presets.qwen',
    type: 'qwen-realtime',
    requiresKey: false,
    bridge: true,
    keyUrl: 'https://bailian.console.aliyun.com/',
    noteKey: 'asr.bridgeWarning',
  },
  {
    id: 'openai-compatible-file',
    nameKey: 'asr.presets.openaiCompatible',
    type: 'openai-compatible',
    requiresKey: false,
    noteKey: 'asr.presets.openaiCompatibleNote',
  },
];

export function findAsrPreset(id: string | undefined): AsrPreset | undefined {
  if (!id) return undefined;
  return ASR_PRESETS.find((preset) => preset.id === id);
}

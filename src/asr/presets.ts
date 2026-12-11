import type { AsrProviderType } from '@/shared/types/asr';
import {
  DOUBAO_ASR_ENDPOINT,
  DOUBAO_ASR_MODEL,
  QWEN_ASR_ENDPOINT,
  QWEN_ASR_MODEL,
} from '@/shared/asr-defaults';

/**
 * ASR Provider 预设。
 *
 * 豆包与通义千问都直连官方云端 API，不再需要用户自托管桥接。
 * 预设只固定端点与模型等稳定字段；密钥仍由用户填写。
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
    id: 'doubao-file',
    nameKey: 'asr.presets.doubao',
    type: 'doubao',
    endpoint: DOUBAO_ASR_ENDPOINT,
    model: DOUBAO_ASR_MODEL,
    requiresKey: true,
    keyUrl: 'https://console.volcengine.com/ark',
    docsUrl: 'https://www.volcengine.com/docs/82379',
    noteKey: 'asr.presets.doubaoNote',
  },
  {
    id: 'qwen-file',
    nameKey: 'asr.presets.qwen',
    type: 'qwen',
    endpoint: QWEN_ASR_ENDPOINT,
    model: QWEN_ASR_MODEL,
    requiresKey: true,
    keyUrl: 'https://bailian.console.aliyun.com/',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference',
    noteKey: 'asr.presets.qwenNote',
  },
  {
    id: 'openai-compatible-file',
    nameKey: 'asr.presets.openaiCompatible',
    type: 'openai-compatible',
    requiresKey: false,
    noteKey: 'asr.presets.openaiCompatibleNote',
  },
];

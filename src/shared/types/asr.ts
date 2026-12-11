/** 默认识别引擎：浏览器识别，或手动 ASR Provider */
export type AsrEngine = 'browser' | 'provider';

/** ASR Provider 的能力形态 */
export type AsrProviderKind = 'file' | 'streaming';

/** 具体适配器类型 */
export type AsrProviderType =
  'openai-compatible' | 'deepseek' | 'doubao' | 'qwen' | 'openai-realtime';

/** 独立于聊天 Provider 的 ASR 配置 */
export interface AsrProviderConfig {
  id: string;
  name: string;
  kind: AsrProviderKind;
  type: AsrProviderType;
  /** API base（含版本前缀，如 /v1） */
  endpoint?: string;
  apiKey?: string;
  model?: string;
  language?: string;
  timeoutMs?: number;
  /** 从聊天 Provider 的 sttModel 迁移时的来源 id */
  legacyProviderId?: string;
  /** 从旧的自托管桥接类型迁移而来，需要用户补填官方 API Key */
  legacyBridge?: true;
}

export interface AsrSettings {
  defaultEngine: AsrEngine;
  /** 手动模式下选中的 Provider id */
  providerId?: string;
  providers: AsrProviderConfig[];
  /** 用户是否同意浏览器在线识别（音频可能离开设备） */
  browserOnlineConsent?: boolean;
  /** 旧版 sttModel 迁移只执行一次；用户删除迁移结果后不再自动恢复 */
  legacyMigrated?: boolean;
}

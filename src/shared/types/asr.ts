/** 默认识别引擎：浏览器识别，或手动 ASR Provider */
export type AsrEngine = 'browser' | 'provider';

/** ASR Provider 的能力形态 */
export type AsrProviderKind = 'file' | 'streaming';

/** 具体适配器类型 */
export type AsrProviderType =
  'openai-compatible' | 'deepseek' | 'openai-realtime' | 'doubao-realtime' | 'qwen-realtime';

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
  /** 豆包/Qwen 等需要自托管桥接时的 WSS 地址 */
  bridgeUrl?: string;
  language?: string;
  timeoutMs?: number;
  /** 从聊天 Provider 的 sttModel 迁移时的来源 id */
  legacyProviderId?: string;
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

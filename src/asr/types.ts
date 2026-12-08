import type { AsrProviderConfig, AsrProviderKind } from '@/shared/types/asr';

/** 适配器能力：是否支持临时结果、是否支持持续音频输入。 */
export interface AsrCapabilities {
  interimResults: boolean;
  streaming: boolean;
}

export interface AsrFileInput {
  audio: Blob;
  signal?: AbortSignal;
  language?: string;
}

export interface AsrResult {
  text: string;
}

export interface AsrStreamingHandlers {
  onInterim?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (error: Error) => void;
  onEnd?: () => void;
}

export interface AsrStreamingSession {
  /** 追加单声道 PCM16 音频（WebSocket 流式 Provider）。 */
  sendAudio?(audio: ArrayBuffer | Uint8Array): void;
  /** 客户端判断句尾后提交缓冲区（Manual turn detection 的流式 Provider）。 */
  commit?(): void;
  /** 优雅结束并等待最终结果（WebSocket 流式 Provider）。 */
  finish?(): void;
  cancel(): void;
}

/**
 * ASR 适配器接口。
 * 三种形态通过能力字段与可选方法区分，不用单一「兼容」开关。
 */
export interface AsrAdapter {
  readonly providerId: string;
  readonly kind: AsrProviderKind;
  readonly capabilities: AsrCapabilities;
  transcribeFile?(input: AsrFileInput): Promise<AsrResult>;
  startStreaming?(handlers: AsrStreamingHandlers): Promise<AsrStreamingSession>;
}

/** 按 Provider 配置创建适配器；未实现的类型返回 null。 */
export type AsrAdapterFactory = (provider: AsrProviderConfig) => AsrAdapter | null;

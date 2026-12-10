/**
 * OpenAI 兼容 `/audio/transcriptions` 转写客户端。
 *
 * 只依赖 ASR 自己的配置（端点 / Key / 模型），不读取聊天 Provider，
 * 保证 LLM 与 ASR 配置边界独立。
 */

export interface AsrTranscriptionConfig {
  /** API base（含 `/v1` 等版本前缀） */
  endpoint?: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 120_000;

export class AsrTranscriptionClient {
  constructor(private readonly config: AsrTranscriptionConfig) {}

  private createTimeoutSignal(externalSignal?: AbortSignal): {
    signal: AbortSignal;
    clear: () => void;
  } {
    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), {
          once: true,
        });
      }
    }

    return {
      signal: controller.signal,
      clear: () => clearTimeout(timeoutId),
    };
  }

  async transcribe(audioBlob: Blob, externalSignal?: AbortSignal): Promise<string> {
    if (!this.config.model) {
      throw new Error('未配置 ASR 识别模型');
    }

    const { signal, clear } = this.createTimeoutSignal(externalSignal);
    try {
      const { transcribe } = await import('ai');
      const { createOpenAI } = await import('@ai-sdk/openai');

      const provider = createOpenAI({
        apiKey: this.config.apiKey ?? '',
        baseURL: this.config.endpoint,
        headers: this.config.extraHeaders,
      });

      const result = await transcribe({
        model: provider.transcription(this.config.model),
        audio: new Uint8Array(await audioBlob.arrayBuffer()),
        abortSignal: signal,
      });

      return result.text;
    } finally {
      clear();
    }
  }

  async checkHealth(): Promise<boolean> {
    try {
      const base = (this.config.endpoint ?? '').replace(/\/+$/, '');
      // endpoint 约定：base 已包含 /v1 之类的版本前缀，只追加资源路径。
      if (!base) return false;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10_000);
      const response = await fetch(`${base}/models`, {
        method: 'GET',
        headers: this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return response.ok;
    } catch {
      return false;
    }
  }
}

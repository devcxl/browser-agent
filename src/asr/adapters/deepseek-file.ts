import type { AsrProviderConfig } from '@/shared/types/asr';
import type { AsrAdapter, AsrFileInput, AsrResult } from '../types';
import { transcodeToWav, type TranscodeResult } from '../audio/transcode';

export const DEEPSEEK_DEFAULT_ENDPOINT = 'https://api.deepseek.com/v1';
export const DEEPSEEK_MAX_BYTES = 8 * 1024 * 1024;
export const DEEPSEEK_MAX_SECONDS = 120;

export type DeepSeekTranscode = (audio: Blob) => Promise<TranscodeResult>;

export type DeepSeekAsrErrorCode =
  | 'missing-key'
  | 'audio-too-large'
  | 'audio-too-long'
  | 'format'
  | 'upload-timeout'
  | 'rate-limit'
  | 'unavailable'
  | 'http'
  | 'invalid-response'
  | 'network';

export class DeepSeekAsrError extends Error {
  constructor(
    readonly code: DeepSeekAsrErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DeepSeekAsrError';
  }
}

function resolveEndpoint(provider: AsrProviderConfig): string {
  const raw = (provider.endpoint ?? DEEPSEEK_DEFAULT_ENDPOINT).trim().replace(/\/+$/, '');
  return raw.endsWith('/tools/asr') ? raw : `${raw}/tools/asr`;
}

function mapHttpError(status: number): DeepSeekAsrError {
  switch (status) {
    case 400:
      return new DeepSeekAsrError('format', '音频格式不受支持或缺少文件字段', status);
    case 408:
      return new DeepSeekAsrError('upload-timeout', '音频上传超时', status);
    case 413:
      return new DeepSeekAsrError('audio-too-large', '音频文件超过 8 MiB', status);
    case 429:
      return new DeepSeekAsrError('rate-limit', 'DeepSeek ASR 并发超限，请稍后重试', status);
    case 503:
    case 504:
      return new DeepSeekAsrError('unavailable', 'DeepSeek ASR 服务暂时不可用，请稍后重试', status);
    default:
      return new DeepSeekAsrError('http', `DeepSeek ASR 请求失败 (HTTP ${status})`, status);
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error ?? 'unknown');
}

/** DeepSeek `/v1/tools/asr` 文件转写适配器（非 OpenAI-compatible）。 */
export class DeepSeekFileAdapter implements AsrAdapter {
  readonly providerId: string;
  readonly kind = 'file';
  readonly capabilities = { interimResults: false, streaming: false };
  private readonly fetchImpl: typeof fetch;
  private readonly transcode: DeepSeekTranscode;

  constructor(
    private readonly provider: AsrProviderConfig,
    deps: { fetch?: typeof fetch; transcode?: DeepSeekTranscode } = {},
  ) {
    this.providerId = provider.id;
    // 保存并绑定全局 fetch：浏览器中把 fetch 当作实例方法调用会抛 Illegal invocation。
    this.fetchImpl = (deps.fetch ?? fetch).bind(globalThis);
    this.transcode = deps.transcode ?? ((audio) => transcodeToWav(audio));
  }

  async transcribeFile({ audio, signal }: AsrFileInput): Promise<AsrResult> {
    if (!this.provider.apiKey) {
      throw new DeepSeekAsrError('missing-key', '未配置 DeepSeek API Key');
    }

    let converted: TranscodeResult;
    try {
      converted = await this.transcode(audio);
    } catch (error) {
      throw error instanceof DeepSeekAsrError
        ? error
        : new DeepSeekAsrError('format', errorMessage(error));
    }

    if (converted.durationSeconds > DEEPSEEK_MAX_SECONDS) {
      throw new DeepSeekAsrError('audio-too-long', `音频时长超过 ${DEEPSEEK_MAX_SECONDS} 秒`);
    }
    if (converted.blob.size > DEEPSEEK_MAX_BYTES) {
      throw new DeepSeekAsrError('audio-too-large', '音频文件超过 8 MiB');
    }

    const form = new FormData();
    form.append('file', converted.blob, 'audio.wav');

    const controller = new AbortController();
    const timeoutMs = this.provider.timeoutMs ?? 120_000;
    const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
    }

    try {
      const response = await this.fetchImpl(resolveEndpoint(this.provider), {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.provider.apiKey}` },
        body: form,
        signal: controller.signal,
      });

      if (!response.ok) {
        throw mapHttpError(response.status);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new DeepSeekAsrError('invalid-response', 'DeepSeek ASR 响应不是合法 JSON');
      }
      const text = (payload as { text?: unknown } | null)?.text;
      if (typeof text !== 'string') {
        throw new DeepSeekAsrError('invalid-response', 'DeepSeek ASR 响应缺少 text');
      }
      return { text };
    } catch (error) {
      if (error instanceof DeepSeekAsrError) throw error;
      throw new DeepSeekAsrError('network', errorMessage(error));
    } finally {
      clearTimeout(timer);
    }
  }
}

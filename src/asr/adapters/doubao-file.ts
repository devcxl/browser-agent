import type { AsrProviderConfig } from '@/shared/types/asr';
import { DOUBAO_ASR_ENDPOINT, DOUBAO_ASR_MODEL } from '@/shared/asr-defaults';
import type { AsrAdapter, AsrFileInput, AsrResult } from '../types';
import { transcodeToWav, type TranscodeResult } from '../audio/transcode';

export const DOUBAO_MAX_BYTES = 25 * 1024 * 1024;

export type DoubaoAsrErrorCode =
  | 'missing-key'
  | 'audio-too-large'
  | 'format'
  | 'unauthorized'
  | 'rate-limit'
  | 'unavailable'
  | 'upload-timeout'
  | 'http'
  | 'invalid-response'
  | 'network'
  | 'canceled';

export class DoubaoAsrError extends Error {
  constructor(
    readonly code: DoubaoAsrErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DoubaoAsrError';
  }
}

function resolveEndpoint(provider: AsrProviderConfig): string {
  const raw = (provider.endpoint ?? DOUBAO_ASR_ENDPOINT).trim().replace(/\/+$/, '');
  return raw.endsWith('/audio/transcriptions') ? raw : `${raw}/audio/transcriptions`;
}

function mapHttpError(status: number): DoubaoAsrError {
  switch (status) {
    case 400:
    case 415:
    case 422:
      return new DoubaoAsrError('format', '音频格式或请求参数不受支持', status);
    case 401:
    case 403:
      return new DoubaoAsrError('unauthorized', '火山方舟 API Key 无效或无权使用该模型', status);
    case 408:
      return new DoubaoAsrError('upload-timeout', '音频上传超时', status);
    case 413:
      return new DoubaoAsrError('audio-too-large', '音频文件超过大小限制', status);
    case 429:
      return new DoubaoAsrError('rate-limit', '豆包语音识别并发超限，请稍后重试', status);
    case 503:
    case 504:
      return new DoubaoAsrError('unavailable', '豆包语音识别服务暂时不可用', status);
    default:
      return new DoubaoAsrError('http', `豆包语音识别请求失败 (HTTP ${status})`, status);
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error ?? 'unknown');
}

interface DoubaoTranscriptionResponse {
  text?: unknown;
  error?: { message?: unknown };
}

/**
 * 豆包 Seed-ASR 官方直连适配器。
 *
 * 走火山方舟 OpenAI 兼容 `POST /api/v3/audio/transcriptions`（multipart），
 * 与旧的自托管 WebSocket 桥接无关；密钥只发往方舟。
 */
export class DoubaoFileAdapter implements AsrAdapter {
  readonly providerId: string;
  readonly kind = 'file';
  readonly capabilities = { interimResults: false, streaming: false };
  private readonly fetchImpl: typeof fetch;
  private readonly transcode: (audio: Blob) => Promise<TranscodeResult>;

  constructor(
    private readonly provider: AsrProviderConfig,
    deps: { fetch?: typeof fetch; transcode?: (audio: Blob) => Promise<TranscodeResult> } = {},
  ) {
    this.providerId = provider.id;
    // 保存并绑定全局 fetch：浏览器中把 fetch 当作实例方法调用会抛 Illegal invocation。
    this.fetchImpl = (deps.fetch ?? fetch).bind(globalThis);
    this.transcode = deps.transcode ?? ((audio) => transcodeToWav(audio));
  }

  async transcribeFile({ audio, signal }: AsrFileInput): Promise<AsrResult> {
    if (!this.provider.apiKey) {
      throw new DoubaoAsrError('missing-key', '未配置火山方舟 API Key');
    }

    let converted: TranscodeResult;
    try {
      converted = await this.transcode(audio);
    } catch (error) {
      throw error instanceof DoubaoAsrError
        ? error
        : new DoubaoAsrError('format', errorMessage(error));
    }

    if (converted.blob.size > DOUBAO_MAX_BYTES) {
      throw new DoubaoAsrError('audio-too-large', '音频文件超过大小限制');
    }

    const form = new FormData();
    form.append('file', converted.blob, 'audio.wav');
    form.append('model', this.provider.model ?? DOUBAO_ASR_MODEL);

    const controller = new AbortController();
    const timeoutMs = this.provider.timeoutMs ?? 120_000;
    const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
    }

    let response: Response;
    try {
      response = await this.fetchImpl(resolveEndpoint(this.provider), {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.provider.apiKey}` },
        body: form,
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new DoubaoAsrError('canceled', '豆包语音识别已取消');
      }
      if (controller.signal.aborted) {
        throw new DoubaoAsrError('upload-timeout', '豆包语音识别请求超时');
      }
      throw new DoubaoAsrError('network', errorMessage(error));
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw mapHttpError(response.status);
    }

    const payload = (await response.json().catch(() => null)) as DoubaoTranscriptionResponse | null;
    if (!payload || typeof payload.text !== 'string') {
      throw new DoubaoAsrError('invalid-response', '豆包语音识别返回了无效响应');
    }
    return { text: payload.text };
  }
}

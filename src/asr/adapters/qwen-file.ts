import type { AsrProviderConfig } from '@/shared/types/asr';
import { QWEN_ASR_ENDPOINT, QWEN_ASR_MODEL } from '@/shared/asr-defaults';
import type { AsrAdapter, AsrFileInput, AsrResult } from '../types';
import { transcodeToWav, type TranscodeResult } from '../audio/transcode';

export const QWEN_ASR_MAX_BYTES = 10 * 1024 * 1024;
export const QWEN_ASR_MAX_SECONDS = 300;
/** Base64 后仍受 10 MB 输入上限约束。 */
export const QWEN_ASR_MAX_BASE64_CHARS = 10 * 1024 * 1024;

export type QwenAsrErrorCode =
  | 'missing-key'
  | 'audio-too-large'
  | 'audio-too-long'
  | 'format'
  | 'unauthorized'
  | 'rate-limit'
  | 'unavailable'
  | 'upload-timeout'
  | 'http'
  | 'invalid-response'
  | 'network'
  | 'canceled';

export class QwenAsrError extends Error {
  constructor(
    readonly code: QwenAsrErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'QwenAsrError';
  }
}

const QWEN_LANGUAGE_CODES = new Set([
  'zh',
  'yue',
  'en',
  'ja',
  'de',
  'ko',
  'ru',
  'fr',
  'pt',
  'ar',
  'it',
  'es',
  'hi',
  'id',
  'th',
  'tr',
  'uk',
  'vi',
  'cs',
  'da',
  'fil',
  'fi',
  'is',
  'ms',
  'no',
  'pl',
  'sv',
]);

/** Qwen 接收 ISO-639-1 主语言码；把 `zh-CN` 归一为 `zh`。 */
export function normalizeQwenLanguage(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  return primary && QWEN_LANGUAGE_CODES.has(primary) ? primary : undefined;
}

function resolveEndpoint(provider: AsrProviderConfig): string {
  const raw = (provider.endpoint ?? QWEN_ASR_ENDPOINT).trim().replace(/\/+$/, '');
  return raw.endsWith('/chat/completions') ? raw : `${raw}/chat/completions`;
}

function mapHttpError(status: number): QwenAsrError {
  switch (status) {
    case 400:
    case 415:
    case 422:
      return new QwenAsrError('format', '音频格式或请求参数不受支持', status);
    case 401:
    case 403:
      return new QwenAsrError('unauthorized', '百炼 API Key 无效或无权使用该模型', status);
    case 408:
      return new QwenAsrError('upload-timeout', '音频上传超时', status);
    case 413:
      return new QwenAsrError('audio-too-large', '音频文件超过大小限制', status);
    case 429:
      return new QwenAsrError('rate-limit', '通义千问语音识别并发超限，请稍后重试', status);
    case 503:
    case 504:
      return new QwenAsrError('unavailable', '通义千问语音识别服务暂时不可用', status);
    default:
      return new QwenAsrError('http', `通义千问语音识别请求失败 (HTTP ${status})`, status);
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error ?? 'unknown');
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

interface QwenResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
  error?: { message?: unknown };
}

/**
 * 通义千问 Qwen3-ASR-Flash 官方直连适配器。
 *
 * 百炼 OpenAI 兼容模式没有 `/audio/transcriptions`，官方 ASR 走
 * `POST /compatible-mode/v1/chat/completions`，音频以 Base64 Data URI 传入。
 */
export class QwenFileAdapter implements AsrAdapter {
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
      throw new QwenAsrError('missing-key', '未配置百炼 API Key');
    }

    let converted: TranscodeResult;
    try {
      converted = await this.transcode(audio);
    } catch (error) {
      throw error instanceof QwenAsrError ? error : new QwenAsrError('format', errorMessage(error));
    }

    if (converted.durationSeconds > QWEN_ASR_MAX_SECONDS) {
      throw new QwenAsrError('audio-too-long', `音频时长超过 ${QWEN_ASR_MAX_SECONDS} 秒`);
    }
    if (converted.blob.size > QWEN_ASR_MAX_BYTES) {
      throw new QwenAsrError('audio-too-large', '音频文件超过 10 MiB');
    }

    const base64 = encodeBase64(new Uint8Array(await converted.blob.arrayBuffer()));
    if (base64.length > QWEN_ASR_MAX_BASE64_CHARS) {
      throw new QwenAsrError('audio-too-large', '音频 Base64 后超过 10 MiB');
    }
    const language = normalizeQwenLanguage(this.provider.language);
    const body = {
      model: this.provider.model ?? QWEN_ASR_MODEL,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'input_audio',
              input_audio: { data: `data:audio/wav;base64,${base64}` },
            },
          ],
        },
      ],
      stream: false,
      ...(language ? { asr_options: { language } } : {}),
    };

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
        headers: {
          Authorization: `Bearer ${this.provider.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new QwenAsrError('canceled', '通义千问语音识别已取消');
      }
      if (controller.signal.aborted) {
        throw new QwenAsrError('upload-timeout', '通义千问语音识别请求超时');
      }
      throw new QwenAsrError('network', errorMessage(error));
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw mapHttpError(response.status);
    }

    const payload = (await response.json().catch(() => null)) as QwenResponse | null;
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new QwenAsrError('invalid-response', '通义千问语音识别返回了无效响应');
    }
    return { text: content };
  }
}

import {
  TOOL_CATEGORY_DESCRIPTIONS,
} from '@/shared/tool-categories';
import type { ToolCategory } from '@/shared/types/tool';
import type { TabClassificationFailureReason } from '@/shared/types/tab-classification';
import { logger } from '@/shared/logger';

export const JEV_API_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const JEV_MODEL = 'jev-1.13.0';
export const JEV_REQUEST_TIMEOUT_MS = 5_000;
export const JEV_POSITIVE_THRESHOLD = 0.8;
export const JEV_NEGATIVE_THRESHOLD = 0.2;
/** 单请求有限重试的初始退避（规格要求 0.5–5s）。 */
export const JEV_RETRY_BASE_DELAY_MS = 500;
export const JEV_RETRY_MAX_DELAY_MS = 5_000;

const TOOL_CATEGORIES = Object.keys(TOOL_CATEGORY_DESCRIPTIONS) as ToolCategory[];

const JEV_QUESTIONS = Object.fromEntries(
  TOOL_CATEGORIES.map((category) => [category, {
    type: 'noul',
    instructions: `Does the request require the ${category} tool category?`,
    criteria: {
      true: TOOL_CATEGORY_DESCRIPTIONS[category],
      false: `The request can be handled without ${TOOL_CATEGORY_DESCRIPTIONS[category]}.`,
    },
  }]),
) as Record<ToolCategory, JevNoulQuestion>;

export interface JevNoulQuestion {
  type: 'noul';
  instructions: string;
  criteria: { true: string; false: string };
}

export interface JevDecision {
  model: string;
  probabilities: Record<ToolCategory, number>;
}

/** 通用 Noul 问题集合的分类结果：键为问题名，值为 0–1 概率。 */
export interface JevClassification {
  model: string;
  probabilities: Record<string, number>;
}

export interface JevClassifyOptions {
  signal?: AbortSignal;
  /**
   * 单请求失败后的最多重试次数；仅 429/529/5xx/网络错误会重试。
   * 缺省 0（保持现有工具路由 classify 不重试的行为）。
   */
  maxRetries?: number;
}

export type JevFailureReason = TabClassificationFailureReason;

export class JevApiError extends Error {
  constructor(
    readonly reason: JevFailureReason,
    readonly status?: number,
  ) {
    super(`Jev request failed: ${reason}`);
    this.name = 'JevApiError';
  }
}

interface RequestAbortControl {
  signal: AbortSignal;
  timedOut: () => boolean;
  dispose: () => void;
}

export class JevApiClient {
  constructor(
    private readonly fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
    private readonly timeoutMs = JEV_REQUEST_TIMEOUT_MS,
  ) {}

  /** 固定工具类别路由（22 个类别）；请求与解析行为保持不变，不重试。 */
  async classify(state: string, apiKey: string, signal?: AbortSignal): Promise<JevDecision> {
    const decision = await this.classifyWithQuestions(state, JEV_QUESTIONS, apiKey, { signal });
    return {
      model: decision.model,
      probabilities: decision.probabilities as Record<ToolCategory, number>,
    };
  }

  /**
   * 通用 Noul 分类：对任意问题集合逐个求概率。
   * state + questions → 概率表；响应必须严格匹配问题集合。
   */
  async classifyWithQuestions(
    state: string,
    questions: Record<string, JevNoulQuestion>,
    apiKey: string,
    options: JevClassifyOptions = {},
  ): Promise<JevClassification> {
    const startedAt = performance.now();
    const questionNames = Object.keys(questions);
    const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 0));

    for (let attempt = 0; ; attempt += 1) {
      const abortControl = createRequestAbortControl(options.signal, this.timeoutMs);
      try {
        if (!apiKey.trim()) throw new JevApiError('configuration');

        const response = await this.fetchRequest(JEV_API_ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ model: JEV_MODEL, state, questions }),
          signal: abortControl.signal,
          redirect: 'error',
          credentials: 'omit',
        });

        if (!response.ok) throw new JevApiError('http', response.status);

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new JevApiError('invalid_response');
        }

        const decision = parseJevClassification(payload, questionNames);
        logger.debug('[JevApiClient] decision complete', {
          outcome: 'success',
          model: decision.model,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
        return decision;
      } catch (error) {
        const reason = getFailureReason(error, abortControl);
        const jevError = error instanceof JevApiError ? error : new JevApiError(reason);
        if (
          attempt < maxRetries
          && isRetryableFailure(jevError)
          && !options.signal?.aborted
        ) {
          const delayMs = Math.min(
            JEV_RETRY_MAX_DELAY_MS,
            JEV_RETRY_BASE_DELAY_MS * 2 ** attempt,
          );
          try {
            await delayWithAbort(delayMs, options.signal);
          } catch {
            logger.warn('[JevApiClient] decision failed', {
              outcome: 'cancelled',
              elapsedMs: Math.round(performance.now() - startedAt),
            });
            throw new JevApiError('cancelled');
          }
          continue;
        }
        logger.warn('[JevApiClient] decision failed', {
          outcome: jevError.reason,
          elapsedMs: Math.round(performance.now() - startedAt),
        });
        throw jevError;
      } finally {
        abortControl.dispose();
      }
    }
  }
}

/** 429/529/5xx 与网络错误可重试；402、配置错误、超时、无效响应、取消不重试。 */
function isRetryableFailure(error: JevApiError): boolean {
  if (error.reason === 'network') return true;
  if (error.reason !== 'http') return false;
  const status = error.status;
  if (status === undefined) return false;
  return status === 429 || status === 529 || (status >= 500 && status <= 599);
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new JevApiError('cancelled'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new JevApiError('cancelled'));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createRequestAbortControl(signal: AbortSignal | undefined, timeoutMs: number): RequestAbortControl {
  const controller = new AbortController();
  let timeoutElapsed = false;
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });

  const timeoutId = setTimeout(() => {
    timeoutElapsed = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    timedOut: () => timeoutElapsed,
    dispose: () => {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', abortFromCaller);
    },
  };
}

function getFailureReason(error: unknown, abortControl: RequestAbortControl): JevFailureReason {
  if (abortControl.timedOut()) return 'timeout';
  if (abortControl.signal.aborted) return 'cancelled';
  if (error instanceof JevApiError) return error.reason;
  return 'network';
}

function parseJevClassification(value: unknown, expectedNames: string[]): JevClassification {
  if (!isRecord(value) || value.model !== JEV_MODEL) {
    throw new JevApiError('invalid_response');
  }
  const answers = value.answers;
  if (!isRecord(answers)) throw new JevApiError('invalid_response');

  const expected = new Set(expectedNames);
  const answerNames = Object.keys(answers);
  if (
    answerNames.length !== expected.size
    || !expectedNames.every((name) => Object.hasOwn(answers, name))
    || answerNames.some((name) => !expected.has(name))
  ) {
    throw new JevApiError('invalid_response');
  }

  const probabilities: Record<string, number> = {};
  for (const name of expectedNames) {
    const answer = answers[name];
    if (!isRecord(answer) || answer.type !== 'noul' || !isProbability(answer.noul)) {
      throw new JevApiError('invalid_response');
    }
    probabilities[name] = answer.noul;
  }

  return { model: JEV_MODEL, probabilities };
}

function isProbability(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

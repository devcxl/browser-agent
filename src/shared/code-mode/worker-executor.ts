import {
  MAX_CODE_MODE_TOOL_CALLS,
  createCodeModeFailure,
  type CodeModeExecutionRequest,
  type CodeModeExecutionResult,
  type CodeModeExecutor,
  type CodeModeHostToWorkerMessage,
  type CodeModeToolCallSummary,
  type CodeModeWorkerRequest,
  type CodeModeWorkerToHostMessage,
} from './types';
import { validateCodeModeWorkerRequest } from './validation';

const DEFAULT_HARD_TIMEOUT_GRACE_MS = 250;

export interface CodeModeWorkerExecutorOptions {
  /** 可注入的 Worker 工厂（测试用）；默认创建打包后的 Code Mode Worker。 */
  createWorker?: () => Worker;
  /** QuickJS 中断回调超时后，主线程 terminate 兜底的额外宽限毫秒数。 */
  hardTimeoutGraceMs?: number;
}

function defaultCreateWorker(): Worker {
  return new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'quickjs-code-mode-worker',
  });
}

function serializeBridgeResult(result: unknown): string {
  try {
    return JSON.stringify(result ?? null);
  } catch {
    return JSON.stringify({
      ok: false,
      code: 'tool-error',
      error: '工具结果无法序列化',
    });
  }
}

/**
 * 生产实现：每次执行创建一个打包的 Web Worker，在 Worker 内加载 QuickJS asyncify WASM；
 * 主线程处理 `host-call` 桥接调用与硬超时/取消兜底。
 * Worker/WASM 不可用或初始化失败时 fail closed，返回结构化 unsupported。
 */
export class CodeModeWorkerExecutor implements CodeModeExecutor {
  private readonly customCreateWorker?: () => Worker;
  private readonly hardTimeoutGraceMs: number;

  constructor(options: CodeModeWorkerExecutorOptions = {}) {
    this.customCreateWorker = options.createWorker;
    this.hardTimeoutGraceMs = options.hardTimeoutGraceMs ?? DEFAULT_HARD_TIMEOUT_GRACE_MS;
  }

  execute(input: CodeModeExecutionRequest): Promise<CodeModeExecutionResult> {
    const startedAt = Date.now();
    const validation = validateCodeModeWorkerRequest({
      source: input?.source,
      timeoutMs: input?.timeoutMs,
      toolNames: input?.toolNames,
    });
    if (!validation.ok) {
      return Promise.resolve(
        createCodeModeFailure('invalid-script', validation.message, Date.now() - startedAt),
      );
    }
    if (typeof input.callTool !== 'function') {
      return Promise.resolve(
        createCodeModeFailure('invalid-script', 'callTool 必须是函数', Date.now() - startedAt),
      );
    }
    const request = validation.request;

    if (typeof WebAssembly === 'undefined') {
      return Promise.resolve(
        createCodeModeFailure(
          'unsupported',
          '当前环境不支持 WebAssembly，无法执行脚本',
          Date.now() - startedAt,
        ),
      );
    }
    if (!this.hasWorkerSupport()) {
      return Promise.resolve(
        createCodeModeFailure(
          'unsupported',
          '当前环境不支持 Web Worker，无法执行脚本',
          Date.now() - startedAt,
        ),
      );
    }
    const signal = input.signal;
    if (signal?.aborted) {
      return Promise.resolve(
        createCodeModeFailure('aborted', '脚本执行已取消', Date.now() - startedAt),
      );
    }

    let worker: Worker;
    try {
      worker = this.customCreateWorker ? this.customCreateWorker() : defaultCreateWorker();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Promise.resolve(
        createCodeModeFailure(
          'unsupported',
          `无法创建脚本执行 Worker：${message}`,
          Date.now() - startedAt,
        ),
      );
    }

    return new Promise<CodeModeExecutionResult>((resolve) => {
      let settled = false;
      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      let hostCallCount = 0;
      const toolCalls: CodeModeToolCallSummary[] = [];

      const cleanup = () => {
        clearTimeout(hardTimer);
        signal?.removeEventListener('abort', onAbort);
        try {
          worker.terminate();
        } catch {
          // ignore terminate failure
        }
      };

      const finish = (result: CodeModeExecutionResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ...result, toolCalls: result.toolCalls?.length ? result.toolCalls : toolCalls });
      };

      const onAbort = () => {
        finish(
          createCodeModeFailure(
            'aborted',
            '脚本执行已取消',
            Math.max(0, Date.now() - startedAt),
            toolCalls,
          ),
        );
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const postHostResult = (callId: number, payload: string) => {
        if (settled) return;
        try {
          worker.postMessage({
            type: 'host-result',
            callId,
            payload,
          } satisfies CodeModeHostToWorkerMessage);
        } catch {
          // Worker 已关闭时忽略
        }
      };

      const handleHostCall = async (name: string, argsJson: string, callId: number) => {
        if (hostCallCount >= MAX_CODE_MODE_TOOL_CALLS) {
          postHostResult(
            callId,
            JSON.stringify({
              ok: false,
              code: 'limit',
              error: `工具调用次数超过上限 ${MAX_CODE_MODE_TOOL_CALLS}`,
            }),
          );
          return;
        }
        hostCallCount += 1;
        const callStarted = Date.now();
        let args: unknown;
        try {
          args = JSON.parse(argsJson);
        } catch {
          postHostResult(
            callId,
            JSON.stringify({ ok: false, code: 'invalid-params', error: '工具参数不是合法 JSON' }),
          );
          toolCalls.push({ name, ok: false, elapsedMs: Math.max(0, Date.now() - callStarted) });
          return;
        }
        let bridgeResult: unknown;
        try {
          bridgeResult = await input.callTool(name, args);
        } catch (error) {
          bridgeResult = {
            ok: false,
            code: 'tool-error',
            error: error instanceof Error ? error.message : String(error),
          };
        }
        const ok =
          !!bridgeResult &&
          typeof bridgeResult === 'object' &&
          (bridgeResult as { ok?: unknown }).ok === true;
        toolCalls.push({ name, ok, elapsedMs: Math.max(0, Date.now() - callStarted) });
        postHostResult(callId, serializeBridgeResult(bridgeResult));
      };

      worker.onmessage = (event: MessageEvent<CodeModeWorkerToHostMessage>) => {
        const data = event.data;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'host-call') {
          void handleHostCall(data.name, data.argsJson, data.callId);
          return;
        }
        if (data.type === 'result' && data.result) {
          finish(data.result);
        }
      };
      worker.onerror = (event: ErrorEvent) => {
        const message = event?.message || 'Worker 执行异常';
        finish(
          createCodeModeFailure(
            'runtime',
            `脚本执行器 Worker 异常：${message}`,
            Math.max(0, Date.now() - startedAt),
            toolCalls,
          ),
        );
      };
      worker.onmessageerror = () => {
        finish(
          createCodeModeFailure(
            'runtime',
            '脚本执行器 Worker 消息无法解析',
            Math.max(0, Date.now() - startedAt),
            toolCalls,
          ),
        );
      };

      hardTimer = setTimeout(() => {
        finish(
          createCodeModeFailure(
            'timeout',
            `脚本执行超时（${request.timeoutMs}ms）`,
            Math.max(0, Date.now() - startedAt),
            toolCalls,
          ),
        );
      }, request.timeoutMs + this.hardTimeoutGraceMs);

      try {
        worker.postMessage({
          type: 'run',
          request: {
            source: request.source,
            timeoutMs: request.timeoutMs,
            toolNames: request.toolNames,
          } satisfies CodeModeWorkerRequest,
        } satisfies CodeModeHostToWorkerMessage);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        finish(
          createCodeModeFailure(
            'unsupported',
            `无法启动脚本执行 Worker：${message}`,
            Math.max(0, Date.now() - startedAt),
          ),
        );
      }
    });
  }

  private hasWorkerSupport(): boolean {
    return this.customCreateWorker !== undefined || typeof Worker !== 'undefined';
  }
}

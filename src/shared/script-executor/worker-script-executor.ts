import {
  createScriptFailure,
  type ScriptExecutionRequest,
  type ScriptExecutionResult,
  type ScriptExecutor,
  type WorkerResultMessage,
  type WorkerRunMessage,
  type WorkerScriptRequest,
} from './types';
import { validateScriptRequest } from './validation';

const DEFAULT_HARD_TIMEOUT_GRACE_MS = 250;

export interface QuickJsWorkerExecutorOptions {
  /** 可注入的 Worker 工厂（测试用）；默认创建打包后的 QuickJS Worker。 */
  createWorker?: () => Worker;
  /** QuickJS 中断回调超时后，主线程 terminate 兜底的额外宽限毫秒数。 */
  hardTimeoutGraceMs?: number;
}

function defaultCreateWorker(): Worker {
  return new Worker(new URL('./quickjs-worker.ts', import.meta.url), {
    type: 'module',
    name: 'quickjs-script-executor',
  });
}

function toWorkerRequest(request: ScriptExecutionRequest): WorkerScriptRequest {
  return {
    source: request.source,
    path: request.path,
    args: request.args,
    stdin: request.stdin,
    timeoutMs: request.timeoutMs,
  };
}

/**
 * 生产实现：每次执行创建一个打包的 Web Worker，在 Worker 内加载 QuickJS WASM；
 * 主线程用 postMessage 通信，并用 terminate() 做硬超时/取消兜底。
 * Worker/WASM 不可用或初始化失败时 fail closed，返回结构化 unsupported。
 */
export class QuickJsWorkerExecutor implements ScriptExecutor {
  private readonly customCreateWorker?: () => Worker;
  private readonly hardTimeoutGraceMs: number;

  constructor(options: QuickJsWorkerExecutorOptions = {}) {
    this.customCreateWorker = options.createWorker;
    this.hardTimeoutGraceMs = options.hardTimeoutGraceMs ?? DEFAULT_HARD_TIMEOUT_GRACE_MS;
  }

  execute(input: ScriptExecutionRequest): Promise<ScriptExecutionResult> {
    const startedAt = Date.now();
    const validation = validateScriptRequest(input);
    if (!validation.ok) {
      return Promise.resolve({
        ...validation.result,
        elapsedMs: Math.max(0, Date.now() - startedAt),
      });
    }
    const request = validation.request;

    if (typeof WebAssembly === 'undefined') {
      return Promise.resolve(
        createScriptFailure('unsupported', '当前环境不支持 WebAssembly，无法执行脚本'),
      );
    }
    if (!this.hasWorkerSupport()) {
      return Promise.resolve(
        createScriptFailure('unsupported', '当前环境不支持 Web Worker，无法执行脚本'),
      );
    }
    if (request.signal?.aborted) {
      return Promise.resolve(
        createScriptFailure('timeout', '脚本执行已取消', Math.max(0, Date.now() - startedAt)),
      );
    }

    let worker: Worker;
    try {
      worker = this.customCreateWorker ? this.customCreateWorker() : defaultCreateWorker();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Promise.resolve(
        createScriptFailure('unsupported', `无法创建脚本执行 Worker：${message}`),
      );
    }

    return new Promise<ScriptExecutionResult>((resolve) => {
      let settled = false;
      let hardTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        clearTimeout(hardTimer);
        request.signal?.removeEventListener('abort', onAbort);
        try {
          worker.terminate();
        } catch {
          // ignore terminate failure
        }
      };

      const finish = (result: ScriptExecutionResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const onAbort = () => {
        finish(
          createScriptFailure('timeout', '脚本执行已取消', Math.max(0, Date.now() - startedAt)),
        );
      };

      worker.onmessage = (event: MessageEvent<WorkerResultMessage>) => {
        const data = event.data;
        if (!data || data.type !== 'result' || !data.result) return;
        finish(data.result);
      };
      worker.onerror = (event: ErrorEvent) => {
        const detail = event?.message ? `：${event.message}` : '';
        finish(
          createScriptFailure(
            'unsupported',
            `脚本执行 Worker 加载或运行失败${detail}`,
            Math.max(0, Date.now() - startedAt),
          ),
        );
      };
      worker.onmessageerror = () => {
        finish(
          createScriptFailure(
            'unsupported',
            '脚本执行 Worker 消息无法反序列化',
            Math.max(0, Date.now() - startedAt),
          ),
        );
      };

      request.signal?.addEventListener('abort', onAbort, { once: true });
      hardTimer = setTimeout(() => {
        finish(
          createScriptFailure(
            'timeout',
            `脚本执行超时（${request.timeoutMs}ms）`,
            Math.max(0, Date.now() - startedAt),
          ),
        );
      }, request.timeoutMs + this.hardTimeoutGraceMs);

      try {
        const message: WorkerRunMessage = {
          type: 'run',
          request: toWorkerRequest(request),
        };
        worker.postMessage(message);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        finish(createScriptFailure('unsupported', `无法向脚本执行 Worker 发送消息：${message}`));
      }
    });
  }

  private hasWorkerSupport(): boolean {
    return this.customCreateWorker !== undefined || typeof Worker !== 'undefined';
  }
}

/** 创建默认的 QuickJS Worker 执行器。 */
export function createScriptExecutor(): ScriptExecutor {
  return new QuickJsWorkerExecutor();
}

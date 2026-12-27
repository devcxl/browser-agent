import {
  CODE_MODE_RUNNER_PAGE,
  CODE_MODE_RUNNER_PORT,
  MAX_CODE_MODE_TOOL_CALLS,
  createCodeModeFailure,
  type CodeModeExecutionRequest,
  type CodeModeExecutionResult,
  type CodeModeExecutor,
  type CodeModeHostToRunnerMessage,
  type CodeModeRunnerPortLike,
  type CodeModeRunnerToHostMessage,
  type CodeModeToolCallSummary,
} from './types';
import { validateCodeModeWorkerRequest } from './validation';
import { CodeModeWorkerExecutor } from './worker-executor';

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_HARD_TIMEOUT_GRACE_MS = 250;
const OFFSCREEN_JUSTIFICATION = '在扩展页面中运行 Code Mode 的受限 QuickJS Web Worker';

export interface CodeModeOffscreenApi {
  createDocument(params: { url: string; reasons: string[]; justification: string }): Promise<void>;
  hasDocument?(): Promise<boolean>;
  closeDocument?(): Promise<void>;
}

export interface CodeModeOffscreenChromeLike {
  runtime: {
    id?: string;
    getURL(path: string): string;
    onConnect: {
      addListener(listener: (port: CodeModeRunnerPortLike) => void): void;
      removeListener(listener: (port: CodeModeRunnerPortLike) => void): void;
    };
  };
  offscreen?: CodeModeOffscreenApi;
}

export interface CodeModeOffscreenExecutorOptions {
  chrome?: CodeModeOffscreenChromeLike;
  connectTimeoutMs?: number;
  hardTimeoutGraceMs?: number;
}

interface PendingExecution {
  requestId: string;
  callTool: CodeModeExecutionRequest['callTool'];
  finish: (result: CodeModeExecutionResult) => void;
  toolCalls: CodeModeToolCallSummary[];
  hostCallCount: number;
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

function getGlobalChrome(): CodeModeOffscreenChromeLike | undefined {
  return (globalThis as { chrome?: unknown }).chrome as CodeModeOffscreenChromeLike | undefined;
}

let requestSequence = 0;

function createRequestId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  requestSequence += 1;
  return `code-mode-${Date.now()}-${requestSequence}`;
}

/**
 * Chrome MV3 后台 Service Worker 没有 Web Worker，且受 CSP/隔离要求限制，
 * 不能把 QuickJS 放到后台主线程执行。本执行器把执行请求转发给 Chrome
 * offscreen document（`code-mode-runner.html`）中的 Worker：
 * - 后台保留 `callTool` 与超时/中止控制，桥接每次工具调用；
 * - offscreen 页只负责运行受限 Worker，不持有工具执行权限；
 * - offscreen 不可用或连接失败时 fail closed 返回结构化 unsupported。
 */
export class CodeModeOffscreenExecutor implements CodeModeExecutor {
  private readonly chrome: CodeModeOffscreenChromeLike | undefined;
  private readonly connectTimeoutMs: number;
  private readonly hardTimeoutGraceMs: number;
  private readonly onConnect: (port: CodeModeRunnerPortLike) => void;
  private port: CodeModeRunnerPortLike | null = null;
  private connecting: Promise<CodeModeRunnerPortLike> | null = null;
  private readonly pending = new Map<string, PendingExecution>();
  private readonly portWaiters: Array<{
    resolve: (port: CodeModeRunnerPortLike) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(options: CodeModeOffscreenExecutorOptions = {}) {
    this.chrome = options.chrome ?? getGlobalChrome();
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.hardTimeoutGraceMs = options.hardTimeoutGraceMs ?? DEFAULT_HARD_TIMEOUT_GRACE_MS;
    this.onConnect = (port) => {
      if (!this.isRunnerPort(port)) {
        try {
          port.disconnect();
        } catch {
          // ignore
        }
        return;
      }
      this.attachPort(port);
    };
    this.chrome?.runtime.onConnect.addListener(this.onConnect);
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
    if (input.signal?.aborted) {
      return Promise.resolve(
        createCodeModeFailure('aborted', '脚本执行已取消', Date.now() - startedAt),
      );
    }
    if (!this.chrome?.offscreen || typeof this.chrome.offscreen.createDocument !== 'function') {
      return Promise.resolve(
        createCodeModeFailure(
          'unsupported',
          '当前环境不支持 offscreen 文档，无法执行脚本',
          Date.now() - startedAt,
        ),
      );
    }

    const request = validation.request;
    const requestId = createRequestId();
    return new Promise<CodeModeExecutionResult>((resolve) => {
      let settled = false;
      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      const signal = input.signal;
      const toolCalls: CodeModeToolCallSummary[] = [];

      const cleanup = () => {
        if (hardTimer !== undefined) clearTimeout(hardTimer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(requestId);
      };

      const finish = (result: CodeModeExecutionResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const sendCancel = () => {
        try {
          this.port?.postMessage({
            type: 'cancel',
            requestId,
          } satisfies CodeModeHostToRunnerMessage);
        } catch {
          // 端口断开时忽略，结果由连接清理/超时兜底
        }
      };

      const onAbort = () => {
        sendCancel();
        finish(
          createCodeModeFailure(
            'aborted',
            '脚本执行已取消',
            Math.max(0, Date.now() - startedAt),
            toolCalls,
          ),
        );
      };

      const pending: PendingExecution = {
        requestId,
        callTool: input.callTool,
        finish,
        toolCalls,
        hostCallCount: 0,
      };
      this.pending.set(requestId, pending);
      signal?.addEventListener('abort', onAbort, { once: true });

      hardTimer = setTimeout(() => {
        sendCancel();
        finish(
          createCodeModeFailure(
            'timeout',
            `脚本执行超时（${request.timeoutMs}ms）`,
            Math.max(0, Date.now() - startedAt),
            toolCalls,
          ),
        );
      }, request.timeoutMs + this.hardTimeoutGraceMs);

      void this.acquirePort()
        .then((port) => {
          if (settled) return;
          try {
            port.postMessage({
              type: 'run',
              requestId,
              request,
            } satisfies CodeModeHostToRunnerMessage);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            finish(
              createCodeModeFailure(
                'unsupported',
                `无法启动脚本执行器：${message}`,
                Math.max(0, Date.now() - startedAt),
              ),
            );
          }
        })
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          finish(
            createCodeModeFailure(
              'unsupported',
              `无法启动脚本执行器：${message}`,
              Math.max(0, Date.now() - startedAt),
            ),
          );
        });
    });
  }

  /** 释放端口监听（测试或后台销毁时使用）。 */
  dispose(): void {
    this.chrome?.runtime.onConnect.removeListener(this.onConnect);
    const port = this.port;
    this.port = null;
    if (port) {
      try {
        port.disconnect();
      } catch {
        // ignore
      }
    }
    this.failPending('runtime', '脚本执行器已关闭');
  }

  private isRunnerPort(port: CodeModeRunnerPortLike): boolean {
    if (port.name !== CODE_MODE_RUNNER_PORT) return false;
    if (!this.chrome?.runtime) return false;
    const sender = port.sender;
    if (!sender || sender.id !== this.chrome.runtime.id) return false;
    const origin = this.chrome.runtime.getURL('');
    if (typeof sender.url !== 'string' || !sender.url.startsWith(origin)) return false;
    try {
      const url = new URL(sender.url);
      return url.pathname.endsWith(CODE_MODE_RUNNER_PAGE);
    } catch {
      return false;
    }
  }

  private attachPort(port: CodeModeRunnerPortLike): void {
    const previous = this.port;
    if (previous && previous !== port) {
      try {
        previous.disconnect();
      } catch {
        // ignore
      }
    }
    this.port = port;
    port.onMessage.addListener((message) => {
      if (this.port !== port) return;
      this.handleRunnerMessage(port, message as CodeModeRunnerToHostMessage);
    });
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = null;
      this.failPending('runtime', '脚本执行器连接已断开');
    });
    const waiters = this.portWaiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(port);
    }
  }

  private handleRunnerMessage(
    port: CodeModeRunnerPortLike,
    message: CodeModeRunnerToHostMessage,
  ): void {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'host-call') {
      void this.handleHostCall(port, message);
      return;
    }
    if (message.type === 'result') {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      const result = message.result;
      pending.finish({
        ...result,
        toolCalls: result.toolCalls?.length ? result.toolCalls : pending.toolCalls,
      });
    }
  }

  private async handleHostCall(
    port: CodeModeRunnerPortLike,
    message: Extract<CodeModeRunnerToHostMessage, { type: 'host-call' }>,
  ): Promise<void> {
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    const callStarted = Date.now();
    let bridgeResult: unknown;
    if (pending.hostCallCount >= MAX_CODE_MODE_TOOL_CALLS) {
      bridgeResult = {
        ok: false,
        code: 'limit',
        error: `工具调用次数超过上限 ${MAX_CODE_MODE_TOOL_CALLS}`,
      };
    } else {
      pending.hostCallCount += 1;
      let args: unknown;
      let parsed = true;
      try {
        args = JSON.parse(message.argsJson);
      } catch {
        parsed = false;
        bridgeResult = { ok: false, code: 'invalid-params', error: '工具参数不是合法 JSON' };
      }
      if (parsed) {
        try {
          bridgeResult = await pending.callTool(message.name, args);
        } catch (error) {
          bridgeResult = {
            ok: false,
            code: 'tool-error',
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    }
    const ok =
      !!bridgeResult &&
      typeof bridgeResult === 'object' &&
      (bridgeResult as { ok?: unknown }).ok === true;
    pending.toolCalls.push({
      name: message.name,
      ok,
      elapsedMs: Math.max(0, Date.now() - callStarted),
    });
    if (!this.pending.has(message.requestId)) return;
    try {
      port.postMessage({
        type: 'host-result',
        requestId: message.requestId,
        callId: message.callId,
        payload: serializeBridgeResult(bridgeResult),
      } satisfies CodeModeHostToRunnerMessage);
    } catch {
      // 端口断开时忽略
    }
  }

  private failPending(reason: 'runtime' | 'unsupported', message: string): void {
    const entries = [...this.pending.values()];
    for (const pending of entries) {
      pending.finish(createCodeModeFailure(reason, message, 0, pending.toolCalls));
    }
    for (const waiter of this.portWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(message));
    }
  }

  private acquirePort(): Promise<CodeModeRunnerPortLike> {
    if (this.port) return Promise.resolve(this.port);
    if (this.connecting) return this.connecting;
    this.connecting = this.connectRunner().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectRunner(): Promise<CodeModeRunnerPortLike> {
    const api = this.chrome?.offscreen;
    if (!api || typeof api.createDocument !== 'function') {
      throw new Error('当前环境不支持 offscreen 文档');
    }
    let existed = false;
    if (typeof api.hasDocument === 'function') {
      existed = await api.hasDocument();
    }
    if (!existed) {
      try {
        await api.createDocument({
          url: CODE_MODE_RUNNER_PAGE,
          reasons: ['WORKERS'],
          justification: OFFSCREEN_JUSTIFICATION,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/single offscreen document|already exists/i.test(message)) throw error;
        existed = true;
      }
    }
    try {
      return await this.waitForPort();
    } catch (error) {
      // 已存在但未连接的陈旧 offscreen 文档：关闭重建一次。
      if (existed && typeof api.closeDocument === 'function') {
        try {
          await api.closeDocument();
        } catch {
          // ignore
        }
        await api.createDocument({
          url: CODE_MODE_RUNNER_PAGE,
          reasons: ['WORKERS'],
          justification: OFFSCREEN_JUSTIFICATION,
        });
        return this.waitForPort();
      }
      throw error;
    }
  }

  private waitForPort(): Promise<CodeModeRunnerPortLike> {
    if (this.port) return Promise.resolve(this.port);
    return new Promise<CodeModeRunnerPortLike>((resolve, reject) => {
      const waiter = {
        resolve: (port: CodeModeRunnerPortLike) => {
          clearTimeout(waiter.timer);
          resolve(port);
        },
        reject: (error: Error) => {
          clearTimeout(waiter.timer);
          reject(error);
        },
        timer: setTimeout(() => {
          const index = this.portWaiters.indexOf(waiter);
          if (index >= 0) this.portWaiters.splice(index, 1);
          reject(new Error('等待脚本执行器连接超时'));
        }, this.connectTimeoutMs),
      };
      this.portWaiters.push(waiter);
    });
  }
}

/** 在 Chrome 后台 Service Worker 等无 Worker 上下文中创建 offscreen 执行器。 */
export function createDefaultCodeModeExecutor(): CodeModeExecutor {
  if (typeof Worker !== 'undefined') return new CodeModeWorkerExecutor();
  const chromeApi = getGlobalChrome();
  if (chromeApi?.offscreen && typeof chromeApi.offscreen.createDocument === 'function') {
    return new CodeModeOffscreenExecutor({ chrome: chromeApi });
  }
  return new CodeModeWorkerExecutor();
}

import type {
  QuickJSAsyncContext,
  QuickJSAsyncWASMModule,
  QuickJSHandle,
} from 'quickjs-emscripten-core';
import {
  MAX_CODE_MODE_MEMORY_BYTES,
  MAX_CODE_MODE_OUTPUT_BYTES,
  MAX_CODE_MODE_STACK_BYTES,
  MAX_CODE_MODE_TOOL_CALLS,
  createCodeModeFailure,
  type CodeModeErrorReason,
  type CodeModeExecutionResult,
  type CodeModeToolCallSummary,
  type CodeModeWorkerRequest,
} from './types';
import { validateCodeModeWorkerRequest } from './validation';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class BoundedOutput {
  private readonly chunks: string[] = [];
  private bytes = 0;
  truncated = false;

  constructor(private readonly limit: number) {}

  append(text: string): void {
    if (this.bytes >= this.limit) {
      this.truncated = true;
      return;
    }
    const encoded = encoder.encode(text);
    const remaining = this.limit - this.bytes;
    if (encoded.length <= remaining) {
      this.chunks.push(text);
      this.bytes += encoded.length;
      return;
    }
    this.chunks.push(decoder.decode(encoded.subarray(0, remaining)));
    this.bytes = this.limit;
    this.truncated = true;
  }

  toString(): string {
    return this.chunks.join('');
  }
}

function formatHandle(ctx: QuickJSAsyncContext, handle: QuickJSHandle): string {
  try {
    const dumped = ctx.dump(handle);
    if (typeof dumped === 'string') return dumped;
    if (dumped === undefined) return 'undefined';
    if (dumped === null) return 'null';
    if (typeof dumped === 'object') return JSON.stringify(dumped);
    return String(dumped);
  } catch {
    return '[unprintable]';
  }
}

interface QuickJsErrorInfo {
  name: string;
  message: string;
  code?: string;
}

function readError(ctx: QuickJSAsyncContext, handle: QuickJSHandle): QuickJsErrorInfo {
  let name = 'Error';
  let message = '';
  let code: string | undefined;
  try {
    const dumped = ctx.dump(handle);
    if (dumped && typeof dumped === 'object') {
      const record = dumped as Record<string, unknown>;
      if (typeof record.name === 'string' && record.name) name = record.name;
      if (typeof record.message === 'string') message = record.message;
      else message = JSON.stringify(dumped);
      if (typeof record.code === 'string' && record.code) code = record.code;
    } else if (dumped !== undefined) {
      message = String(dumped);
    }
  } catch {
    try {
      message = ctx.getString(handle);
    } catch {
      message = '';
    }
  }
  return { name, message: message || name, ...(code ? { code } : {}) };
}

function classifyError(info: QuickJsErrorInfo, timedOut: boolean): CodeModeErrorReason {
  if (timedOut) return 'timeout';
  if (info.code === 'limit') return 'limit';
  if (info.name === 'SyntaxError' || /^SyntaxError\b/.test(info.message)) return 'syntax';
  if (/out of memory/i.test(info.message)) return 'memory';
  if (
    /模块解析不受支持|could not load module|require is not defined|'require' is not defined|import\b.*not supported/i.test(
      info.message,
    )
  ) {
    return 'unsupported';
  }
  return 'runtime';
}

function formatErrorText(info: QuickJsErrorInfo): string {
  const base =
    info.name === 'Error'
      ? info.message
      : info.message.startsWith(`${info.name}:`)
        ? info.message
        : `${info.name}: ${info.message}`;
  return info.code ? `[${info.code}] ${base}` : base;
}

function injectConsole(
  ctx: QuickJSAsyncContext,
  stdout: BoundedOutput,
  stderr: BoundedOutput,
): void {
  const consoleHandle = ctx.newObject();
  const methods: Array<{ name: string; target: BoundedOutput }> = [
    { name: 'log', target: stdout },
    { name: 'info', target: stdout },
    { name: 'debug', target: stdout },
    { name: 'warn', target: stderr },
    { name: 'error', target: stderr },
  ];
  for (const { name, target } of methods) {
    const fnHandle = ctx.newFunction(name, (...argHandles: QuickJSHandle[]) => {
      const text = argHandles.map((handle) => formatHandle(ctx, handle)).join(' ');
      target.append(`${text}\n`);
      return undefined;
    });
    ctx.defineProp(consoleHandle, name, {
      value: fnHandle,
      enumerable: true,
      configurable: true,
    });
    fnHandle.dispose();
  }
  ctx.defineProp(ctx.global, 'console', {
    value: consoleHandle,
    enumerable: false,
    configurable: true,
  });
  consoleHandle.dispose();
}

function buildToolsBootstrap(toolNames: readonly string[]): string {
  return `(function () {
  const hostCall = __codeModeHostCall;
  const toolNames = ${JSON.stringify(toolNames)};
  const tools = Object.create(null);
  for (const name of toolNames) {
    tools[name] = function (args) {
      let payload;
      try {
        payload = JSON.stringify(args === undefined ? {} : args);
      } catch (error) {
        throw new Error('工具参数无法序列化: ' + (error && error.message ? error.message : String(error)));
      }
      const raw = hostCall(name, payload);
      const env = JSON.parse(raw);
      if (!env || env.ok !== true) {
        const error = new Error((env && env.error) || '工具调用失败');
        if (env && env.code) error.code = env.code;
        throw error;
      }
      return env.result;
    };
  }
  Object.freeze(tools);
  Object.defineProperty(globalThis, 'tools', {
    value: tools,
    writable: false,
    configurable: false,
    enumerable: true,
  });
  delete globalThis.__codeModeHostCall;
})();`;
}

interface ResolvedPromiseOutcome {
  value?: QuickJSHandle;
  error?: QuickJSHandle;
}

/**
 * 在 asyncify QuickJS 运行时中执行单文件 Code Mode 脚本。
 *
 * - 通过 `tools.<name>(args)` 暴露只读工具；宿主回调为异步，QuickJS 内表现为同步返回值
 *   （支持 `await tools.xxx()`）；
 * - 统一超时、内存/栈限制、输出截断与调用次数上限；
 * - 只返回结构化结果，不暴露宿主异常细节。
 */
export async function executeCodeModeScript(
  quickjs: QuickJSAsyncWASMModule,
  request: CodeModeWorkerRequest,
  callHost: (name: string, argsJson: string) => Promise<string>,
  startedAt: number = Date.now(),
): Promise<CodeModeExecutionResult> {
  const validation = validateCodeModeWorkerRequest(request);
  if (!validation.ok) {
    return createCodeModeFailure('invalid-script', validation.message, Date.now() - startedAt);
  }
  const normalized = validation.request;
  const stdout = new BoundedOutput(MAX_CODE_MODE_OUTPUT_BYTES);
  const stderr = new BoundedOutput(MAX_CODE_MODE_OUTPUT_BYTES);
  const deadline = startedAt + normalized.timeoutMs;
  let timedOut = false;
  let error: CodeModeExecutionResult['error'];
  let resultValue: unknown;
  const toolCalls: CodeModeToolCallSummary[] = [];

  let inflightHostCalls = 0;
  const idleWaiters: Array<() => void> = [];
  const notifyIdle = () => {
    if (inflightHostCalls !== 0) return;
    const waiters = idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  };
  const waitHostIdle = async () => {
    while (inflightHostCalls > 0) {
      await new Promise<void>((resolve) => idleWaiters.push(resolve));
    }
    // 让 asyncify 在宿主 Promise resolve 后完成 WASM 栈恢复，再允许下一次 FFI 调用。
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const trackedHostCall = async (name: string, argsJson: string): Promise<string> => {
    if (toolCalls.length >= MAX_CODE_MODE_TOOL_CALLS) {
      return JSON.stringify({
        ok: false,
        code: 'limit',
        error: `工具调用次数超过上限 ${MAX_CODE_MODE_TOOL_CALLS}`,
      });
    }
    const started = Date.now();
    inflightHostCalls += 1;
    let payload: string;
    try {
      payload = await callHost(name, argsJson);
    } catch (err) {
      payload = JSON.stringify({
        ok: false,
        code: 'tool-error',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      inflightHostCalls -= 1;
      notifyIdle();
    }
    let ok = false;
    try {
      const parsed = JSON.parse(payload) as { ok?: unknown } | null;
      ok = parsed?.ok === true;
    } catch {
      ok = false;
    }
    toolCalls.push({ name, ok, elapsedMs: Math.max(0, Date.now() - started) });
    return payload;
  };

  const runtime = quickjs.newRuntime({
    memoryLimitBytes: MAX_CODE_MODE_MEMORY_BYTES,
    maxStackSizeBytes: MAX_CODE_MODE_STACK_BYTES,
    interruptHandler: () => {
      if (Date.now() > deadline) {
        timedOut = true;
        return true;
      }
      return false;
    },
  });
  runtime.setModuleLoader(() => {
    throw new Error('模块解析不受支持');
  });

  let context: QuickJSAsyncContext | undefined;
  try {
    context = runtime.newContext();
    injectConsole(context, stdout, stderr);

    const hostHandle = context.newAsyncifiedFunction(
      '__codeModeHostCall',
      async (nameHandle: QuickJSHandle, argsHandle: QuickJSHandle) => {
        const name = context!.getString(nameHandle);
        const argsJson = context!.getString(argsHandle);
        const payload = await trackedHostCall(name, argsJson);
        return context!.newString(payload);
      },
    );
    context.setProp(context.global, '__codeModeHostCall', hostHandle);
    hostHandle.dispose();

    const bootstrapResult = await context.evalCodeAsync(
      buildToolsBootstrap(normalized.toolNames),
      '<bootstrap>',
    );
    if (bootstrapResult.error) {
      const info = readError(context, bootstrapResult.error);
      bootstrapResult.error.dispose();
      error = { reason: 'runtime', message: `初始化工具桥失败：${info.message}` };
    } else {
      bootstrapResult.value?.dispose();
      const wrapped = `(async () => {\n${normalized.source}\n})()`;
      const evalResult = await context.evalCodeAsync(wrapped, '<code_run>');
      if (evalResult.error) {
        const info = readError(context, evalResult.error);
        evalResult.error.dispose();
        const reason = classifyError(info, timedOut);
        error = {
          reason,
          message:
            reason === 'timeout'
              ? `脚本执行超时（${normalized.timeoutMs}ms）`
              : formatErrorText(info),
        };
      } else if (evalResult.value) {
        const promiseHandle = evalResult.value;
        let outcome: ResolvedPromiseOutcome | undefined;
        const resolved = context.resolvePromise(promiseHandle);
        resolved.then((value) => {
          outcome = value;
        });

        let jobError: QuickJsErrorInfo | undefined;
        while (!outcome && !timedOut) {
          await waitHostIdle();
          if (outcome) break;
          if (Date.now() > deadline) {
            timedOut = true;
            break;
          }
          if (runtime.hasPendingJob()) {
            const jobResult = runtime.executePendingJobs();
            if (jobResult.error) {
              if (!jobError) jobError = readError(context, jobResult.error);
              jobResult.error.dispose();
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
          } else if (jobError) {
            break;
          } else {
            await new Promise((resolve) => setTimeout(resolve, 1));
          }
        }
        await waitHostIdle();

        if (timedOut) {
          error = { reason: 'timeout', message: `脚本执行超时（${normalized.timeoutMs}ms）` };
        } else if (outcome?.error) {
          const info = readError(context, outcome.error);
          outcome.error.dispose();
          const reason = classifyError(info, false);
          error = { reason, message: formatErrorText(info) };
        } else if (outcome?.value) {
          try {
            const dumped = context.dump(outcome.value);
            if (dumped !== undefined) resultValue = dumped;
          } catch {
            // 返回值不可序列化时忽略 result，不影响 stdout/stderr
          }
          outcome.value.dispose();
        } else if (jobError) {
          const reason = classifyError(jobError, false);
          error = { reason, message: formatErrorText(jobError) };
        }
        promiseHandle.dispose();
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reason: CodeModeErrorReason = timedOut
      ? 'timeout'
      : /out of memory/i.test(message)
        ? 'memory'
        : 'runtime';
    error = {
      reason,
      message: timedOut
        ? `脚本执行超时（${normalized.timeoutMs}ms）`
        : `脚本执行器内部错误：${message}`,
    };
  } finally {
    try {
      context?.dispose();
    } catch {
      // ignore cleanup failure
    }
    try {
      runtime.dispose();
    } catch {
      // ignore cleanup failure
    }
  }

  const truncated = stdout.truncated || stderr.truncated;
  const result: CodeModeExecutionResult = {
    ok: !error,
    exitCode: error ? -1 : 0,
    stdout: stdout.toString(),
    stderr: stderr.toString(),
    elapsedMs: Math.max(0, Date.now() - startedAt),
    toolCalls,
  };
  if (resultValue !== undefined) result.result = resultValue;
  if (error) result.error = error;
  if (truncated) result.truncated = true;
  return result;
}

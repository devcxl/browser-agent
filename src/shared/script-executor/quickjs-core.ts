import type { QuickJSContext, QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten-core';
import {
  MAX_SCRIPT_MEMORY_BYTES,
  MAX_SCRIPT_OUTPUT_BYTES,
  MAX_SCRIPT_STACK_BYTES,
  createScriptFailure,
  type ScriptErrorReason,
  type ScriptExecutionRequest,
  type ScriptExecutionResult,
} from './types';
import { validateScriptRequest, type NormalizedScriptRequest } from './validation';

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

function formatHandle(ctx: QuickJSContext, handle: QuickJSHandle): string {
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

function readError(ctx: QuickJSContext, handle: QuickJSHandle): { name: string; message: string } {
  let name = 'Error';
  let message = '';
  try {
    const dumped = ctx.dump(handle);
    if (dumped && typeof dumped === 'object') {
      const record = dumped as Record<string, unknown>;
      if (typeof record.name === 'string' && record.name) name = record.name;
      if (typeof record.message === 'string') message = record.message;
      else message = JSON.stringify(dumped);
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
  return { name, message: message || name };
}

function classifyError(name: string, message: string, timedOut: boolean): ScriptErrorReason {
  if (timedOut) return 'timeout';
  if (name === 'SyntaxError' || /^SyntaxError\b/.test(message)) return 'syntax';
  if (/out of memory/i.test(message)) return 'memory';
  if (
    /模块解析不受支持|could not load module|require is not defined|'require' is not defined|import\b.*not supported/i.test(
      message,
    )
  ) {
    return 'unsupported';
  }
  return 'runtime';
}

function formatErrorText(name: string, message: string): string {
  if (name === 'Error') return message;
  return message.startsWith(`${name}:`) ? message : `${name}: ${message}`;
}

function injectGlobals(
  ctx: QuickJSContext,
  stdout: BoundedOutput,
  stderr: BoundedOutput,
  request: NormalizedScriptRequest,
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

  const argsHandle = ctx.newArray();
  request.args.forEach((arg, index) => {
    const itemHandle = ctx.newString(arg);
    ctx.setProp(argsHandle, index, itemHandle);
    itemHandle.dispose();
  });
  ctx.defineProp(ctx.global, 'args', {
    value: argsHandle,
    enumerable: true,
    configurable: true,
  });
  argsHandle.dispose();

  const stdinHandle = ctx.newString(request.stdin);
  ctx.defineProp(ctx.global, 'stdin', {
    value: stdinHandle,
    enumerable: true,
    configurable: true,
  });
  stdinHandle.dispose();

  // 冻结 args 并把 args/stdin 全局属性改为不可写/不可配置，避免脚本修改注入内容。
  const freezeResult = ctx.evalCode(
    `Object.freeze(args);
     Object.defineProperty(globalThis, 'args', { value: args, writable: false, configurable: false, enumerable: true });
     Object.defineProperty(globalThis, 'stdin', { value: stdin, writable: false, configurable: false, enumerable: true });`,
    '<bootstrap>',
    { type: 'global' },
  );
  if ('value' in freezeResult && freezeResult.value) {
    freezeResult.value.dispose();
  } else if ('error' in freezeResult && freezeResult.error) {
    freezeResult.error.dispose();
  }
}

export function executeNormalizedScript(
  quickjs: QuickJSWASMModule,
  request: NormalizedScriptRequest,
  startedAt: number = Date.now(),
): ScriptExecutionResult {
  const stdout = new BoundedOutput(MAX_SCRIPT_OUTPUT_BYTES);
  const stderr = new BoundedOutput(MAX_SCRIPT_OUTPUT_BYTES);
  const deadline = startedAt + request.timeoutMs;
  let timedOut = false;

  const runtime = quickjs.newRuntime({
    memoryLimitBytes: MAX_SCRIPT_MEMORY_BYTES,
    maxStackSizeBytes: MAX_SCRIPT_STACK_BYTES,
    interruptHandler: () => {
      if (Date.now() > deadline) {
        timedOut = true;
        return true;
      }
      return false;
    },
  });
  // 不提供任何模块解析能力：任何 import 都失败为结构化 unsupported。
  runtime.setModuleLoader(() => {
    throw new Error('模块解析不受支持');
  });

  let context: QuickJSContext | undefined;
  let error: ScriptExecutionResult['error'];
  try {
    context = runtime.newContext();
    injectGlobals(context, stdout, stderr, request);

    const evalResult = context.evalCode(
      request.source,
      request.path,
      request.isModule ? { type: 'module' } : { type: 'global' },
    );
    if ('error' in evalResult && evalResult.error) {
      const info = readError(context, evalResult.error);
      evalResult.error.dispose();
      const reason = classifyError(info.name, info.message, timedOut);
      error = {
        reason,
        message:
          reason === 'timeout'
            ? timedOut
              ? `脚本执行超时（${request.timeoutMs}ms）`
              : '脚本执行被中断'
            : formatErrorText(info.name, info.message),
      };
    } else if ('value' in evalResult && evalResult.value) {
      evalResult.value.dispose();
    }
  } catch (err) {
    // 宿主侧异常（例如 WASM 内存分配失败）也转换为结构化结果。
    const message = err instanceof Error ? err.message : String(err);
    const reason: ScriptErrorReason = timedOut
      ? 'timeout'
      : /out of memory/i.test(message)
        ? 'memory'
        : 'runtime';
    error = { reason, message: timedOut ? `脚本执行超时（${request.timeoutMs}ms）` : message };
  } finally {
    // 极端情况下（如 WASM 栈溢出）释放资源可能触发 Emscripten abort；
    // 不让清理异常覆盖已经得到的结构化结果。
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
  const result: ScriptExecutionResult = {
    ok: !error,
    exitCode: error ? -1 : 0,
    stdout: stdout.toString(),
    stderr: stderr.toString(),
    elapsedMs: Math.max(0, Date.now() - startedAt),
  };
  if (error) result.error = error;
  if (truncated) result.truncated = true;
  return result;
}

/**
 * 同步执行单个受限脚本。调用方负责提供已初始化的 QuickJS WASM 模块。
 * 生产路径在 Worker 内调用；测试可直接调用。
 */
export function executeQuickJsScript(
  quickjs: QuickJSWASMModule,
  input: ScriptExecutionRequest,
): ScriptExecutionResult {
  const startedAt = Date.now();
  const validation = validateScriptRequest(input);
  if (!validation.ok) {
    return { ...validation.result, elapsedMs: Math.max(0, Date.now() - startedAt) };
  }
  return executeNormalizedScript(quickjs, validation.request, startedAt);
}

/** 当 Worker/WASM 不可用时返回的 fail-closed 结果。 */
export function createUnsupportedResult(message: string, elapsedMs = 0): ScriptExecutionResult {
  return createScriptFailure('unsupported', message, elapsedMs);
}

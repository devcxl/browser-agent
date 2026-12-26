import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_ARGS,
  MAX_SCRIPT_ARGS_BYTES,
  MAX_SCRIPT_STDIN_BYTES,
  MAX_SCRIPT_TIMEOUT_MS,
  createScriptFailure,
  type ScriptExecutionRequest,
  type ScriptExecutionResult,
} from './types';

const encoder = new TextEncoder();

export interface NormalizedScriptRequest {
  source: string;
  path: string;
  isModule: boolean;
  args: string[];
  stdin: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type ScriptRequestValidation =
  { ok: true; request: NormalizedScriptRequest } | { ok: false; result: ScriptExecutionResult };

export interface ScriptInputValues {
  args: string[];
  stdin: string;
  timeoutMs: number;
}

export type ScriptInputsValidation =
  { ok: true; values: ScriptInputValues } | { ok: false; message: string };

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

function invalid(message: string): ScriptRequestValidation {
  return { ok: false, result: createScriptFailure('invalid-script', message) };
}

/** 校验并归一化 args/stdin/timeoutMs；工具层与执行器共用同一套限制与文案。 */
export function validateScriptInputs(input: {
  args?: unknown;
  stdin?: unknown;
  timeoutMs?: unknown;
}): ScriptInputsValidation {
  const rawArgs = input.args ?? [];
  if (!Array.isArray(rawArgs)) {
    return { ok: false, message: 'args 必须是字符串数组' };
  }
  if (rawArgs.length > MAX_SCRIPT_ARGS) {
    return { ok: false, message: `args 最多 ${MAX_SCRIPT_ARGS} 个` };
  }
  let argsBytes = 0;
  const args: string[] = [];
  for (const arg of rawArgs) {
    if (typeof arg !== 'string') {
      return { ok: false, message: 'args 必须是字符串数组' };
    }
    argsBytes += byteLength(arg);
    if (argsBytes > MAX_SCRIPT_ARGS_BYTES) {
      return { ok: false, message: `args 总长度不能超过 ${MAX_SCRIPT_ARGS_BYTES} 字节` };
    }
    args.push(arg);
  }

  const rawStdin = input.stdin ?? '';
  if (typeof rawStdin !== 'string') {
    return { ok: false, message: 'stdin 必须是字符串' };
  }
  if (byteLength(rawStdin) > MAX_SCRIPT_STDIN_BYTES) {
    return { ok: false, message: `stdin 不能超过 ${MAX_SCRIPT_STDIN_BYTES} 字节` };
  }

  let timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS;
  if (input.timeoutMs !== undefined && input.timeoutMs !== null) {
    if (
      typeof input.timeoutMs !== 'number' ||
      !Number.isFinite(input.timeoutMs) ||
      input.timeoutMs <= 0
    ) {
      return { ok: false, message: 'timeoutMs 必须是正数' };
    }
    timeoutMs = Math.min(input.timeoutMs, MAX_SCRIPT_TIMEOUT_MS);
  }

  return { ok: true, values: { args, stdin: rawStdin, timeoutMs } };
}

/** 校验并归一化执行请求；不触碰 WASM/Worker，便于在加载引擎前 fail fast。 */
export function validateScriptRequest(input: ScriptExecutionRequest): ScriptRequestValidation {
  if (!input || typeof input !== 'object') {
    return invalid('脚本执行请求无效');
  }
  if (typeof input.source !== 'string') {
    return invalid('脚本源码必须是字符串');
  }

  const rawPath = input.path;
  if (rawPath !== undefined) {
    if (typeof rawPath !== 'string' || rawPath.length === 0) {
      return invalid('脚本路径无效');
    }
    if (!/\.(?:js|mjs)$/i.test(rawPath)) {
      return invalid(`仅支持执行 .js 或 .mjs 脚本：${rawPath}`);
    }
  }
  const scriptPath = rawPath ?? 'script.js';
  const isModule = /\.mjs$/i.test(scriptPath);

  const inputs = validateScriptInputs({
    args: input.args,
    stdin: input.stdin,
    timeoutMs: input.timeoutMs,
  });
  if (!inputs.ok) return invalid(inputs.message);
  const { args, stdin, timeoutMs } = inputs.values;

  const signal = input.signal;
  if (signal !== undefined && typeof signal !== 'object') {
    return invalid('signal 无效');
  }

  return {
    ok: true,
    request: {
      source: input.source,
      path: scriptPath,
      isModule,
      args,
      stdin,
      timeoutMs,
      signal,
    },
  };
}

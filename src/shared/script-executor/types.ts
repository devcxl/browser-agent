/** 受限脚本执行器：可注入接口与结果结构。 */

export type ScriptErrorReason =
  'syntax' | 'runtime' | 'timeout' | 'memory' | 'output-limit' | 'invalid-script' | 'unsupported';

export interface ScriptError {
  reason: ScriptErrorReason;
  message: string;
}

export interface ScriptExecutionRequest {
  /** 脚本源码（单文件自包含脚本）。 */
  source: string;
  /** 脚本相对路径，仅用于错误文件名与 .mjs 模块语法判断。 */
  path?: string;
  /** 只读注入脚本全局的 args。 */
  args?: string[];
  /** 只读注入脚本全局的 stdin。 */
  stdin?: string;
  /** 超时毫秒数；默认 10000，最大 60000。 */
  timeoutMs?: number;
  /** 可选取消信号；触发后终止执行。 */
  signal?: AbortSignal;
}

export interface ScriptExecutionResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: ScriptError;
  truncated?: boolean;
  elapsedMs: number;
}

export interface ScriptExecutor {
  execute(request: ScriptExecutionRequest): Promise<ScriptExecutionResult>;
}

export const DEFAULT_SCRIPT_TIMEOUT_MS = 10_000;
export const MAX_SCRIPT_TIMEOUT_MS = 60_000;
export const MAX_SCRIPT_OUTPUT_BYTES = 256 * 1024;
export const MAX_SCRIPT_MEMORY_BYTES = 128 * 1024 * 1024;
export const MAX_SCRIPT_STACK_BYTES = 64 * 1024;
export const MAX_SCRIPT_ARGS = 32;
export const MAX_SCRIPT_ARGS_BYTES = 4 * 1024;
export const MAX_SCRIPT_STDIN_BYTES = 64 * 1024;

export function createScriptFailure(
  reason: ScriptErrorReason,
  message: string,
  elapsedMs = 0,
): ScriptExecutionResult {
  return {
    ok: false,
    exitCode: -1,
    stdout: '',
    stderr: '',
    error: { reason, message },
    elapsedMs,
  };
}

export type WorkerScriptRequest = Omit<ScriptExecutionRequest, 'signal'>;

export interface WorkerRunMessage {
  type: 'run';
  request: WorkerScriptRequest;
}

export interface WorkerResultMessage {
  type: 'result';
  result: ScriptExecutionResult;
}

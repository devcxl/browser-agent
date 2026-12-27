/** Code Mode（只读工具编排）执行器类型与限制常量。 */

export type CodeModeErrorReason =
  | 'syntax'
  | 'runtime'
  | 'timeout'
  | 'memory'
  | 'invalid-script'
  | 'unsupported'
  | 'aborted'
  | 'limit';

export interface CodeModeError {
  reason: CodeModeErrorReason;
  message: string;
}

/** 低敏感桥接调用概况：只记录工具名、成败与耗时，不记录参数或结果。 */
export interface CodeModeToolCallSummary {
  name: string;
  ok: boolean;
  elapsedMs: number;
}

export interface CodeModeExecutionResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  /** 脚本 return 的最终值（可 JSON 序列化时提供） */
  result?: unknown;
  error?: CodeModeError;
  truncated?: boolean;
  elapsedMs: number;
  toolCalls: CodeModeToolCallSummary[];
}

/** 宿主桥接单次工具调用的结构化结果。 */
export type CodeModeToolBridgeResult =
  { ok: true; result: unknown } | { ok: false; code: string; error: string };

export type CodeModeToolBridge = (name: string, args: unknown) => Promise<CodeModeToolBridgeResult>;

export interface CodeModeExecutionRequest {
  source: string;
  timeoutMs?: number;
  /** 当前运行可调用的只读工具名（用于注入 tools 全局对象） */
  toolNames: string[];
  signal?: AbortSignal;
  callTool: CodeModeToolBridge;
}

export interface CodeModeExecutor {
  execute(request: CodeModeExecutionRequest): Promise<CodeModeExecutionResult>;
}

export const DEFAULT_CODE_MODE_TIMEOUT_MS = 30_000;
export const MAX_CODE_MODE_TIMEOUT_MS = 60_000;
export const MAX_CODE_MODE_SOURCE_BYTES = 32 * 1024;
export const MAX_CODE_MODE_TOOL_CALLS = 20;
export const MAX_CODE_MODE_OUTPUT_BYTES = 256 * 1024;
export const MAX_CODE_MODE_MEMORY_BYTES = 128 * 1024 * 1024;
export const MAX_CODE_MODE_STACK_BYTES = 64 * 1024;

export function createCodeModeFailure(
  reason: CodeModeErrorReason,
  message: string,
  elapsedMs = 0,
  toolCalls: CodeModeToolCallSummary[] = [],
): CodeModeExecutionResult {
  return {
    ok: false,
    exitCode: -1,
    stdout: '',
    stderr: '',
    error: { reason, message },
    elapsedMs,
    toolCalls,
  };
}

/** 规范化后的 worker 请求（不含宿主回调与取消信号）。 */
export interface CodeModeWorkerRequest {
  source: string;
  timeoutMs: number;
  toolNames: string[];
}

export interface CodeModeWorkerRunMessage {
  type: 'run';
  request: CodeModeWorkerRequest;
}

export interface CodeModeWorkerHostCallMessage {
  type: 'host-call';
  callId: number;
  name: string;
  argsJson: string;
}

export interface CodeModeWorkerResultMessage {
  type: 'result';
  result: CodeModeExecutionResult;
}

export interface CodeModeHostResultMessage {
  type: 'host-result';
  callId: number;
  payload: string;
}

export type CodeModeWorkerToHostMessage =
  CodeModeWorkerHostCallMessage | CodeModeWorkerResultMessage;

export type CodeModeHostToWorkerMessage = CodeModeWorkerRunMessage | CodeModeHostResultMessage;

/** Code Mode 后台 → Worker 承载页（Chrome offscreen document）的端口名与页面路径。 */
export const CODE_MODE_RUNNER_PORT = 'code-mode-runner';
export const CODE_MODE_RUNNER_PAGE = 'code-mode-runner.html';

export interface CodeModeRunnerHostCallMessage {
  type: 'host-call';
  requestId: string;
  callId: number;
  name: string;
  argsJson: string;
}

export interface CodeModeRunnerResultMessage {
  type: 'result';
  requestId: string;
  result: CodeModeExecutionResult;
}

export type CodeModeRunnerToHostMessage =
  CodeModeRunnerHostCallMessage | CodeModeRunnerResultMessage;

export interface CodeModeRunnerRunMessage {
  type: 'run';
  requestId: string;
  request: CodeModeWorkerRequest;
}

export interface CodeModeRunnerCancelMessage {
  type: 'cancel';
  requestId: string;
}

export interface CodeModeRunnerHostResultMessage {
  type: 'host-result';
  requestId: string;
  callId: number;
  payload: string;
}

export type CodeModeHostToRunnerMessage =
  CodeModeRunnerRunMessage | CodeModeRunnerCancelMessage | CodeModeRunnerHostResultMessage;

/** offscreen 承载页与后台之间的最小端口接口（便于测试注入）。 */
export interface CodeModeRunnerPortLike {
  name: string;
  sender?: { id?: string; url?: string };
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

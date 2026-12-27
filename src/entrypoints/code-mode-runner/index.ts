import {
  CODE_MODE_RUNNER_PORT,
  type CodeModeExecutionResult,
  type CodeModeHostToRunnerMessage,
  type CodeModeRunnerPortLike,
  type CodeModeRunnerRunMessage,
  type CodeModeRunnerToHostMessage,
  type CodeModeToolBridgeResult,
} from '@/shared/code-mode/types';
import { CodeModeWorkerExecutor } from '@/shared/code-mode/worker-executor';

/**
 * Code Mode offscreen 承载页（Chrome）。
 *
 * 后台 Service Worker 没有 Web Worker，由本扩展页创建 Worker 执行 QuickJS；
 * 工具桥接调用仍回传后台执行，本页不直接调用浏览器工具 API。
 */
const port = chrome.runtime.connect({
  name: CODE_MODE_RUNNER_PORT,
}) as unknown as CodeModeRunnerPortLike;

const executor = new CodeModeWorkerExecutor();
const active = new Map<string, AbortController>();
const pendingHostCalls = new Map<string, Map<number, (payload: string) => void>>();
let nextCallId = 1;

function send(message: CodeModeRunnerToHostMessage): void {
  try {
    port.postMessage(message);
  } catch {
    // 后台端口断开时忽略，由后台超时/断开清理兜底
  }
}

function startRun(requestId: string, request: CodeModeRunnerRunMessage): void {
  const controller = new AbortController();
  active.set(requestId, controller);
  const callTool = async (name: string, args: unknown): Promise<CodeModeToolBridgeResult> => {
    const callId = nextCallId++;
    const payload = await new Promise<string>((resolve) => {
      let map = pendingHostCalls.get(requestId);
      if (!map) {
        map = new Map();
        pendingHostCalls.set(requestId, map);
      }
      map.set(callId, resolve);
      send({
        type: 'host-call',
        requestId,
        callId,
        name,
        argsJson: JSON.stringify(args ?? null),
      });
    });
    try {
      return JSON.parse(payload) as CodeModeToolBridgeResult;
    } catch {
      return { ok: false, code: 'tool-error', error: '工具结果无法解析' };
    }
  };

  void executor
    .execute({
      source: request.request.source,
      timeoutMs: request.request.timeoutMs,
      toolNames: request.request.toolNames,
      signal: controller.signal,
      callTool,
    })
    .then((result: CodeModeExecutionResult) => {
      active.delete(requestId);
      pendingHostCalls.delete(requestId);
      send({ type: 'result', requestId, result });
    })
    .catch((error: unknown) => {
      active.delete(requestId);
      pendingHostCalls.delete(requestId);
      send({
        type: 'result',
        requestId,
        result: {
          ok: false,
          exitCode: -1,
          stdout: '',
          stderr: '',
          error: {
            reason: 'runtime',
            message: error instanceof Error ? error.message : String(error),
          },
          elapsedMs: 0,
          toolCalls: [],
        },
      });
    });
}

port.onMessage.addListener((message: unknown) => {
  const data = message as CodeModeHostToRunnerMessage;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'run') {
    startRun(data.requestId, data);
    return;
  }
  if (data.type === 'cancel') {
    active.get(data.requestId)?.abort();
    return;
  }
  if (data.type === 'host-result') {
    const map = pendingHostCalls.get(data.requestId);
    const resolve = map?.get(data.callId);
    if (resolve) {
      map!.delete(data.callId);
      resolve(data.payload);
    }
  }
});

port.onDisconnect.addListener(() => {
  for (const controller of active.values()) controller.abort();
  active.clear();
  pendingHostCalls.clear();
});

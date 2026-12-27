import {
  createCodeModeFailure,
  type CodeModeHostResultMessage,
  type CodeModeHostToWorkerMessage,
  type CodeModeWorkerHostCallMessage,
  type CodeModeWorkerRequest,
  type CodeModeWorkerResultMessage,
  type CodeModeWorkerRunMessage,
} from './types';
import { executeCodeModeScript } from './quickjs-core';
import { loadCodeModeModule } from './quickjs-module-browser';
import { validateCodeModeWorkerRequest } from './validation';

interface WorkerScope {
  onmessage: ((event: MessageEvent<CodeModeHostToWorkerMessage>) => void) | null;
  postMessage(message: CodeModeWorkerHostCallMessage | CodeModeWorkerResultMessage): void;
}

const scope = self as unknown as WorkerScope;
const pendingHostCalls = new Map<number, (payload: string) => void>();
let nextCallId = 1;

function callHostFromWorker(name: string, argsJson: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const callId = nextCallId++;
    pendingHostCalls.set(callId, resolve);
    scope.postMessage({ type: 'host-call', callId, name, argsJson });
  });
}

async function handleRun(request: CodeModeWorkerRequest): Promise<void> {
  const startedAt = Date.now();
  const validation = validateCodeModeWorkerRequest(request);
  if (!validation.ok) {
    scope.postMessage({
      type: 'result',
      result: createCodeModeFailure('invalid-script', validation.message, Date.now() - startedAt),
    });
    return;
  }

  let quickjs;
  try {
    quickjs = await loadCodeModeModule();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    scope.postMessage({
      type: 'result',
      result: createCodeModeFailure(
        'unsupported',
        `QuickJS 运行时不可用：${message}`,
        Date.now() - startedAt,
      ),
    });
    return;
  }

  let result;
  try {
    result = await executeCodeModeScript(
      quickjs,
      validation.request,
      callHostFromWorker,
      startedAt,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = createCodeModeFailure(
      'runtime',
      `脚本执行器内部错误：${message}`,
      Date.now() - startedAt,
    );
  }
  scope.postMessage({ type: 'result', result });
}

scope.onmessage = (event: MessageEvent<CodeModeHostToWorkerMessage>) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'host-result') {
    const message = data as CodeModeHostResultMessage;
    const resolve = pendingHostCalls.get(message.callId);
    if (resolve) {
      pendingHostCalls.delete(message.callId);
      resolve(message.payload);
    }
    return;
  }
  if (data.type === 'run') {
    const message = data as CodeModeWorkerRunMessage;
    void handleRun(message.request);
  }
};

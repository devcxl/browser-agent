import { createScriptFailure, type WorkerResultMessage, type WorkerRunMessage } from './types';
import { createUnsupportedResult, executeNormalizedScript } from './quickjs-core';
import { loadQuickJsModule } from './quickjs-module-browser';
import { validateScriptRequest } from './validation';

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRunMessage>) => void) | null;
  postMessage(message: WorkerResultMessage): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent<WorkerRunMessage>) => {
  void (async () => {
    const data = event.data;
    if (!data || data.type !== 'run') return;

    const validation = validateScriptRequest(data.request);
    if (!validation.ok) {
      scope.postMessage({ type: 'result', result: validation.result });
      return;
    }

    let quickjs;
    try {
      quickjs = await loadQuickJsModule();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 模块加载失败按不可用（fail closed）处理
      scope.postMessage({
        type: 'result',
        result: createUnsupportedResult(`QuickJS 运行时不可用：${message}`),
      });
      return;
    }

    let result;
    try {
      result = executeNormalizedScript(quickjs, validation.request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = createScriptFailure('runtime', `脚本执行器内部错误：${message}`);
    }

    scope.postMessage({ type: 'result', result });
  })();
};

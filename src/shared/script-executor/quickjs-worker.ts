import { createScriptFailure, type WorkerResultMessage, type WorkerRunMessage } from './types';
import { createUnsupportedResult, executeQuickJsScript } from './quickjs-core';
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

    let result;
    try {
      const quickjs = await loadQuickJsModule();
      result = executeQuickJsScript(quickjs, data.request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 模块加载失败按不可用（fail closed）处理；执行期异常按 runtime 分类。
      result = /wasm|module|instantiate|fetch/i.test(message)
        ? createUnsupportedResult(`QuickJS 运行时不可用：${message}`)
        : createScriptFailure('runtime', `脚本执行器内部错误：${message}`);
    }

    scope.postMessage({ type: 'result', result });
  })();
};

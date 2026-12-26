import type { ScriptExecutor } from './types';
import { QuickJsWorkerExecutor } from './worker-script-executor';

let executor: ScriptExecutor | undefined;

/** 获取生产脚本执行器单例（Worker 与 WASM 仅在 execute 时惰性创建/加载）。 */
export function getScriptExecutor(): ScriptExecutor {
  if (!executor) executor = new QuickJsWorkerExecutor();
  return executor;
}

/** 注入自定义执行器（测试或替换实现）。 */
export function setScriptExecutor(next: ScriptExecutor | undefined): void {
  executor = next;
}

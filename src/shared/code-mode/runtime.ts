import type { CodeModeExecutor } from './types';
import { createDefaultCodeModeExecutor } from './offscreen-executor';

let executor: CodeModeExecutor | undefined;

/** 获取生产 Code Mode 执行器单例（Worker / offscreen 执行器在 execute 时惰性创建/加载）。 */
export function getCodeModeExecutor(): CodeModeExecutor {
  if (!executor) executor = createDefaultCodeModeExecutor();
  return executor;
}

/** 注入自定义执行器（测试或替换实现）。 */
export function setCodeModeExecutor(next: CodeModeExecutor | undefined): void {
  executor = next;
}

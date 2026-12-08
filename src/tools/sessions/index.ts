import type { IJsonRpcClient, ToolDefinition } from '@/shared/types';
import { createSessionRestoreTool, createSessionListTool } from './sessions-tools';

/** 只暴露浏览器实际支持的最近关闭记录查看与恢复能力；保存快照/手动删除没有对应浏览器 API。 */
export function createSessionsTools(rpc: IJsonRpcClient): ToolDefinition[] {
  return [createSessionRestoreTool(rpc), createSessionListTool(rpc)];
}

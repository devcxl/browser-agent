import type { IJsonRpcClient, ToolDefinition, ToolResult } from '@/shared/types';

/** 将 RPC/浏览器异常转成明确的工具失败，避免抛出未处理拒绝或把失败当成功。 */
function toToolFailure(err: unknown): ToolResult {
  return {
    success: false,
    error: err instanceof Error ? err.message : '会话操作失败',
  };
}

export function createSessionRestoreTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'session_restore',
    description: '恢复浏览器最近关闭的标签页或窗口；sessionId 来自 session_list',
    category: 'sessions',
    riskLevel: 'medium',
    sideEffect: 'navigation',
    siteScoped: false,
    confirmationRequired: true,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'session_list 返回的最近关闭会话 ID' },
      },
      required: ['sessionId'],
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        const data = await rpc.request('sessions.restore', params);
        return { success: true, data };
      } catch (err) {
        return toToolFailure(err);
      }
    },
  };
}

export function createSessionListTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'session_list',
    description: '列出浏览器最近关闭的标签页和窗口（浏览器原生最近关闭记录，不是持久化快照）',
    category: 'sessions',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        maxResults: {
          type: 'number',
          description: '最多返回的最近关闭条目数量，默认 25',
        },
      },
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        const data = await rpc.request('sessions.list', params);
        return { success: true, data };
      } catch (err) {
        return toToolFailure(err);
      }
    },
  };
}

import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageHoverTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_hover',
    description:
      '将快照返回的具体 ref 元素滚入视口并触发悬停事件（同一文档内稳定，不按名称重新解析）（pointer/mouse hover），用于展开菜单或提示；悬停前等待目标可操作（可见、稳定、未禁用、非 inert、未被遮挡且可命中），默认 2000ms，可用 waitTimeoutMs 覆盖（上限 5000ms），超时返回最后阻塞原因与 timeout/elapsedMs 且不派发。只读操作，只接受 ref，不接受 selector/xpath/text；iframe 与 closed shadow root 不在快照范围。',
    schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'page_snapshot 返回的元素 ref' },
        tabId: { type: 'number', description: '目标标签页 ID，缺省为显式网页操作目标' },
        waitTimeoutMs: {
          type: 'number',
          description: '动作前等待可操作状态的超时毫秒数，默认 2000，上限 5000',
        },
      },
      required: ['ref'],
    },
    category: 'page',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'low',
    requireContentScript: true,
    execute: async (params) => {
      return executeFn({
        tabId: params.tabId,
        method: 'page.hover',
        params: {
          ref: params.ref,
          ...(typeof params.waitTimeoutMs === 'number'
            ? { waitTimeoutMs: params.waitTimeoutMs }
            : {}),
        },
      });
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: `悬停页面元素（ref ${String(params.ref ?? '未指定')}）`,
        },
      ],
      warnings: [],
    }),
  };
}

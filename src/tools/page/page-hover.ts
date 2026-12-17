import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageHoverTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_hover',
    description:
      '将最新 page_snapshot 返回的 ref 元素滚入视口并触发悬停事件（pointer/mouse hover），用于展开菜单或提示；只读操作，只接受 ref，不接受 selector/xpath/text；iframe 与 closed shadow root 不在快照范围。',
    schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'page_snapshot 返回的元素 ref' },
        tabId: { type: 'number', description: '目标标签页 ID，缺省为显式网页操作目标' },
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
        params: { ref: params.ref },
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

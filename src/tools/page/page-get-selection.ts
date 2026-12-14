import type { ToolDefinition, ToolResult } from '../../shared/types';

export function createPageGetSelectionTool(
  executeFn: (params: Record<string, unknown>) => Promise<ToolResult>,
): ToolDefinition {
  return {
    name: 'page_read_selection',
    description: '获取聊天中显式选定网页里被选中的文本内容；未选择目标时不可操作。',
    schema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: '目标标签页 ID' },
      },
    },
    category: 'page',
    riskLevel: 'medium',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'sensitive',
    requireContentScript: true,
    execute: (params) =>
      executeFn({
        tabId: params.tabId,
        method: 'page.getSelection',
        params: {},
      }),
  };
}

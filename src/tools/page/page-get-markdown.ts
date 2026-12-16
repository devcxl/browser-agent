import type { ToolDefinition, ToolResult } from '../../shared/types';

export function createPageGetMarkdownTool(
  executeFn: (params: Record<string, unknown>) => Promise<ToolResult>,
): ToolDefinition {
  return {
    name: 'page_read_markdown',
    description:
      '提取聊天中显式选定网页的正文并转换为格式化 Markdown（含 YAML frontmatter、标题降级、代码块语言保留、GFM 表格/删除线、不安全链接过滤）；未选择目标时不可操作。',
    schema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: '目标标签页 ID' },
      },
    },
    category: 'page',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'sensitive',
    requireContentScript: true,
    execute: (params) =>
      executeFn({
        tabId: params.tabId,
        method: 'page.getMarkdown',
        params: {},
      }),
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: '提取页面正文并转换为 Markdown',
        },
      ],
      warnings: ['页面内容可能包含敏感信息'],
    }),
  };
}

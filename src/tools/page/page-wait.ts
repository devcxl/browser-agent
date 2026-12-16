import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageWaitTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_wait',
    description:
      '等待页面 DOM 条件满足（只读）：condition=appear/disappear/visible/enabled 需提供 ref 或 selector；' +
      'ref 来自最新快照（可覆盖 open shadow root），selector 只匹配顶层文档、不穿透 iframe/shadow；condition=stable 等待文档就绪且 DOM 在短时间内无变化（不需要目标）。' +
      '默认超时 5 秒，上限 30 秒；超时返回 timeout/elapsedMs，不伪报满足；不做网络空闲等待，不返回页面正文。',
    schema: {
      type: 'object',
      properties: {
        condition: {
          type: 'string',
          enum: ['appear', 'disappear', 'visible', 'enabled', 'stable'],
          description: '等待条件，默认 appear',
        },
        ref: { type: 'string', description: '快照 ref（元素条件时可用）' },
        selector: { type: 'string', description: 'CSS 选择器（等待尚未出现的元素时可用）' },
        timeoutMs: {
          type: 'number',
          description: '超时毫秒数，默认 5000，上限 30000',
        },
        tabId: { type: 'number', description: '目标标签页 ID，缺省为显式网页操作目标' },
      },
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
        method: 'page.wait',
        params: {
          condition: params.condition,
          ref: params.ref,
          selector: params.selector,
          timeoutMs: params.timeoutMs,
        },
      });
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: `等待页面条件（${String(params.condition ?? 'appear')}）`,
        },
      ],
      warnings: [],
    }),
  };
}

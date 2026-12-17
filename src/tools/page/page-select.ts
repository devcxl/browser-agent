import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageSelectTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_select',
    description:
      '按最新 page_snapshot 返回的 ref 设置原生页面控件的选中状态：<select> 按 value 或显示文本 label 选中选项；' +
      'checkbox/radio 需提供布尔 checked；触发 input/change 且不回显选项文本。自定义 combobox/dropdown 不支持直接设置，请用快照→page_click 触发器→page_wait/重新快照→page_click 选项 ref 的组合。' +
      'file input 等不支持控件返回 unsupported-control 并提示 task_request_handover 或用户手动；密码/支付等敏感字段硬拒绝返回 sensitive-field；' +
      '复杂富文本编辑器/Canvas 返回 unsupported-interaction，iframe 返回 iframe-unsupported，内联处理器可能触发原生对话框时返回 native-dialog-required。',
    schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'page_snapshot 返回的元素 ref' },
        value: { type: 'string', description: 'select 目标选项的 value' },
        label: { type: 'string', description: 'select 目标选项的显示文本（value 未提供时使用）' },
        checked: { type: 'boolean', description: 'checkbox/radio 目标勾选状态' },
        tabId: { type: 'number', description: '目标标签页 ID，缺省为显式网页操作目标' },
      },
      required: ['ref'],
    },
    category: 'page',
    riskLevel: 'medium',
    sideEffect: 'write',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'low',
    requireContentScript: true,
    execute: async (params) => {
      return executeFn({
        tabId: params.tabId,
        method: 'page.select',
        params: {
          ref: params.ref,
          value: params.value,
          label: params.label,
          checked: params.checked,
        },
      });
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: `设置页面控件选中状态（ref ${String(params.ref ?? '未指定')}）`,
        },
      ],
      warnings: ['页面选择操作可能触发页面状态变化或自动提交，确认前请核对目标控件'],
    }),
  };
}

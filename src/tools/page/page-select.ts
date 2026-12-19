import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageSelectTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_select',
    description:
      '按快照返回的具体 ref 设置原生页面控件的选中状态（同一文档内稳定，不按名称重新解析）：<select> 按 value 或显示文本 label 选中选项；' +
      'checkbox/radio 需提供布尔 checked；触发 input/change 且不回显选项文本。设置前等待目标可操作（可见、稳定、未禁用、非 inert、未被遮挡且可命中）；默认等待 2000ms，可用 waitTimeoutMs 覆盖（上限 5000ms），超时返回最后阻塞原因与 timeout/elapsedMs 且不修改状态。' +
      '可选 includeSnapshot=true 在成功结果 data.snapshot 中附带动作后的增量快照（默认关闭；附带快照需要站点 read 策略显式允许，否则在非 YOLO 下被拒；仍按敏感页面内容与不可信结果处理，不改变风险/确认/preflight）。' +
      '自定义 combobox/dropdown 不支持直接设置，请用快照→page_click 触发器→page_wait/重新快照→page_click 选项 ref 的组合。' +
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
        waitTimeoutMs: {
          type: 'number',
          description: '动作前等待可操作状态的超时毫秒数，默认 2000，上限 5000',
        },
        includeSnapshot: {
          type: 'boolean',
          description: '成功后在结果 data.snapshot 中附带动作后的增量快照，默认 false',
        },
      },
      required: ['ref'],
    },
    category: 'page',
    riskLevel: 'medium',
    sideEffect: 'write',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'low',
    // 快照/附带快照结果可达到数组上限，内容层已有输出字符预算；避免全局截断退化为字符串
    maxResultChars: 60_000,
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
          ...(typeof params.waitTimeoutMs === 'number'
            ? { waitTimeoutMs: params.waitTimeoutMs }
            : {}),
          ...(typeof params.includeSnapshot === 'boolean'
            ? { includeSnapshot: params.includeSnapshot }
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
          reason: `设置页面控件选中状态（ref ${String(params.ref ?? '未指定')}）`,
        },
      ],
      warnings: ['页面选择操作可能触发页面状态变化或自动提交，确认前请核对目标控件'],
    }),
  };
}

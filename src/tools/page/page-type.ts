import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageTypeTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_type',
    description:
      '向页面可编辑控件写入文本（input/textarea/contenteditable）。只接受最新 page_snapshot 返回的 ref，不提供 selector/xpath/text；' +
      'mode=replace（默认）替换、append 追加、clear 清空；整段写入并触发 input/change 事件，不做逐字模拟。' +
      '密码/验证码/支付/证件等敏感字段会被硬拒绝并返回 sensitive-field（不读取现值、YOLO 也不能绕过），请调用 task_request_handover 或让用户手动填写；' +
      'file input 返回 unsupported-control；复杂富文本编辑器/Canvas 返回 unsupported-interaction，iframe 返回 iframe-unsupported，' +
      '内联处理器可能触发原生对话框时返回 native-dialog-required；这些场景请调用 task_request_handover 或让用户手动完成。' +
      '结果只返回目标摘要、模式与写入长度，不回显输入文本。',
    schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'page_snapshot 返回的元素 ref（必须是可编辑控件）' },
        text: { type: 'string', description: '要写入的文本；mode=clear 时可省略' },
        mode: {
          type: 'string',
          enum: ['replace', 'append', 'clear'],
          description: '写入模式，默认 replace',
        },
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
        method: 'page.type',
        params: { ref: params.ref, text: params.text, mode: params.mode },
      });
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: `向页面控件写入文本（ref ${String(params.ref ?? '未指定')}）`,
        },
      ],
      warnings: ['页面输入可能触发自动提交、搜索或页面状态变化，确认前请核对目标控件'],
    }),
  };
}

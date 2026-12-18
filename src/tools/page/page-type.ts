import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPageTypeTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_type',
    description:
      '向页面可编辑控件写入文本（input/textarea/contenteditable）。只接受快照返回的具体 ref（同一文档内稳定，不按名称重新解析），不提供 selector/xpath/text；' +
      '写入前等待目标可操作（可见、稳定、未禁用、非 inert、未被遮挡且可命中），要求可编辑且非只读；默认等待 2000ms，可用 waitTimeoutMs 覆盖（上限 5000ms），超时返回最后阻塞原因与 timeout/elapsedMs 且不填写。' +
      '可选 includeSnapshot=true 在成功结果 data.snapshot 中附带动作后的增量快照（默认关闭；附带快照需要站点 read 策略显式允许，否则在非 YOLO 下被拒；仍按敏感页面内容与不可信结果处理，不改变风险/确认/preflight）。' +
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
        method: 'page.type',
        params: {
          ref: params.ref,
          text: params.text,
          mode: params.mode,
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
          reason: `向页面控件写入文本（ref ${String(params.ref ?? '未指定')}）`,
        },
      ],
      warnings: ['页面输入可能触发自动提交、搜索或页面状态变化，确认前请核对目标控件'],
    }),
  };
}

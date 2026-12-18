import type { ToolDefinition, ToolResult } from '@/shared/types';
import { checkPageKey } from '@/shared/page-key-rules';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

export function createPagePressKeyTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_press_key',
    description:
      '对快照返回的具体 ref 元素聚焦并发送键盘事件（只接受 ref；同一文档内稳定，不按名称重新解析）。支持 Enter、Tab、Escape、方向键、Backspace、Delete、Space、Home、End、单字符与常见修饰键；' +
      '发送前等待目标可操作（可见、稳定、未禁用、非 inert、未被遮挡且可命中）并要求可聚焦；默认等待 2000ms，可用 waitTimeoutMs 覆盖（上限 5000ms），超时返回最后阻塞原因与 timeout/elapsedMs 且不发送。' +
      '拒绝浏览器保留组合（Ctrl/Cmd+L/T/N/W、Meta+Q、Alt+Tab 等）；Enter 或提交类组合升级为 high 并逐次确认（已批准计划不能覆盖）。' +
      '可选 includeSnapshot=true 在成功结果 data.snapshot 中附带动作后的增量快照（默认关闭；附带快照需要站点 read 策略显式允许，否则在非 YOLO 下被拒；仍按敏感页面内容与不可信结果处理，不改变风险/确认/preflight）。' +
      '密码/支付等敏感字段硬拒绝返回 sensitive-field；file input 返回 file-upload-requires-handover；复杂富文本编辑器/Canvas 返回 unsupported-interaction；' +
      'iframe 返回 iframe-unsupported；内联处理器可能触发原生对话框时返回 native-dialog-required，请转 task_request_handover 或让用户手动处理。' +
      '合成键盘事件不能触发浏览器默认行为；结果返回目标摘要与按键信息，不回显页面文本。',
    schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'page_snapshot 返回的元素 ref' },
        key: { type: 'string', description: '按键名或单个字符，如 Enter/Tab/Escape/ArrowDown/a/ ' },
        modifiers: {
          type: 'array',
          items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] },
          description: '可选修饰键组合',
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
      required: ['ref', 'key'],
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
    resolveRiskLevel: (params) => {
      const checked = checkPageKey(params.key, params.modifiers);
      return checked.ok && checked.escalated ? 'high' : undefined;
    },
    execute: async (params) => {
      return executeFn({
        tabId: params.tabId,
        method: 'page.pressKey',
        params: {
          ref: params.ref,
          key: params.key,
          modifiers: params.modifiers,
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
          reason: `向页面元素发送按键（ref ${String(params.ref ?? '未指定')}，key ${String(params.key ?? '未指定')}）`,
        },
      ],
      warnings: ['键盘操作可能触发提交、跳转或页面快捷键副作用，确认前请核对目标元素'],
    }),
  };
}

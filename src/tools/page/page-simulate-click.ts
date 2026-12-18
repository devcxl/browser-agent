import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

function describeClickTarget(params: Record<string, unknown>): string {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (ref) return `ref ${ref}`;
  if (typeof params.selector === 'string' && params.selector) return `选择器 ${params.selector}`;
  if (typeof params.xpath === 'string' && params.xpath) return `XPath ${params.xpath}`;
  if (typeof params.text === 'string' && params.text) return `文本 "${params.text}"`;
  return '未指定目标';
}

/**
 * page_click：点击页面元素。
 * 优先使用 page_snapshot 返回的 ref；selector/xpath/text 保留给无法快照的场景。
 */
export function createPageSimulateClickTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_click',
    description:
      '在页面上模拟鼠标点击（合成 pointer/mouse/focus 事件序列）。定位方式优先级：ref > selector > xpath > text；同时提供时 selector/xpath/text 会被忽略。' +
      'ref 必须来自 page_snapshot 返回的具体 ref（同一文档内稳定，不按名称重解析）：点击前会检查 disabled、inert、可见性、pointer-events 与 elementFromPoint 遮挡并在超时内自动等待可操作，' +
      '失败会返回具体原因；快照相关失败（如 stale-ref、identity-changed）需要重新快照，' +
      '目标检查失败（disabled、hidden、pointer-events、occluded）表示元素当前不可点击。' +
      '旧 ref 失效、页面导航或元素身份变化后会返回「请重新快照」，不会猜测替代元素。' +
      '等待目标可操作（可见、稳定、未禁用、非 inert、未被遮挡且可命中）；默认等待 2000ms，可用 waitTimeoutMs 覆盖（上限 5000ms）；超时返回最后一次阻塞原因并带 timeout/elapsedMs，不派发点击。' +
      '可选 includeSnapshot=true 在成功结果 data.snapshot 中附带动作后的增量快照（默认关闭；需要站点 read 策略显式允许，否则非 YOLO 下被拒；快照仍按敏感页面内容与不可信结果处理，不改变风险/确认/preflight）。' +
      '旧 selector/xpath/text 兼容路径同样执行等待与禁用、可见性、pointer-events、遮挡检查（标记为遗留路径，目标只解析一次，优先使用 ref）。' +
      '不支持 file input（返回 file-upload-requires-handover）、显式可拖拽元素/右键/复杂富文本编辑器/Canvas（返回 unsupported-interaction）、' +
      'iframe（返回 iframe-unsupported）与 closed shadow root（深穿透选择器返回 closed-shadow-root-unsupported）；' +
      '内联处理器可能触发原生 alert/confirm/prompt 时返回 native-dialog-required。遇到这些边界或页面仍弹出原生对话框时，' +
      '不要重试或构造脚本，请调用 task_request_handover 或让用户手动完成。',
    schema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description:
            'page_snapshot 返回的元素 ref，如 s2:17；优先级最高，同时提供时 selector/xpath/text 会被忽略',
        },
        selector: {
          type: 'string',
          description: 'CSS 选择器，如 #myButton、.btn-submit',
        },
        xpath: {
          type: 'string',
          description: 'XPath 表达式，如 //button[contains(text(), "提交")]',
        },
        text: {
          type: 'string',
          description: '按文本内容匹配，如 "提交"',
        },
        tabId: {
          type: 'number',
          description: '目标标签页 ID，缺省为显式网页操作目标；不会回退到活动标签页',
        },
        waitTimeoutMs: {
          type: 'number',
          description: '动作前等待可操作状态的超时毫秒数，默认 2000，上限 5000',
        },
        includeSnapshot: {
          type: 'boolean',
          description: '成功后在结果 data.snapshot 中附带动作后的增量快照，默认 false',
        },
      },
    },
    category: 'page',
    riskLevel: 'high',
    sideEffect: 'write',
    siteScoped: true,
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
    // 快照/附带快照结果可达到数组上限，内容层已有输出字符预算；避免全局截断退化为字符串
    maxResultChars: 60_000,
    requireContentScript: true,
    execute: async (params) => {
      return executeFn({
        tabId: params.tabId,
        method: 'page.simulateClick',
        params,
      });
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: `点击页面元素（${describeClickTarget(params)}）`,
        },
      ],
      warnings: ['页面点击可能触发提交、跳转、购买等副作用，确认前请核对目标元素'],
    }),
  };
}

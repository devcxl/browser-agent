import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

/**
 * page_snapshot：返回页面可交互元素快照，供模型用 ref 精确点击。
 * 只读工具；结果包含页面结构与可访问名称，按 sensitive 处理。
 */
export function createPageSnapshotTool(executeFn: ExecuteFn): ToolDefinition {
  return {
    name: 'page_snapshot',
    description:
      '获取页面可交互元素快照，返回 {ref, role, name, tag, bbox, disabled, visible, editable, inputType, readOnly, hasValue, checked, selected, options}。' +
      '覆盖顶层文档与 open Shadow DOM；iframe/frame（同源与跨域）整体排除，不读取其内部元素；closed shadow root 不可访问。' +
      '最多 200 项，name 截断到 100 字符；bbox 为视口坐标（getBoundingClientRect，px）。' +
      '表单元数据只包含布尔/类型/选项摘要，绝不读取或返回 input/textarea/contenteditable 的当前值。' +
      '超大页面可能因节点预算提前结束，此时 truncated / nodeLimitReached 为 true。' +
      'ref 形如 s2:17，来自当前快照；重新快照、页面导航、DOM 较大变化或元素身份变化后旧 ref 失效，' +
      '所有写操作（page_type/page_select/page_press_key/page_click）只接受最新快照 ref，失败时需重新快照，不会猜测替代元素。' +
      '若目标在 iframe/closed shadow root 内，请调用 task_request_handover 或让用户手动完成。',
    schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: '目标标签页 ID，缺省为聊天中显式选定的网页目标；未选择时不会回退当前标签页',
        },
      },
    },
    category: 'page',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'sensitive',
    requireContentScript: true,
    execute: async (params) => {
      return executeFn({
        tabId: params.tabId,
        method: 'page.snapshot',
        params: {},
      });
    },
  };
}

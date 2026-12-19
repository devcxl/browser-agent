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
      '获取页面可交互元素稳定快照，返回 {snapshotId, revision, full, itemCount, truncated, nodeLimitReached, items, removed}；条目含 {ref, role, name, tag, bbox, disabled, visible, editable, inputType, readOnly, hasValue, checked, selected, expanded, options}。' +
      '首次调用或 full=true 时返回全量清单；同一文档后续默认返回增量（full=false）：items 仅包含新增或语义变化项，removed 为移除的 ref，其余旧 ref 保持有效；必要时传 full=true 恢复带最新 bbox 的完整清单，仅 bbox 抖动不逐项重发。' +
      '覆盖顶层文档与 open Shadow DOM；iframe/frame（同源与跨域）整体排除，不读取其内部元素；closed shadow root 不可访问。' +
      '最多 200 项，name 截断到 100 字符；bbox 为视口坐标（getBoundingClientRect，px）。' +
      '表单元数据只包含布尔/类型/选项摘要，绝不读取或返回 input/textarea/contenteditable 的当前值。' +
      '超大页面可能因节点预算提前结束，此时 truncated / nodeLimitReached 为 true。' +
      'ref 形如 s2:17，同一文档内元素 ref 稳定；页面导航、元素被移除（detached）或身份变化（identity-changed）后旧 ref 失效并需重新快照，不会猜测替代元素。' +
      '所有写操作（page_type/page_select/page_press_key/page_click）只接受具体快照 ref，失败时需重新快照。' +
      '若目标在 iframe/closed shadow root 内，请调用 task_request_handover 或让用户手动完成。',
    schema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'number',
          description: '目标标签页 ID，缺省为聊天中显式选定的网页目标；未选择时不会回退当前标签页',
        },
        full: {
          type: 'boolean',
          description: '显式要求返回完整清单（含最新 bbox）；默认首次全量、同文档后续增量',
        },
      },
    },
    category: 'page',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'sensitive',
    // 快照/附带快照结果可达到数组上限，内容层已有输出字符预算；避免全局截断退化为字符串
    maxResultChars: 60_000,
    requireContentScript: true,
    execute: async (params) => {
      return executeFn({
        tabId: params.tabId,
        method: 'page.snapshot',
        params: {
          ...(typeof params.full === 'boolean' ? { full: params.full } : {}),
        },
      });
    },
  };
}

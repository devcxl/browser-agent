import type { ToolDefinition, ToolResult } from '../../shared/types';

/**
 * page_scroll：滚动页面。
 * 懒加载/无限流页面需要滚动触发加载；截图、找元素前也常需要先滚动。
 */
export function createPageScrollTool(
  executeFn: (params: Record<string, unknown>) => Promise<ToolResult>,
): ToolDefinition {
  return {
    name: 'page_scroll',
    description:
      '滚动页面或内部可滚动容器（只读）。提供 ref 时优先校验快照 ref（同一文档内稳定，按目标校验连接/身份/导航）（失效返回 stale-ref 等结构化原因，请重新 page_snapshot）：目标自身可滚动则作为容器，否则取最近可滚动祖先，无祖先时滚动 window；保留 targetSelector 兼容（把元素滚到视口中央）。direction: top/bottom 直达顶/底；up/down 按 amount（像素）或 pages（容器屏数）滚动，缺省向下滚一屏。返回滚动度量与到顶/到底标记；不等待网络空闲。',
    schema: {
      type: 'object',
      properties: {
        ref: {
          type: 'string',
          description: 'page_snapshot 返回的元素 ref，用于选择内部滚动容器（自身或最近可滚动祖先）',
        },
        targetSelector: {
          type: 'string',
          description: '目标元素 CSS 选择器，把该元素滚到视口中央',
        },
        direction: {
          type: 'string',
          enum: ['up', 'down', 'top', 'bottom'],
          description: '滚动方向，缺省 down',
        },
        amount: { type: 'number', description: '滚动像素数（up/down 时生效，优先于 pages）' },
        pages: { type: 'number', description: '滚动屏数（up/down 时生效，1 屏 = 视口高度）' },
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
    resultSensitivity: 'low',
    requireContentScript: true,
    execute: (params) =>
      executeFn({
        tabId: params.tabId,
        method: 'page.scroll',
        params: {
          direction: params.direction,
          amount: params.amount,
          pages: params.pages,
          targetSelector: params.targetSelector,
          ref: params.ref,
        },
      }),
  };
}

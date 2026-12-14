import type {
  PageTargetBinding,
  PageTargetStatus,
  PageTargetTabsResult,
  PageTargetVerification,
} from '@/shared/types/page-target';

export type InvalidPageTargetStatus = Exclude<PageTargetStatus, 'valid'>;

/** 页面目标失效原因（模型/审批可读，UI 另有本地化文案）。 */
export function describePageTargetIssue(status: InvalidPageTargetStatus): string {
  switch (status) {
    case 'missing':
      return '目标标签已关闭';
    case 'moved':
      return '目标已移到其他窗口';
    case 'restricted':
      return '目标页面不可操作';
    case 'navigated':
      return '目标已跳转到其他站点';
    case 'untrustedWindow':
      return '目标窗口未通过核验';
  }
}

/** 运行层可用的网页目标核验能力（由应用层通过 RPC 注入）。 */
export interface PageTargetRuntime {
  verifyTarget(binding: PageTargetBinding): Promise<PageTargetVerification>;
  verifyTabs(tabIds: number[]): Promise<PageTargetTabsResult>;
}

export interface PageTargetToolCheck {
  valid: boolean;
  reason?: string;
}

/**
 * 收集页面工具实际会操作的 tabId：多目标优先，其次显式 tabId，最后显式运行目标。
 * 只对 page 工具生效，避免把运行目标误注入 tab_search 等非页面工具。
 */
export function collectPageToolTabIds(
  tool: { category: string; schema?: { properties?: Record<string, unknown> } },
  params: Record<string, unknown>,
  pageTarget?: PageTargetBinding,
): number[] {
  if (tool.category !== 'page') return [];

  const collect = (value: unknown): number[] =>
    Array.isArray(value)
      ? value.filter((id): id is number => typeof id === 'number' && Number.isFinite(id))
      : [];

  const explicitIds = collect(params.tabIds);
  if (explicitIds.length > 0) return [...new Set(explicitIds)];

  if (typeof params.tabId === 'number' && Number.isFinite(params.tabId)) {
    return [params.tabId];
  }

  const hasTabIdParam = Object.prototype.hasOwnProperty.call(
    tool.schema?.properties ?? {},
    'tabId',
  );
  return hasTabIdParam && pageTarget ? [pageTarget.tabId] : [];
}

/**
 * 整理预览批量应用（#548）。
 *
 * 由运行宿主/后台在用户确认（或 YOLO 自动通过）后执行：
 * - 应用前重新读取窗口、标签页与标签组，不依赖分类时的快照；
 * - 仅对仍存在、未 pinned、未分组且仍在目标窗口的标签页分组；
 * - 目标窗口已有同名标签组则复用加入，否则新建并设置标题/颜色；
 * - 逐组记录成功/跳过/失败；部分失败不回滚、不自动重试。
 *
 * 复用现有 tabGroups RPC 通道（tabs.query / tabs.group / tabGroups.query / tabGroups.update），
 * 不新增暴露给模型的应用工具。
 */

import type { IJsonRpcClient } from '@/shared/types';
import type {
  TabClassificationApplyGroupResult,
  TabClassificationApplyResult,
  TabClassificationApplySkipReason,
  TabClassificationApplyTabSkip,
  TabClassificationPlan,
  TabClassificationPreviewStatus,
} from '@/shared/types/tab-classification';

interface RpcTab {
  id?: number;
  windowId?: number;
  pinned?: boolean;
  groupId?: number;
  [key: string]: unknown;
}

interface RpcTabGroup {
  id?: number;
  title?: string;
  windowId?: number;
  [key: string]: unknown;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return typeof error === 'string' && error.trim() ? error : '应用失败';
}

function failAllGroups(
  plan: TabClassificationPlan,
  error: string,
  windowMissing = false,
): TabClassificationApplyResult {
  const groups: TabClassificationApplyGroupResult[] = plan.groups.map((group) => ({
    category: group.category,
    color: group.color,
    status: 'failed',
    reused: false,
    appliedTabIds: [],
    skippedTabs: [],
    error,
  }));
  return {
    windowId: plan.windowId,
    ...(windowMissing ? { windowMissing: true } : {}),
    groups,
    appliedGroupCount: 0,
    skippedGroupCount: 0,
    failedGroupCount: groups.length,
  };
}

function summarize(
  plan: TabClassificationPlan,
  groups: TabClassificationApplyGroupResult[],
  windowMissing?: boolean,
): TabClassificationApplyResult {
  return {
    windowId: plan.windowId,
    ...(windowMissing ? { windowMissing: true } : {}),
    groups,
    appliedGroupCount: groups.filter((group) => group.status === 'success').length,
    skippedGroupCount: groups.filter((group) => group.status === 'skipped').length,
    failedGroupCount: groups.filter((group) => group.status === 'failed').length,
  };
}

/**
 * 重新核验单个标签页并返回可应用状态；不可应用时返回跳过原因。
 * 标签页已关闭优先于其他检查，其次校验窗口归属、pinned 与已分组。
 */
function checkTab(
  tab: RpcTab | undefined,
  windowId: number,
): TabClassificationApplySkipReason | null {
  if (!tab) return 'missing';
  if (typeof tab.windowId === 'number' && tab.windowId !== windowId) return 'other-window';
  if (tab.pinned === true) return 'pinned';
  if (typeof tab.groupId === 'number' && tab.groupId !== -1) return 'grouped';
  return null;
}

export async function applyTabClassificationPlan(
  rpc: IJsonRpcClient,
  plan: TabClassificationPlan,
): Promise<TabClassificationApplyResult> {
  // 1. 目标窗口仍存在
  let windowExists = true;
  try {
    const win = await rpc.request('windows.get', { windowId: plan.windowId });
    if (!win) windowExists = false;
  } catch {
    windowExists = false;
  }
  if (!windowExists) {
    return failAllGroups(plan, 'window-missing', true);
  }

  // 2. 重新读取目标窗口内的标签页与标签组
  let liveTabs: RpcTab[];
  try {
    liveTabs = ((await rpc.request('tabs.query', { queryInfo: { windowId: plan.windowId } })) ??
      []) as RpcTab[];
  } catch (error) {
    return failAllGroups(plan, errorMessage(error));
  }

  let existingGroups: RpcTabGroup[];
  try {
    existingGroups = ((await rpc.request('tabGroups.query', {
      queryInfo: { windowId: plan.windowId },
    })) ?? []) as RpcTabGroup[];
  } catch (error) {
    // 无法确认同名组是否存在时 fail closed，避免重复建组。
    return failAllGroups(plan, errorMessage(error));
  }

  const tabsById = new Map<number, RpcTab>();
  for (const tab of liveTabs) {
    if (typeof tab.id === 'number') tabsById.set(tab.id, tab);
  }

  const groupResults: TabClassificationApplyGroupResult[] = [];
  for (const group of plan.groups) {
    const skippedTabs: TabClassificationApplyTabSkip[] = [];
    const eligible: number[] = [];
    for (const tabId of group.tabIds) {
      const reason = checkTab(tabsById.get(tabId), plan.windowId);
      if (reason) {
        skippedTabs.push({ tabId, reason });
        continue;
      }
      eligible.push(tabId);
    }

    if (eligible.length === 0) {
      groupResults.push({
        category: group.category,
        color: group.color,
        status: 'skipped',
        reused: false,
        appliedTabIds: [],
        skippedTabs,
      });
      continue;
    }

    const existing = existingGroups.find(
      (item) =>
        typeof item.id === 'number' &&
        typeof item.title === 'string' &&
        item.title === group.category,
    );

    if (existing) {
      try {
        await rpc.request('tabs.group', {
          tabIds: eligible,
          groupId: existing.id,
        });
        groupResults.push({
          category: group.category,
          color: group.color,
          status: 'success',
          reused: true,
          groupId: existing.id as number,
          appliedTabIds: eligible,
          skippedTabs,
        });
      } catch (error) {
        groupResults.push({
          category: group.category,
          color: group.color,
          status: 'failed',
          reused: false,
          appliedTabIds: [],
          skippedTabs,
          error: errorMessage(error),
        });
      }
      continue;
    }

    let newGroupId: number | undefined;
    try {
      const response = await rpc.request('tabs.group', {
        tabIds: eligible,
        createProperties: { windowId: plan.windowId },
      });
      const returned = (response as { groupId?: unknown } | undefined)?.groupId;
      if (typeof returned !== 'number' || !Number.isFinite(returned)) {
        groupResults.push({
          category: group.category,
          color: group.color,
          status: 'failed',
          reused: false,
          appliedTabIds: [],
          skippedTabs,
          error: 'tabs.group 未返回 groupId',
        });
        continue;
      }
      newGroupId = returned;
    } catch (error) {
      groupResults.push({
        category: group.category,
        color: group.color,
        status: 'failed',
        reused: false,
        appliedTabIds: [],
        skippedTabs,
        error: errorMessage(error),
      });
      continue;
    }

    try {
      await rpc.request('tabGroups.update', {
        groupId: newGroupId,
        updateProperties: { title: group.category, color: group.color },
      });
      groupResults.push({
        category: group.category,
        color: group.color,
        status: 'success',
        reused: false,
        groupId: newGroupId,
        appliedTabIds: eligible,
        skippedTabs,
      });
    } catch (error) {
      // 标签页已经入组但标题/颜色设置失败：如实记为组失败，不尝试回滚。
      groupResults.push({
        category: group.category,
        color: group.color,
        status: 'failed',
        reused: false,
        groupId: newGroupId,
        appliedTabIds: eligible,
        skippedTabs,
        error: errorMessage(error),
      });
    }
  }

  return summarize(plan, groupResults);
}

/** 由应用结果推导卡片状态：全部组完全成功才算已应用，否则部分应用。 */
export function deriveTabClassificationStatus(
  result: TabClassificationApplyResult,
): Extract<TabClassificationPreviewStatus, 'applied' | 'partially-applied'> {
  const allApplied =
    !result.windowMissing &&
    result.failedGroupCount === 0 &&
    result.skippedGroupCount === 0 &&
    result.groups.every((group) => group.status === 'success' && group.skippedTabs.length === 0);
  return allApplied ? 'applied' : 'partially-applied';
}

import type { IJsonRpcClient } from '@/shared/types';
import type { Tab, TabGroup } from '@/shared/types/browser';
import type { ToolCallRecord } from '@/shared/types/agent';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';

/** 分组标题前缀；重载后按完整标题识别本运行分组。 */
export const AGENT_GROUP_PREFIX = 'Agent · ';
/** Agent 分组的固定颜色，避免与用户手工分组混淆。 */
export const AGENT_GROUP_COLOR = 'blue';
/** 会话标题过长时截断，保持标签栏可读。 */
const MAX_GROUP_TITLE_LENGTH = 40;

export interface OpenedAgentTab {
  tabId: number;
  windowId?: number;
}

/** 只取首行并截断，避免把多行用户输入或超长标题塞进分组名。 */
function shorten(value: string, maxLength = MAX_GROUP_TITLE_LENGTH): string {
  const firstLine = value.split(/\r?\n/).find((line) => line.trim()) ?? value;
  const trimmed = firstLine.trim();
  return Array.from(trimmed).slice(0, maxLength).join('');
}

/**
 * 生成 Agent 分组标题：`Agent · <会话标题>`。
 *
 * 会话标题尚未生成时退回到首条用户消息（短标题），两者都没有时使用调用方
 * 提供的兜底文案。返回值同时用于创建分组与重载后按标题匹配。
 */
export function buildAgentGroupTitle(
  conversation: { title?: string; titleGenerated?: boolean } | undefined,
  userMessage: string | undefined,
  fallbackTitle: string,
): string {
  const generated = conversation?.titleGenerated === true;
  const conversationTitle = conversation?.title?.trim() ?? '';
  const fallbackBase = shorten(userMessage ?? '') || fallbackTitle.trim();
  const base = generated && conversationTitle ? conversationTitle : fallbackBase;
  return `${AGENT_GROUP_PREFIX}${shorten(base) || fallbackTitle}`;
}

/** 从 tab_open 的工具结果中取出新标签；其他工具或失败结果返回 undefined。 */
export function extractOpenedAgentTab(record: ToolCallRecord): OpenedAgentTab | undefined {
  if (record.toolName !== 'tab_open' || record.result?.success !== true) return undefined;
  const data = record.result.data as { id?: unknown; windowId?: unknown } | undefined;
  if (!data || typeof data.id !== 'number' || !Number.isFinite(data.id)) return undefined;
  return {
    tabId: data.id,
    ...(typeof data.windowId === 'number' && Number.isFinite(data.windowId)
      ? { windowId: data.windowId }
      : {}),
  };
}

/** 把标签追加到记录中（去重，保持原有顺序）。 */
export function withWorkspaceTab(
  record: AgentWorkspaceRecord,
  tabId: number,
): AgentWorkspaceRecord {
  if (record.tabIds.includes(tabId)) return record;
  return { ...record, tabIds: [...record.tabIds, tabId] };
}

/** 创建空的运行记录；实际入组发生在第一个 agent 标签出现时。 */
export function createAgentWorkspaceRecord(
  groupTitle: string,
  now: number = Date.now(),
): AgentWorkspaceRecord {
  return { groupTitle, tabIds: [], createdAt: now };
}

/** tabs.group 的 RPC 结果在适配层/代理层可能返回数字或 { groupId }。 */
function extractGroupId(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const value = (raw as { groupId?: unknown }).groupId;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

/** 查询分组；API 不可用时返回 null（与「查询成功但没有匹配」区分）。 */
async function queryGroups(rpc: IJsonRpcClient, windowId?: number): Promise<TabGroup[] | null> {
  try {
    const raw = await rpc.request('tabGroups.query', {
      queryInfo: windowId !== undefined ? { windowId } : {},
    });
    return Array.isArray(raw) ? (raw as TabGroup[]) : null;
  } catch {
    return null;
  }
}

/**
 * 解析本运行分组 ID：优先按标题匹配（刷新/重载后 ID 可能失效），
 * 其次按记录中的 ID 兜底（用户可能改过分组标题）。
 * 查询失败且记录有 ID 时仍尝试该 ID，让入组尽量成功。
 */
async function resolveGroupId(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
  windowId?: number,
): Promise<number | undefined> {
  const groups = await queryGroups(rpc, windowId);
  if (groups) {
    const byTitle = groups.find(
      (group) =>
        group.title === record.groupTitle &&
        (windowId === undefined || group.windowId === windowId),
    );
    if (byTitle) return byTitle.id;

    const byId = groups.find(
      (group) =>
        group.id === record.groupId && (windowId === undefined || group.windowId === windowId),
    );
    if (byId) return byId.id;
    return undefined;
  }

  return record.groupId;
}

/**
 * 让一个 agent 新建的标签加入本运行分组。
 *
 * 只对传入的 tabId 调用 tabs.group，绝不移动用户已有标签。分组失败（Firefox
 * 限制、API 错误）时静默降级：标签仍记录在 tabIds 中，便于后续关闭。
 */
export async function addTabToAgentWorkspace(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
  tab: OpenedAgentTab,
): Promise<AgentWorkspaceRecord> {
  const next = withWorkspaceTab(record, tab.tabId);
  try {
    const existingGroupId = await resolveGroupId(rpc, record, tab.windowId);
    if (existingGroupId !== undefined) {
      await rpc.request('tabs.group', { tabIds: [tab.tabId], groupId: existingGroupId });
      return { ...next, groupId: existingGroupId };
    }

    const raw = await rpc.request('tabs.group', {
      tabIds: [tab.tabId],
      createProperties: tab.windowId !== undefined ? { windowId: tab.windowId } : {},
    });
    const groupId = extractGroupId(raw);
    if (groupId === undefined) return next;

    try {
      await rpc.request('tabGroups.update', {
        groupId,
        updateProperties: { title: record.groupTitle, color: AGENT_GROUP_COLOR },
      });
    } catch {
      // 建组成功但改名失败：保留 groupId，后续仍可收起/继续复用。
    }
    return { ...next, groupId };
  } catch {
    return next;
  }
}

export interface CloseAgentWorkspaceResult {
  record: AgentWorkspaceRecord;
  closedTabIds: number[];
}

/**
 * 关闭本运行记录的 agent 标签。
 *
 * 只处理 record.tabIds：先剔除已经关闭的标签，再为用户确认后的
 * tabs.remove 签发风险票据。删除失败时保留原记录，避免错误地认为已清理。
 */
export async function closeAgentWorkspaceTabs(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
): Promise<CloseAgentWorkspaceResult> {
  if (record.tabIds.length === 0) return { record, closedTabIds: [] };

  const existing: number[] = [];
  await Promise.all(
    record.tabIds.map(async (tabId) => {
      try {
        const tab = (await rpc.request('tabs.get', { tabId })) as Tab | undefined;
        if (tab?.id === tabId) existing.push(tabId);
      } catch {
        // 标签已被用户关闭：从记录中移除即可。
      }
    }),
  );
  existing.sort((a, b) => a - b);
  if (existing.length === 0) {
    // 记录中的标签都已不存在：直接清空记录，不发起删除请求。
    return { record: { ...record, tabIds: [] }, closedTabIds: [] };
  }

  try {
    await rpc.request('policy.approve', { riskLevel: 'high', targetIds: existing });
    await rpc.request('tabs.remove', { tabIds: existing });
    // 存在的标签已关闭，原本就不存在的标签也已自然消失。
    return { record: { ...record, tabIds: [] }, closedTabIds: existing };
  } catch {
    return { record, closedTabIds: [] };
  }
}

export interface CollapseAgentWorkspaceResult {
  record: AgentWorkspaceRecord;
  collapsed: boolean;
}

/**
 * 收起本运行分组。只更新 collapsed，不删除任何标签；
 * 分组不存在或 API 不可用时静默返回原记录。
 */
export async function collapseAgentWorkspaceGroup(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
): Promise<CollapseAgentWorkspaceResult> {
  try {
    const groupId = await resolveGroupId(rpc, record);
    if (groupId === undefined) return { record, collapsed: false };
    await rpc.request('tabGroups.update', {
      groupId,
      updateProperties: { collapsed: true },
    });
    return { record: { ...record, groupId }, collapsed: true };
  } catch {
    return { record, collapsed: false };
  }
}

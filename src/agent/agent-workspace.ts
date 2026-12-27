import type { IJsonRpcClient } from '@/shared/types';
import type { Tab, TabGroup } from '@/shared/types/browser';
import type { ToolCallRecord } from '@/shared/types/agent';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import { logger } from '@/shared/logger';

/** 分组标题前缀；重载后按完整标题识别本运行分组。 */
export const AGENT_GROUP_PREFIX = 'Agent · ';
/** Agent 分组的固定颜色，避免与用户手工分组混淆。 */
export const AGENT_GROUP_COLOR = 'blue';
/** 会话标题过长时截断，保持标签栏可读。 */
const MAX_GROUP_TITLE_LENGTH = 40;

export interface OpenedAgentTab {
  tabId: number;
  windowId?: number;
  url?: string;
  title?: string;
}

/** 只取首行并截断，避免把多行用户输入或超长标题塞进分组名。 */
function shorten(value: string, maxLength = MAX_GROUP_TITLE_LENGTH): string {
  const firstLine = value.split(/\r?\n/).find((line) => line.trim()) ?? value;
  const trimmed = firstLine.trim();
  return Array.from(trimmed).slice(0, maxLength).join('');
}

/**
 * 会话标识短哈希：同一会话的所有运行共享同一分组，不同会话不会因标题相同而串组。
 * 使用 FNV-1a，只用于生成可见标识，不承担安全职责。
 */
export function shortWorkspaceId(identity: string): string {
  let hash = 2166136261;
  for (let index = 0; index < identity.length; index += 1) {
    hash ^= identity.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).padStart(6, '0').slice(0, 6);
}

/**
 * 生成 Agent 分组标题：`Agent · <会话标题> · #<会话短哈希>`。
 *
 * 会话标题尚未生成时退回到首条用户消息（短标题），两者都没有时使用调用方
 * 提供的兜底文案。标题后缀保证不同会话即使短标题相同也不会互相入组。
 */
export function buildAgentGroupTitle(
  conversation: { title?: string; titleGenerated?: boolean } | undefined,
  userMessage: string | undefined,
  fallbackTitle: string,
  identity?: string,
): string {
  const generated = conversation?.titleGenerated === true;
  const conversationTitle = conversation?.title?.trim() ?? '';
  const fallbackBase = shorten(userMessage ?? '') || fallbackTitle.trim();
  const base = generated && conversationTitle ? conversationTitle : fallbackBase;
  const suffix = identity ? ` · #${shortWorkspaceId(identity)}` : '';
  return `${AGENT_GROUP_PREFIX}${shorten(base) || fallbackTitle}${suffix}`;
}

/** 从 tab_open 的工具结果中取出新标签；其他工具或失败结果返回 undefined。 */
export function extractOpenedAgentTab(record: ToolCallRecord): OpenedAgentTab | undefined {
  if (record.toolName !== 'tab_open' || record.result?.success !== true) return undefined;
  const data = record.result.data as
    { id?: unknown; windowId?: unknown; url?: unknown; title?: unknown } | undefined;
  if (!data || typeof data.id !== 'number' || !Number.isFinite(data.id)) return undefined;
  return {
    tabId: data.id,
    ...(typeof data.windowId === 'number' && Number.isFinite(data.windowId)
      ? { windowId: data.windowId }
      : {}),
    ...(typeof data.url === 'string' ? { url: data.url } : {}),
    ...(typeof data.title === 'string' ? { title: data.title } : {}),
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

type GroupQueryResult = { ok: true; groups: TabGroup[] } | { ok: false };

/** 查询分组；API 不可用时返回 ok:false（与「查询成功但没有匹配」区分）。 */
async function queryGroups(rpc: IJsonRpcClient, windowId?: number): Promise<GroupQueryResult> {
  try {
    const raw = await rpc.request('tabGroups.query', {
      queryInfo: windowId !== undefined ? { windowId } : {},
    });
    return Array.isArray(raw) ? { ok: true, groups: raw as TabGroup[] } : { ok: false };
  } catch (err) {
    logger.warn('[Workspace] 查询标签分组失败，按不可用降级', err);
    return { ok: false };
  }
}

/**
 * 在查询结果中匹配本运行分组。
 *
 * 默认优先精确标题（含会话短哈希），其次才用记录中的 groupId 兜底；
 * 关闭/恢复等安全敏感路径禁用 ID 兜底：浏览器重启后分组 ID 可能复用，
 * 只有标题仍匹配才允许认定「这是本运行的分组」。
 */
function matchGroup(
  groups: TabGroup[],
  record: AgentWorkspaceRecord,
  windowId?: number,
  allowIdFallback = true,
): TabGroup | undefined {
  const inWindow = (group: TabGroup) => windowId === undefined || group.windowId === windowId;
  const byTitle = groups.find((group) => group.title === record.groupTitle && inWindow(group));
  if (byTitle) return byTitle;
  if (!allowIdFallback || record.groupId === undefined) return undefined;
  return groups.find((group) => group.id === record.groupId && inWindow(group));
}

/** 严格按标题解析分组；查询失败、无标题匹配或窗口不符都返回 undefined。 */
async function resolveGroupByTitle(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
  windowId?: number,
): Promise<TabGroup | undefined> {
  const result = await queryGroups(rpc, windowId);
  if (!result.ok) return undefined;
  return matchGroup(result.groups, record, windowId, false);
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
    const query = await queryGroups(rpc, tab.windowId);
    const existing = query.ok ? matchGroup(query.groups, record, tab.windowId) : undefined;
    if (existing) {
      await rpc.request('tabs.group', { tabIds: [tab.tabId], groupId: existing.id });
      return { ...next, groupId: existing.id, windowId: existing.windowId };
    }

    // 查询失败时尝试记录中的旧 groupId；失败则继续尝试新建分组。
    if (!query.ok && record.groupId !== undefined) {
      try {
        await rpc.request('tabs.group', { tabIds: [tab.tabId], groupId: record.groupId });
        return {
          ...next,
          groupId: record.groupId,
          ...(record.windowId !== undefined
            ? { windowId: record.windowId }
            : tab.windowId !== undefined
              ? { windowId: tab.windowId }
              : {}),
        };
      } catch (err) {
        logger.warn('[Workspace] 复用已有分组失败，改为新建分组', err);
      }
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
    } catch (err) {
      // 建组成功但改名失败：保留 groupId，后续仍可收起/继续复用。
      logger.warn('[Workspace] 分组改名失败，保留默认标题', err);
    }
    return {
      ...next,
      groupId,
      ...(tab.windowId !== undefined ? { windowId: tab.windowId } : {}),
    };
  } catch (err) {
    logger.warn('[Workspace] 自动入组失败，按未分组处理', err);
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
 * 删除前必须逐项确认标签当前仍属于「按标题 + windowId 解析到的本运行分组」：
 * 浏览器重启/标签 id 复用后，陈旧记录里的数字 id 可能指向用户标签，此时只从
 * 记录中剔除，绝不删除。识别失败的标签也一并剔除，避免卡片继续展示无效记录。
 *
 * 这里的 high 票据仅覆盖分组校验后的目标，由用户在工作区卡片显式确认后触发；
 * 它不是 agent 工具调用的审批，也不扩大 agent 的工具/站点权限。
 */
export async function closeAgentWorkspaceTabs(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
): Promise<CloseAgentWorkspaceResult> {
  if (record.tabIds.length === 0) return { record, closedTabIds: [] };

  const tabs: Tab[] = [];
  await Promise.all(
    record.tabIds.map(async (tabId) => {
      try {
        const tab = (await rpc.request('tabs.get', { tabId })) as Tab | undefined;
        if (tab?.id === tabId) tabs.push(tab);
      } catch (err) {
        logger.warn(`[Workspace] 标签 ${tabId} 已不存在，从记录中剔除`, err);
      }
    }),
  );

  const groupIdByWindow = new Map<number, Promise<number | undefined>>();
  const resolveWindowGroup = (windowId: number) => {
    const cached = groupIdByWindow.get(windowId);
    if (cached) return cached;
    const pending = resolveGroupByTitle(rpc, record, windowId).then((group) => group?.id);
    groupIdByWindow.set(windowId, pending);
    return pending;
  };

  const verified: number[] = [];
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      const groupId = await resolveWindowGroup(tab.windowId);
      if (groupId === undefined) {
        logger.warn(`[Workspace] 标签 ${tab.id} 无法解析本运行分组，仅剔除记录`);
        return;
      }
      if (tab.groupId !== groupId) {
        logger.warn(`[Workspace] 标签 ${tab.id} 不在本运行分组，拒绝删除`);
        return;
      }
      verified.push(tab.id);
    }),
  );
  verified.sort((a, b) => a - b);

  if (verified.length === 0) {
    // 记录中的标签都已失效或不属于本运行分组：只清理记录，不发起删除。
    return { record: { ...record, tabIds: [] }, closedTabIds: [] };
  }

  try {
    await rpc.request('policy.approve', { riskLevel: 'high', targetIds: verified });
    await rpc.request('tabs.remove', { tabIds: verified });
    return { record: { ...record, tabIds: [] }, closedTabIds: verified };
  } catch (err) {
    logger.warn('[Workspace] 关闭 agent 标签失败，保留待清理记录', err);
    // 删除失败时保留仍通过分组校验的目标；未通过校验的标签已从记录中剔除。
    return { record: { ...record, tabIds: verified }, closedTabIds: [] };
  }
}

/**
 * 恢复持久化的工作区记录：分组必须仍按标题可解析，且每个标签仍在对应窗口中
 * 的本运行分组内。任何一项校验失败都从记录中剔除；全部失效时返回 null，
 * 避免陈旧记录在刷新后继续暴露可删除的标签。
 */
export async function restoreAgentWorkspace(
  rpc: IJsonRpcClient,
  record: AgentWorkspaceRecord,
): Promise<AgentWorkspaceRecord | null> {
  if (record.tabIds.length === 0) return null;

  const groupIdByWindow = new Map<number, Promise<number | undefined>>();
  const resolveWindowGroup = (windowId: number) => {
    const cached = groupIdByWindow.get(windowId);
    if (cached) return cached;
    const pending = resolveGroupByTitle(rpc, record, windowId).then((group) => group?.id);
    groupIdByWindow.set(windowId, pending);
    return pending;
  };

  const verified: Array<{ tabId: number; windowId: number; groupId: number }> = [];
  await Promise.all(
    record.tabIds.map(async (tabId) => {
      try {
        const tab = (await rpc.request('tabs.get', { tabId })) as Tab | undefined;
        if (tab?.id !== tabId) return;
        const groupId = await resolveWindowGroup(tab.windowId);
        if (groupId === undefined || tab.groupId !== groupId) return;
        verified.push({ tabId, windowId: tab.windowId, groupId });
      } catch (err) {
        logger.warn(`[Workspace] 恢复时标签 ${tabId} 不可用，从记录中剔除`, err);
      }
    }),
  );

  if (verified.length === 0) return null;
  verified.sort((a, b) => a.tabId - b.tabId);
  const primary = verified.find((item) => item.windowId === record.windowId) ?? verified[0]!;
  return {
    ...record,
    tabIds: verified.map((item) => item.tabId),
    groupId: primary.groupId,
    windowId: primary.windowId,
  };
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
    let windowId = record.windowId;
    if (windowId === undefined && record.tabIds.length > 0) {
      try {
        const tab = (await rpc.request('tabs.get', { tabId: record.tabIds[0] })) as Tab | undefined;
        windowId = tab?.windowId;
      } catch (err) {
        logger.warn('[Workspace] 收起分组时无法确定目标窗口', err);
      }
    }
    const group = await resolveGroupByTitle(rpc, record, windowId);
    if (!group) return { record, collapsed: false };
    await rpc.request('tabGroups.update', {
      groupId: group.id,
      updateProperties: { collapsed: true },
    });
    return { record: { ...record, groupId: group.id, windowId: group.windowId }, collapsed: true };
  } catch (err) {
    logger.warn('[Workspace] 收起分组失败，按不可用降级', err);
    return { record, collapsed: false };
  }
}

import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { ToolCallRecord } from '@/shared/types/agent';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import {
  AGENT_GROUP_COLOR,
  addTabToAgentWorkspace,
  buildAgentGroupTitle,
  closeAgentWorkspaceTabs,
  collapseAgentWorkspaceGroup,
  createAgentWorkspaceRecord,
  extractOpenedAgentTab,
  restoreAgentWorkspace,
  shortWorkspaceId,
  withWorkspaceTab,
} from '../agent-workspace';

function createRpc(): IJsonRpcClient {
  return {
    request: vi.fn(),
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  };
}

function record(overrides: Partial<AgentWorkspaceRecord> = {}): AgentWorkspaceRecord {
  return {
    groupTitle: 'Agent · 整理标签 · #abc123',
    tabIds: [1],
    windowId: 3,
    createdAt: 100,
    ...overrides,
  };
}

function group(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: 'Agent · 整理标签 · #abc123',
    windowId: 3,
    color: 'blue',
    collapsed: false,
    ...overrides,
  };
}

describe('buildAgentGroupTitle', () => {
  it('标题已生成时使用 Agent · 会话标题', () => {
    expect(
      buildAgentGroupTitle({ title: '整理工作标签', titleGenerated: true }, '忽略我', '新任务'),
    ).toBe('Agent · 整理工作标签');
  });

  it('带会话标识时追加短哈希，保证不同会话不串组', () => {
    const titleA = buildAgentGroupTitle(
      { title: '整理工作标签', titleGenerated: true },
      '',
      '新任务',
      'conversation-a',
    );
    const titleB = buildAgentGroupTitle(
      { title: '整理工作标签', titleGenerated: true },
      '',
      '新任务',
      'conversation-b',
    );
    expect(titleA).toBe(`Agent · 整理工作标签 · #${shortWorkspaceId('conversation-a')}`);
    expect(titleA).toMatch(/^Agent · .+ · #[a-z0-9]{6}$/);
    expect(titleA).not.toBe(titleB);
  });

  it('标题未生成时退回首条用户消息的短标题', () => {
    expect(
      buildAgentGroupTitle(
        { title: '新对话 2026/12/13', titleGenerated: false },
        '帮我整理一下工作标签\n第二行不要',
        '新任务',
      ),
    ).toBe('Agent · 帮我整理一下工作标签');
  });

  it('没有会话与用户消息时使用兜底文案', () => {
    expect(buildAgentGroupTitle(undefined, '', '新任务')).toBe('Agent · 新任务');
    expect(buildAgentGroupTitle(undefined, undefined, '新任务')).toBe('Agent · 新任务');
  });

  it('超长标题按字符截断，不破坏代理对', () => {
    const title = '😀'.repeat(50);
    const result = buildAgentGroupTitle({ title, titleGenerated: true }, '', '新任务');
    expect(Array.from(result)).toHaveLength('Agent · '.length + 40);
    expect(result.startsWith('Agent · 😀')).toBe(true);
  });
});

describe('extractOpenedAgentTab', () => {
  function recordFor(overrides: Partial<ToolCallRecord>): ToolCallRecord {
    return {
      toolName: 'tab_open',
      params: {},
      result: { success: true, data: { id: 7, windowId: 3 } },
      riskLevel: 'low',
      confirmed: true,
      timestamp: 1,
      ...overrides,
    };
  }

  it('从 tab_open 成功结果读取 tabId 与 windowId', () => {
    expect(extractOpenedAgentTab(recordFor({}))).toEqual({ tabId: 7, windowId: 3 });
  });

  it('缺少 windowId 时只返回 tabId', () => {
    expect(
      extractOpenedAgentTab(recordFor({ result: { success: true, data: { id: 7 } } })),
    ).toEqual({ tabId: 7 });
  });

  it('其他工具、失败结果或缺少 id 时忽略', () => {
    expect(extractOpenedAgentTab(recordFor({ toolName: 'tab_search' }))).toBeUndefined();
    expect(
      extractOpenedAgentTab(recordFor({ result: { success: false, error: 'nope' } })),
    ).toBeUndefined();
    expect(
      extractOpenedAgentTab(recordFor({ result: { success: true, data: {} } })),
    ).toBeUndefined();
    expect(
      extractOpenedAgentTab(recordFor({ result: { success: true, data: { id: '7' } } })),
    ).toBeUndefined();
  });
});

describe('工作区记录工具函数', () => {
  it('追加标签时去重并保持顺序', () => {
    const base = record({ tabIds: [1, 2] });
    expect(withWorkspaceTab(base, 3).tabIds).toEqual([1, 2, 3]);
    expect(withWorkspaceTab(base, 2)).toBe(base);
  });

  it('创建空的运行记录', () => {
    expect(createAgentWorkspaceRecord('Agent · X', 123)).toEqual({
      groupTitle: 'Agent · X',
      tabIds: [],
      createdAt: 123,
    });
  });
});

describe('addTabToAgentWorkspace', () => {
  it('首次打开标签时创建分组并命名/着色，记录窗口', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [];
      if (method === 'tabs.group') return { groupId: 42 };
      if (method === 'tabGroups.update') return { id: 42 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ tabIds: [] }), {
      tabId: 7,
      windowId: 3,
    });

    expect(result).toEqual({
      groupTitle: 'Agent · 整理标签 · #abc123',
      tabIds: [7],
      windowId: 3,
      createdAt: 100,
      groupId: 42,
    });
    // 只移动 agent 新建的标签，绝不带上用户已有标签
    expect(rpc.request).toHaveBeenCalledWith('tabs.group', {
      tabIds: [7],
      createProperties: { windowId: 3 },
    });
    expect(rpc.request).toHaveBeenCalledWith('tabGroups.update', {
      groupId: 42,
      updateProperties: { title: 'Agent · 整理标签 · #abc123', color: AGENT_GROUP_COLOR },
    });
  });

  it('tabs.group 直接返回数字时同样识别 groupId', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [];
      if (method === 'tabs.group') return 11;
      if (method === 'tabGroups.update') return {};
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record(), { tabId: 8 });
    expect(result.groupId).toBe(11);
    expect(rpc.request).toHaveBeenCalledWith('tabs.group', {
      tabIds: [8],
      createProperties: {},
    });
  });

  it('优先复用当前运行分组（按标题匹配，重载后 groupId 失效）', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') {
        return [
          group(90, { title: '其他分组' }),
          group(99, { windowId: 3 }),
          group(77, { windowId: 4 }),
        ];
      }
      if (method === 'tabs.group') return { groupId: 99 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ groupId: 17 }), {
      tabId: 8,
      windowId: 3,
    });

    expect(rpc.request).toHaveBeenCalledWith('tabGroups.query', {
      queryInfo: { windowId: 3 },
    });
    expect(rpc.request).toHaveBeenCalledWith('tabs.group', { tabIds: [8], groupId: 99 });
    expect(result.groupId).toBe(99);
    expect(result.windowId).toBe(3);
    expect(result.tabIds).toEqual([1, 8]);
  });

  it('用户改过分组标题时按记录的 ID 兜底复用', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') {
        return [group(17, { title: '用户重命名' })];
      }
      if (method === 'tabs.group') return { groupId: 17 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ groupId: 17 }), {
      tabId: 8,
      windowId: 3,
    });

    expect(rpc.request).toHaveBeenCalledWith('tabs.group', { tabIds: [8], groupId: 17 });
    expect(result.groupId).toBe(17);
  });

  it('分组 API 失败时静默降级：标签仍被记录但未分组', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockRejectedValue(new Error('tabGroups unavailable'));

    const result = await addTabToAgentWorkspace(rpc, record(), { tabId: 9 });

    expect(result).toEqual(record({ tabIds: [1, 9] }));
  });

  it('查询失败但记录中有旧 groupId 时仍尝试复用', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') throw new Error('query failed');
      if (method === 'tabs.group') return { groupId: 42 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ groupId: 42 }), { tabId: 8 });
    expect(rpc.request).toHaveBeenCalledWith('tabs.group', { tabIds: [8], groupId: 42 });
    expect(result.groupId).toBe(42);
  });

  it('建组成功但改名失败时保留 groupId，不影响记录', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [];
      if (method === 'tabs.group') return { groupId: 5 };
      if (method === 'tabGroups.update') throw new Error('rename failed');
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ tabIds: [] }), { tabId: 2 });
    expect(result.groupId).toBe(5);
    expect(result.tabIds).toEqual([2]);
  });

  it('建组结果缺少 groupId 时不伪造分组', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [];
      if (method === 'tabs.group') return {};
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ tabIds: [] }), { tabId: 2 });
    expect(result.groupId).toBeUndefined();
    expect(result.tabIds).toEqual([2]);
  });

  it('查询返回非数组时按不可用处理，并回退到记录窗口/旧 groupId', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return undefined;
      if (method === 'tabs.group') return { groupId: 42 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ groupId: 42, windowId: undefined }), {
      tabId: 8,
      windowId: 3,
    });
    expect(result.groupId).toBe(42);
    expect(result.windowId).toBe(3);
  });

  it('旧 groupId 复用失败时继续尝试新建分组', async () => {
    const rpc = createRpc();
    let groupCalls = 0;
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') throw new Error('query failed');
      if (method === 'tabs.group') {
        groupCalls += 1;
        if (groupCalls === 1) throw new Error('stale group');
        return { groupId: 7 };
      }
      if (method === 'tabGroups.update') return { id: 7 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await addTabToAgentWorkspace(rpc, record({ groupId: 42 }), {
      tabId: 8,
      windowId: 3,
    });
    expect(result.groupId).toBe(7);
  });
});

describe('closeAgentWorkspaceTabs', () => {
  it('只关闭仍属于本运行分组的记录标签，并为删除签发风险票据', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabs.get') {
        const tabId = (params as { tabId: number }).tabId;
        if (tabId === 99) throw new Error('No tab with id 99');
        return { id: tabId, groupId: 5, windowId: 3 };
      }
      if (method === 'policy.approve') return { success: true };
      if (method === 'tabs.remove') return { removedCount: 2 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [2, 1, 99] }));

    expect(rpc.request).toHaveBeenCalledWith('tabGroups.query', {
      queryInfo: { windowId: 3 },
    });
    expect(rpc.request).toHaveBeenCalledWith('policy.approve', {
      riskLevel: 'high',
      targetIds: [1, 2],
    });
    expect(rpc.request).toHaveBeenCalledWith('tabs.remove', { tabIds: [1, 2] });
    expect(result.closedTabIds).toEqual([1, 2]);
    expect(result.record.tabIds).toEqual([]);
  });

  it('P1 回归：陈旧记录复用 tabId 时，用户标签不在本运行分组则绝不删除', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(5)];
      // 浏览器重启后 12 号被用户标签复用，且不属于 agent 分组
      if (method === 'tabs.get') return { id: 12, groupId: 99, windowId: 3 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [12] }));

    expect(rpc.request).not.toHaveBeenCalledWith('policy.approve', expect.anything());
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
    expect(result.closedTabIds).toEqual([]);
    expect(result.record.tabIds).toEqual([]);
  });

  it('无法按标题解析本运行分组时只剔除记录，不删除标签', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [];
      if (method === 'tabs.get') return { id: 12, groupId: 99, windowId: 3 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [12] }));

    expect(rpc.request).not.toHaveBeenCalledWith('policy.approve', expect.anything());
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
    expect(result.record.tabIds).toEqual([]);
  });

  it('分组查询失败时只剔除记录，不删除标签', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') throw new Error('query failed');
      if (method === 'tabs.get') return { id: 12, groupId: 5, windowId: 3 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [12] }));
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
    expect(result.record.tabIds).toEqual([]);
  });

  it('同 groupId 但标题不匹配时拒绝删除，避免重启后 ID 复用误伤', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(5, { title: '用户自己的分组' })];
      if (method === 'tabs.get') return { id: 12, groupId: 5, windowId: 3 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [12], groupId: 5 }));
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
    expect(result.record.tabIds).toEqual([]);
  });

  it('只关闭通过校验的标签，用户分组里的记录标签被剔除', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabs.get') {
        const tabId = (params as { tabId: number }).tabId;
        return { id: tabId, groupId: tabId === 1 ? 5 : 99, windowId: 3 };
      }
      if (method === 'policy.approve') return { success: true };
      if (method === 'tabs.remove') return { removedCount: 1 };
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [1, 2] }));
    expect(rpc.request).toHaveBeenCalledWith('tabs.remove', { tabIds: [1] });
    expect(result.closedTabIds).toEqual([1]);
    expect(result.record.tabIds).toEqual([]);
  });

  it('没有记录标签时不发起查询、删除或票据请求', async () => {
    const rpc = createRpc();
    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [] }));
    expect(result).toEqual({ record: record({ tabIds: [] }), closedTabIds: [] });
    expect(rpc.request).not.toHaveBeenCalled();
  });

  it('标签都已被用户关闭时只清理记录', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockRejectedValue(new Error('gone'));

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [1] }));

    expect(result.closedTabIds).toEqual([]);
    expect(result.record.tabIds).toEqual([]);
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
  });

  it('删除失败时保留通过校验的记录，避免误报已清理', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabs.get') return { id: 1, groupId: 5, windowId: 3 };
      if (method === 'policy.approve') return { success: true };
      if (method === 'tabs.remove') throw new Error('remove failed');
      throw new Error(`unexpected ${method}`);
    });

    const result = await closeAgentWorkspaceTabs(rpc, record({ tabIds: [1] }));

    expect(result.closedTabIds).toEqual([]);
    expect(result.record.tabIds).toEqual([1]);
  });
});

describe('restoreAgentWorkspace', () => {
  it('校验分组与标签后恢复记录，并剔除已失效/不在分组中的标签', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabs.get') {
        const tabId = (params as { tabId: number }).tabId;
        if (tabId === 3) throw new Error('gone');
        return { id: tabId, groupId: tabId === 1 ? 5 : 99, windowId: 3 };
      }
      throw new Error(`unexpected ${method}`);
    });

    const result = await restoreAgentWorkspace(rpc, record({ tabIds: [1, 2, 3] }));

    expect(result).toEqual(record({ tabIds: [1], groupId: 5, windowId: 3 }));
  });

  it('分组无法按标题解析时返回 null，避免展示陈旧记录', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [];
      if (method === 'tabs.get') return { id: 1, groupId: 5, windowId: 3 };
      throw new Error(`unexpected ${method}`);
    });

    await expect(restoreAgentWorkspace(rpc, record())).resolves.toBeNull();
  });

  it('所有标签都不属于本运行分组时返回 null', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabs.get') return { id: 1, groupId: 99, windowId: 3 };
      throw new Error(`unexpected ${method}`);
    });

    await expect(restoreAgentWorkspace(rpc, record())).resolves.toBeNull();
  });

  it('恢复时记录窗口已变化则使用首个有效标签的窗口', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'tabGroups.query') return [group(5, { windowId: 4 })];
      if (method === 'tabs.get') {
        const tabId = (params as { tabId: number }).tabId;
        if (tabId === 2) return { id: 999, groupId: 5, windowId: 4 };
        return { id: tabId, groupId: 5, windowId: 4 };
      }
      throw new Error(`unexpected ${method}`);
    });

    const result = await restoreAgentWorkspace(rpc, record({ tabIds: [1, 2], windowId: 99 }));
    expect(result).toEqual(record({ tabIds: [1], groupId: 5, windowId: 4 }));
  });

  it('空记录直接返回 null', async () => {
    const rpc = createRpc();
    await expect(restoreAgentWorkspace(rpc, record({ tabIds: [] }))).resolves.toBeNull();
    expect(rpc.request).not.toHaveBeenCalled();
  });
});

describe('collapseAgentWorkspaceGroup', () => {
  it('按标题 + 记录窗口找到分组后只折叠，不删除标签', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabGroups.update') return { id: 5, collapsed: true };
      throw new Error(`unexpected ${method}`);
    });

    const result = await collapseAgentWorkspaceGroup(rpc, record({ groupId: 4 }));

    expect(rpc.request).toHaveBeenCalledWith('tabGroups.query', {
      queryInfo: { windowId: 3 },
    });
    expect(rpc.request).toHaveBeenCalledWith('tabGroups.update', {
      groupId: 5,
      updateProperties: { collapsed: true },
    });
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
    expect(result.collapsed).toBe(true);
    expect(result.record.groupId).toBe(5);
  });

  it('跨窗口同名分组不会命中记录窗口之外的分组', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(9, { windowId: 4 })];
      if (method === 'tabGroups.update') return { id: 9, collapsed: true };
      throw new Error(`unexpected ${method}`);
    });

    const result = await collapseAgentWorkspaceGroup(rpc, record());
    expect(rpc.request).not.toHaveBeenCalledWith('tabGroups.update', expect.anything());
    expect(result.collapsed).toBe(false);
  });

  it('记录缺少窗口时从首个标签解析窗口后再收起', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabs.get') return { id: 1, groupId: 5, windowId: 4 };
      if (method === 'tabGroups.query') return [group(5, { windowId: 4 })];
      if (method === 'tabGroups.update') return { id: 5, collapsed: true };
      throw new Error(`unexpected ${method}`);
    });

    const result = await collapseAgentWorkspaceGroup(rpc, record({ windowId: undefined }));
    expect(result.collapsed).toBe(true);
    expect(result.record.windowId).toBe(4);
  });

  it('分组不存在时静默返回原记录', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockResolvedValue([]);

    const original = record();
    const result = await collapseAgentWorkspaceGroup(rpc, original);

    expect(result.collapsed).toBe(false);
    expect(result.record).toBe(original);
    expect(rpc.request).not.toHaveBeenCalledWith('tabGroups.update', expect.anything());
  });

  it('折叠失败时静默降级', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockImplementation(async (method: string) => {
      if (method === 'tabGroups.query') return [group(5)];
      if (method === 'tabGroups.update') throw new Error('collapsed failed');
      throw new Error(`unexpected ${method}`);
    });

    const result = await collapseAgentWorkspaceGroup(rpc, record());
    expect(result.collapsed).toBe(false);
  });
});

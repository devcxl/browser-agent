import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { TabClassificationPlan } from '@/shared/types/tab-classification';
import {
  applyTabClassificationPlan,
  deriveTabClassificationStatus,
} from '../tab-classification-apply';

interface RpcTab {
  id: number;
  windowId?: number;
  pinned?: boolean;
  groupId?: number;
}

interface RpcGroup {
  id: number;
  title?: string;
  windowId?: number;
  color?: string;
}

function createRpc(handlers: {
  windowExists?: boolean;
  tabs?: RpcTab[];
  groups?: RpcGroup[];
  onGroup?: (params: Record<string, unknown>) => unknown;
  onUpdate?: (params: Record<string, unknown>) => unknown;
}) {
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    switch (method) {
      case 'windows.get':
        if (handlers.windowExists === false) throw new Error('No window with id');
        return { id: params?.windowId };
      case 'tabs.query':
        return handlers.tabs ?? [];
      case 'tabGroups.query':
        return handlers.groups ?? [];
      case 'tabs.group':
        return handlers.onGroup ? handlers.onGroup(params ?? {}) : { groupId: 99 };
      case 'tabGroups.update':
        return handlers.onUpdate ? handlers.onUpdate(params ?? {}) : { id: 99 };
      default:
        throw new Error(`unexpected RPC ${method}`);
    }
  });
  const rpc: IJsonRpcClient = {
    request,
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  };
  return { rpc, request };
}

function makePlan(overrides: Partial<TabClassificationPlan> = {}): TabClassificationPlan {
  return {
    windowId: 7,
    categories: ['工作', '学习'],
    groups: [
      {
        category: '工作',
        color: 'blue',
        tabIds: [1, 2],
        tabs: [
          { id: 1, title: '周报', hostname: 'docs.example.com' },
          { id: 2, title: '看板', hostname: 'board.example.com' },
        ],
      },
      {
        category: '学习',
        color: 'cyan',
        tabIds: [3],
        tabs: [{ id: 3, title: '算法题', hostname: 'study.example.org' }],
      },
    ],
    unclassified: [],
    failed: [],
    skipped: { pinned: 0, grouped: 0 },
    sentFields: ['hostname', 'title'],
    ...overrides,
  };
}

describe('applyTabClassificationPlan', () => {
  it('新建分组：先重新读取标签页，再新建并设置标题/颜色', async () => {
    const { rpc, request } = createRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
        { id: 3, windowId: 7, pinned: false, groupId: -1 },
      ],
      groups: [],
      onGroup: (params) =>
        params.groupId === undefined
          ? { groupId: (params.tabIds as number[] | undefined)?.[0] === 3 ? 22 : 21 }
          : {},
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result).toMatchObject({
      windowId: 7,
      groups: [
        expect.objectContaining({ status: 'success' }),
        expect.objectContaining({ status: 'success' }),
      ],
    });
    expect(result.windowMissing).toBeUndefined();
    expect(result.groups[0]).toMatchObject({
      category: '工作',
      status: 'success',
      reused: false,
      groupId: 21,
      appliedTabIds: [1, 2],
      skippedTabs: [],
    });
    expect(request).toHaveBeenCalledWith('windows.get', { windowId: 7 });
    expect(request).toHaveBeenCalledWith('tabs.query', { queryInfo: { windowId: 7 } });
    expect(request).toHaveBeenCalledWith('tabGroups.query', { queryInfo: { windowId: 7 } });
    expect(request).toHaveBeenCalledWith('tabs.group', {
      tabIds: [1, 2],
      createProperties: { windowId: 7 },
    });
    expect(request).toHaveBeenCalledWith('tabGroups.update', {
      groupId: 21,
      updateProperties: { title: '工作', color: 'blue' },
    });
    expect(deriveTabClassificationStatus(result)).toBe('applied');
  });

  it('同名标签组已存在时复用加入，不修改标题与颜色', async () => {
    const { rpc, request } = createRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
      groups: [{ id: 50, title: '工作', windowId: 7, color: 'red' }],
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    const work = result.groups.find((group) => group.category === '工作')!;
    expect(work).toMatchObject({
      status: 'success',
      reused: true,
      groupId: 50,
      appliedTabIds: [1, 2],
    });
    expect(request).toHaveBeenCalledWith('tabs.group', { tabIds: [1, 2], groupId: 50 });
    const updateCalls = request.mock.calls.filter(([method]) => method === 'tabGroups.update');
    expect(updateCalls.some(([, params]) => params?.groupId === 50)).toBe(false);
  });

  it('应用前重新核验：缺失、pinned、已分组、其他窗口的标签页被跳过', async () => {
    const { rpc, request } = createRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: true, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: 12 },
        { id: 3, windowId: 8, pinned: false, groupId: -1 },
      ],
      groups: [],
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result.groups[0]).toMatchObject({
      category: '工作',
      status: 'skipped',
      appliedTabIds: [],
      skippedTabs: [
        { tabId: 1, reason: 'pinned' },
        { tabId: 2, reason: 'grouped' },
      ],
    });
    expect(result.groups[1]).toMatchObject({
      category: '学习',
      status: 'skipped',
      appliedTabIds: [],
      skippedTabs: [{ tabId: 3, reason: 'other-window' }],
    });
    expect(request).not.toHaveBeenCalledWith('tabs.group', expect.anything());
    expect(result.groups.filter((group) => group.status === 'skipped')).toHaveLength(2);
    expect(deriveTabClassificationStatus(result)).toBe('partially-applied');
  });

  it('部分组失败不回滚已成功的组，也不自动重试', async () => {
    let workAttempts = 0;
    const { rpc, request } = createRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
        { id: 3, windowId: 7, pinned: false, groupId: -1 },
      ],
      groups: [],
      onGroup: (params) => {
        if ((params.tabIds as number[] | undefined)?.[0] === 1) {
          workAttempts += 1;
          throw new Error('group failed');
        }
        return { groupId: 22 };
      },
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(workAttempts).toBe(1);
    expect(result.groups[0]).toMatchObject({
      category: '工作',
      status: 'failed',
      appliedTabIds: [],
      error: 'group failed',
    });
    expect(result.groups[1]).toMatchObject({
      category: '学习',
      status: 'success',
      groupId: 22,
      appliedTabIds: [3],
    });
    expect(result.groups.filter((group) => group.status === 'failed')).toHaveLength(1);
    expect(result.groups.filter((group) => group.status === 'success')).toHaveLength(1);
    const groupCalls = request.mock.calls.filter(([method]) => method === 'tabs.group');
    expect(groupCalls).toHaveLength(2);
    expect(deriveTabClassificationStatus(result)).toBe('partially-applied');
  });

  it('目标窗口不存在时全部组失败且零变更', async () => {
    const { rpc, request } = createRpc({ windowExists: false });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result.windowMissing).toBe(true);
    expect(result.groups).toHaveLength(2);
    expect(result.groups.every((group) => group.status === 'failed' && group.error)).toBe(true);
    expect(result.groups.filter((group) => group.status === 'failed')).toHaveLength(2);
    expect(request).not.toHaveBeenCalledWith('tabs.group', expect.anything());
    expect(request).not.toHaveBeenCalledWith('tabGroups.update', expect.anything());
    expect(deriveTabClassificationStatus(result)).toBe('partially-applied');
  });

  it('新建组后设置标题/颜色失败记为组失败，但已入组标签仍记录', async () => {
    const { rpc } = createRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
      groups: [],
      onGroup: () => ({ groupId: 21 }),
      onUpdate: () => {
        throw new Error('update failed');
      },
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    const work = result.groups.find((group) => group.category === '工作')!;
    expect(work).toMatchObject({
      status: 'failed',
      groupId: 21,
      appliedTabIds: [1, 2],
      error: 'update failed',
    });
    expect(deriveTabClassificationStatus(result)).toBe('partially-applied');
  });
});

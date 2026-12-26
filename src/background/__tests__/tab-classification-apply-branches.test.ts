import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { TabClassificationPlan } from '@/shared/types/tab-classification';
import {
  applyTabClassificationPlan,
  deriveTabClassificationStatus,
} from '../tab-classification-apply';

interface RpcTab {
  id?: number;
  windowId?: number;
  pinned?: boolean;
  groupId?: number;
}

interface RpcGroup {
  id?: unknown;
  title?: unknown;
  windowId?: number;
}

function makeRpc(handlers: {
  window?: () => unknown;
  tabs?: () => unknown;
  groups?: () => unknown;
  onGroup?: (params: Record<string, unknown>) => unknown;
  onUpdate?: (params: Record<string, unknown>) => unknown;
}): IJsonRpcClient {
  return {
    request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      switch (method) {
        case 'windows.get':
          return handlers.window ? handlers.window() : { id: 7 };
        case 'tabs.query':
          return handlers.tabs ? handlers.tabs() : [];
        case 'tabGroups.query':
          return handlers.groups ? handlers.groups() : [];
        case 'tabs.group':
          return handlers.onGroup ? handlers.onGroup(params ?? {}) : { groupId: 99 };
        case 'tabGroups.update':
          return handlers.onUpdate ? handlers.onUpdate(params ?? {}) : {};
        default:
          throw new Error(`unexpected RPC ${method}`);
      }
    }),
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  } as unknown as IJsonRpcClient;
}

function makePlan(overrides: Partial<TabClassificationPlan> = {}): TabClassificationPlan {
  return {
    windowId: 7,
    categories: ['工作'],
    groups: [
      {
        category: '工作',
        color: 'blue',
        tabIds: [1],
        tabs: [{ id: 1, title: '周报', hostname: 'docs.example.com' }],
      },
    ],
    unclassified: [],
    failed: [],
    skipped: { pinned: 0, grouped: 0 },
    sentFields: ['hostname', 'title'],
    ...overrides,
  };
}

describe('applyTabClassificationPlan 分支边界', () => {
  it('窗口返回空值时标记 windowMissing 并把所有组记为失败', async () => {
    const rpc = makeRpc({ window: () => null });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result).toMatchObject({
      windowId: 7,
      windowMissing: true,
      appliedGroupCount: 0,
      skippedGroupCount: 0,
      failedGroupCount: 1,
    });
    expect(result.groups[0]).toMatchObject({ status: 'failed', error: 'window-missing' });
  });

  it('tabs.query 返回 null 时按空列表处理，全部标签记为 missing 并跳过该组', async () => {
    const rpc = makeRpc({ tabs: () => null });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result.groups[0]).toMatchObject({
      status: 'skipped',
      appliedTabIds: [],
      skippedTabs: [{ tabId: 1, reason: 'missing' }],
    });
  });

  it('错误消息归一化：空 Error 与非字符串回退为应用失败，字符串错误原样保留', async () => {
    const emptyError = await applyTabClassificationPlan(
      makeRpc({
        tabs: () => {
          throw new Error('   ');
        },
      }),
      makePlan(),
    );
    expect(emptyError.groups[0]?.error).toBe('应用失败');

    const stringError = await applyTabClassificationPlan(
      makeRpc({
        tabs: () => {
          throw 'rpc down';
        },
      }),
      makePlan(),
    );
    expect(stringError.groups[0]?.error).toBe('rpc down');

    const nonString = await applyTabClassificationPlan(
      makeRpc({
        tabs: () => {
          throw 42;
        },
      }),
      makePlan(),
    );
    expect(nonString.groups[0]?.error).toBe('应用失败');
  });

  it('tabGroups.query 失败时 fail closed，不尝试建组', async () => {
    const onGroup = vi.fn();
    const rpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () => {
        throw new Error('groups unavailable');
      },
      onGroup,
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result.groups[0]).toMatchObject({ status: 'failed', error: 'groups unavailable' });
    expect(onGroup).not.toHaveBeenCalled();
  });

  it('忽略无 id 标签页，并正确区分 other-window / pinned / grouped 跳过原因', async () => {
    const rpc = makeRpc({
      tabs: () =>
        [
          { windowId: 7 },
          { id: 1, windowId: 8, pinned: false, groupId: -1 },
          { id: 2, windowId: 7, pinned: true, groupId: -1 },
          { id: 3, windowId: 7, pinned: false, groupId: 5 },
        ] satisfies RpcTab[],
      groups: () => [],
      onGroup: () => ({ groupId: 99 }),
    });

    const result = await applyTabClassificationPlan(
      rpc,
      makePlan({
        groups: [
          {
            category: '工作',
            color: 'blue',
            tabIds: [1, 2, 3, 4],
            tabs: [],
          },
        ],
      }),
    );

    expect(result.groups[0]).toMatchObject({
      status: 'skipped',
      skippedTabs: [
        { tabId: 1, reason: 'other-window' },
        { tabId: 2, reason: 'pinned' },
        { tabId: 3, reason: 'grouped' },
        { tabId: 4, reason: 'missing' },
      ],
    });
  });

  it('同名组缺少合法 id/title 时不复用，改为新建', async () => {
    const onGroup = vi.fn(() => ({ groupId: 88 }));
    const rpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () =>
        [
          { id: 'not-a-number', title: '工作' },
          { id: 5, title: 123 },
        ] satisfies RpcGroup[],
      onGroup,
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result.groups[0]).toMatchObject({ status: 'success', reused: false, groupId: 88 });
    expect(onGroup).toHaveBeenCalledWith(
      expect.objectContaining({ createProperties: { windowId: 7 } }),
    );
  });

  it('tabs.group 返回非有限 groupId 时记为失败', async () => {
    const rpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () => [],
      onGroup: () => ({ groupId: 'bad' }),
    });
    const badType = await applyTabClassificationPlan(rpc, makePlan());
    expect(badType.groups[0]).toMatchObject({
      status: 'failed',
      error: 'tabs.group 未返回 groupId',
    });

    const infiniteRpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () => [],
      onGroup: () => ({ groupId: Number.POSITIVE_INFINITY }),
    });
    const infinite = await applyTabClassificationPlan(infiniteRpc, makePlan());
    expect(infinite.groups[0]).toMatchObject({
      status: 'failed',
      error: 'tabs.group 未返回 groupId',
    });
  });

  it('新建组后设置标题/颜色失败时记为失败并保留 groupId，不回滚', async () => {
    const rpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () => [],
      onGroup: () => ({ groupId: 66 }),
      onUpdate: () => {
        throw new Error('update failed');
      },
    });

    const result = await applyTabClassificationPlan(rpc, makePlan());

    expect(result.groups[0]).toMatchObject({
      status: 'failed',
      reused: false,
      groupId: 66,
      appliedTabIds: [1],
      error: 'update failed',
    });
  });

  it('复用组或新建组的 tabs.group 调用失败时记为失败', async () => {
    const reuseRpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () => [{ id: 12, title: '工作' }],
      onGroup: () => {
        throw new Error('reuse failed');
      },
    });
    const reused = await applyTabClassificationPlan(reuseRpc, makePlan());
    expect(reused.groups[0]).toMatchObject({
      status: 'failed',
      reused: false,
      error: 'reuse failed',
    });

    const createRpc = makeRpc({
      tabs: () => [{ id: 1, windowId: 7, pinned: false, groupId: -1 }],
      groups: () => [],
      onGroup: () => {
        throw new Error('create failed');
      },
    });
    const created = await applyTabClassificationPlan(createRpc, makePlan());
    expect(created.groups[0]).toMatchObject({ status: 'failed', error: 'create failed' });
  });

  it('deriveTabClassificationStatus 对窗口缺失/跳过组/跳过标签均判为部分应用', () => {
    expect(
      deriveTabClassificationStatus({
        windowId: 7,
        windowMissing: true,
        groups: [],
        appliedGroupCount: 0,
        skippedGroupCount: 0,
        failedGroupCount: 0,
      }),
    ).toBe('partially-applied');
    expect(
      deriveTabClassificationStatus({
        windowId: 7,
        groups: [
          {
            category: '工作',
            color: 'blue',
            status: 'skipped',
            reused: false,
            appliedTabIds: [],
            skippedTabs: [{ tabId: 1, reason: 'missing' }],
          },
        ],
        appliedGroupCount: 0,
        skippedGroupCount: 1,
        failedGroupCount: 0,
      }),
    ).toBe('partially-applied');
    expect(
      deriveTabClassificationStatus({
        windowId: 7,
        groups: [
          {
            category: '工作',
            color: 'blue',
            status: 'success',
            reused: false,
            appliedTabIds: [1],
            skippedTabs: [{ tabId: 2, reason: 'pinned' }],
          },
        ],
        appliedGroupCount: 1,
        skippedGroupCount: 0,
        failedGroupCount: 0,
      }),
    ).toBe('partially-applied');
  });
});

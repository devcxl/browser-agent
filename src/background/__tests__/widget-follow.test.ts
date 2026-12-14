import { describe, expect, it, vi } from 'vitest';
import { WidgetFollowController } from '../widget-follow';
import {
  WidgetTabSessionStore,
  handleWidgetTabSessionMessage,
  type WidgetTabSessionRecord,
} from '../widget-session';
import { WIDGET_TAB_SESSION_PATCH } from '@/shared/widget-session';

function createStore(tokens = ['tok-1', 'tok-2', 'tok-3', 'tok-4']): WidgetTabSessionStore {
  let index = 0;
  return new WidgetTabSessionStore(
    null,
    () => 100 + index,
    () => tokens[index++] ?? `tok-${index}`,
  );
}

interface FakeTab {
  id: number;
  windowId?: number;
  url: string;
  title?: string;
  active: boolean;
  status?: 'loading' | 'complete';
}

function createHarness() {
  const store = createStore();
  const tabs = new Map<number, FakeTab>();
  tabs.set(10, {
    id: 10,
    windowId: 1,
    url: 'https://shop-a.test/',
    title: 'A',
    active: true,
    status: 'complete',
  });
  const notifications: Array<{ tabId: number; session: unknown; options?: { reload?: boolean } }> = [];
  const controller = new WidgetFollowController({
    store,
    tabs: {
      get: vi.fn(async (tabId: number) => {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error('missing');
        return tab;
      }),
    },
    getSettings: async () => ({ enabled: true, blacklist: [] }),
    notifyTab: (tabId, session, options) => notifications.push({ tabId, session, options }),
    now: () => 500,
  });
  return { store, tabs, notifications, controller };
}

const OPEN_INFO = {
  runId: 'run-1',
  conversationId: 'conv-1',
  tabId: 20,
  windowId: 1,
  url: 'https://shop-b.test/item',
  title: 'B',
  active: true,
  sourceTabId: 10,
  sourceEmbedded: true,
};

async function setupSource(
  store: WidgetTabSessionStore,
  patch: { conversationId?: string | null; open?: boolean } = {},
) {
  return store.patch(10, {
    conversationId: 'conv-1',
    open: true,
    ...patch,
  });
}

describe('前台新标签跟随（#449）', () => {
  it('任务前台新开且加载完成仍在前台：迁移会话与开合，原页只留球并保留可接回入口', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      title: 'B',
      active: true,
      status: 'complete',
    });

    controller.handleOpenedTab(OPEN_INFO);
    expect(controller.getStats().pending).toBe(1);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);

    const source = await store.get(10);
    const target = await store.get(20);
    expect(source).toMatchObject({ conversationId: 'conv-1', open: false });
    expect(target).toMatchObject({ conversationId: 'conv-1', open: true });
    expect(notifications).toHaveLength(2);
    expect(notifications[0]?.tabId).toBe(10);
    expect(notifications[0]?.session).toMatchObject({ conversationId: 'conv-1', open: false });
    expect(notifications[0]?.options).toEqual({ reload: true });
    expect(notifications[1]?.tabId).toBe(20);
    expect(notifications[1]?.session).toMatchObject({ conversationId: 'conv-1', open: true });
    expect(controller.getStats()).toMatchObject({ pending: 0, migrated: 1, cancelled: 0 });

    // 重复 complete 事件不重复迁移、不重复通知
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(notifications).toHaveLength(2);
    expect(controller.getStats().migrated).toBe(1);
  });

  it('原页已收起时，新页保持收起（不自动展开）', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store, { open: false });
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect((await store.get(10))?.open).toBe(false);
    expect(await store.get(20)).toMatchObject({ conversationId: 'conv-1', open: false });
    expect(notifications.every((n) => (n.session as { open: boolean }).open === false)).toBe(true);
  });

  it('后台开页不登记，之后手动激活也不补触发', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, active: false });
    expect(controller.getStats()).toMatchObject({ pending: 0, ignored: 1 });
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect((await store.get(10))?.open).toBe(true);
    expect(await store.get(20)).toBeNull();
    expect(notifications).toHaveLength(0);
  });

  it('手动开页/仅激活旧标签没有待交接记录，门计数保持原会话', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    // 手动打开的标签（不经过 handleOpenedTab），完成后不迁移
    tabs.set(30, {
      id: 30,
      windowId: 1,
      url: 'https://shop-a.test/other',
      active: true,
      status: 'complete',
    });
    await expect(controller.handleTabUpdated(30, { status: 'complete' })).resolves.toBe(false);
    // 仅激活旧标签也不是创建事件
    const oldTab = tabs.get(10)!;
    oldTab.active = true;
    await expect(controller.handleTabUpdated(10, { status: 'complete' })).resolves.toBe(false);
    expect((await store.get(10))?.open).toBe(true);
    expect(notifications).toHaveLength(0);
    expect(controller.getStats().migrated).toBe(0);
  });

  it('用户在加载完成前切走：取消迁移且后续切回也不补触发', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: false,
      status: 'complete',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    // 之后切回新标签并再次触发 complete 也不迁移
    tabs.get(20)!.active = true;
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect((await store.get(10))?.open).toBe(true);
    expect(await store.get(20)).toBeNull();
    expect(notifications).toHaveLength(0);
    expect(controller.getStats()).toMatchObject({ migrated: 0, cancelled: 1 });
  });

  it('仍加载中、受限页、被浮窗黑名单禁用时都不迁移', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'loading' })).resolves.toBe(false);
    tabs.get(20)!.status = 'complete';
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect((await store.get(10))?.open).toBe(false);

    // 受限页：重新准备一次
    await setupSource(store, { open: true });
    tabs.set(21, {
      id: 21,
      windowId: 1,
      url: 'chrome://settings',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 21, sourceTabId: 10 });
    await expect(controller.handleTabUpdated(21, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(21)).toBeNull();

    // 黑名单页面：不迁移
    const blacklistedStore = createStore();
    await blacklistedStore.patch(10, { conversationId: 'conv-1', open: true });
    const blacklistedTabs = new Map<number, FakeTab>([
      [
        22,
        {
          id: 22,
          windowId: 1,
          url: 'https://blocked.test/',
          active: true,
          status: 'complete',
        },
      ],
    ]);
    const notes: unknown[] = [];
    const blacklisted = new WidgetFollowController({
      store: blacklistedStore,
      tabs: { get: async (id) => blacklistedTabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: ['blocked.test'] }),
      notifyTab: (_tabId, session) => notes.push(session),
    });
    blacklisted.handleOpenedTab({ ...OPEN_INFO, tabId: 22, sourceTabId: 10 });
    await expect(blacklisted.handleTabUpdated(22, { status: 'complete' })).resolves.toBe(false);
    expect(await blacklistedStore.get(22)).toBeNull();
    expect((await blacklistedStore.get(10))?.open).toBe(true);

    // 配置读取失败保守不迁移
    const failingSettings = new WidgetFollowController({
      store,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => {
        throw new Error('storage down');
      },
      notifyTab: () => {},
    });
    tabs.set(23, {
      id: 23,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    failingSettings.handleOpenedTab({ ...OPEN_INFO, tabId: 23, sourceTabId: 10 });
    await expect(failingSettings.handleTabUpdated(23, { status: 'complete' })).resolves.toBe(false);
    expect(notifications.every((n) => n.tabId !== 23)).toBe(true);
  });

  it('目标页已有其他会话或已展开面板时不覆盖，原会话入口保留', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    await store.patch(20, { conversationId: 'conv-other', open: false });
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(20)).toMatchObject({ conversationId: 'conv-other', open: false });
    expect(await store.get(10)).toMatchObject({ conversationId: 'conv-1', open: true });
    expect(notifications).toHaveLength(0);

    // 目标页用户已展开空白面板也不抢占
    await store.patch(21, { conversationId: null, open: true });
    tabs.set(21, {
      id: 21,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 21 });
    await expect(controller.handleTabUpdated(21, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(21)).toMatchObject({ conversationId: null, open: true });
    expect(await store.get(10)).toMatchObject({ conversationId: 'conv-1', open: true });
  });

  it('原标签仍在但已切换其他会话或已关闭时，不把旧会话搬走', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    await store.patch(10, { conversationId: 'conv-changed', open: true });
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(20)).toBeNull();
    expect(notifications).toHaveLength(0);

    // 来源标签记录不存在
    await store.remove(10);
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 21 });
    tabs.set(21, {
      id: 21,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    await expect(controller.handleTabUpdated(21, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(21)).toBeNull();
  });

  it('主界面控制（非内嵌浮窗）时不迁移也不额外展开浮窗', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, sourceEmbedded: false });
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(20)).toBeNull();
    expect((await store.get(10))?.open).toBe(true);
    expect(notifications).toHaveLength(0);
    expect(controller.getStats()).toMatchObject({ pending: 0, migrated: 0, ignored: 1 });
  });

  it('来源不可核实、标签关闭/移动窗口/加载失败时取消且不通知', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);

    // 来源标签缺失（没有 sourceTabId）
    controller.handleOpenedTab({ ...OPEN_INFO, sourceTabId: undefined });
    expect(controller.getStats().ignored).toBe(1);

    // 目标标签获取失败
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 24 });
    await expect(controller.handleTabUpdated(24, { status: 'complete' })).resolves.toBe(false);

    // 移动到其他窗口
    tabs.set(25, {
      id: 25,
      windowId: 2,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 25 });
    await expect(controller.handleTabUpdated(25, { status: 'complete' })).resolves.toBe(false);

    // 标签被移除清理 pending
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 26 });
    controller.handleTabRemoved(26);
    expect(controller.getStats().pending).toBe(0);

    // 关闭未登记标签不改变取消计数
    controller.handleTabRemoved(999);
    expect((await store.get(10))?.open).toBe(true);
    expect(notifications).toHaveLength(0);
  });

  it('用户在原页主动点球接回：收起另一承载页，同会话同时只展开一处', async () => {
    const { store } = createHarness();
    await store.patch(10, { conversationId: 'conv-1', open: false });
    await store.patch(20, { conversationId: 'conv-1', open: true });
    await store.patch(30, { conversationId: 'conv-2', open: true });
    const closed: WidgetTabSessionRecord[] = [];

    const result = await handleWidgetTabSessionMessage(
      store,
      {
        type: WIDGET_TAB_SESSION_PATCH,
        token: (await store.get(10))!.token,
        open: true,
        conversationId: 'conv-1',
      },
      { id: 'ext', tab: { id: 10 } },
      'ext',
      (record) => closed.push(record),
    );

    expect(result).toMatchObject({
      session: { conversationId: 'conv-1', open: true },
    });
    expect((await store.get(20))?.open).toBe(false);
    // 其他会话不受影响
    expect((await store.get(30))?.open).toBe(true);
    expect(closed.map((record) => record.tabId)).toEqual([20]);
  });

  it('补齐非法标签身份、缺失窗口、目标身份漂移与存储异常分支', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    // tabId 非法或与来源相同：忽略
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: Number.NaN });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 10, sourceTabId: 10 });
    expect(controller.getStats().ignored).toBe(2);

    // 未提供 windowId 也能迁移
    tabs.set(20, {
      id: 20,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, windowId: undefined });
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect(notifications).toHaveLength(2);

    // 实时标签 id 不一致 / 仍在加载：取消
    await setupSource(store, { open: true });
    tabs.set(21, {
      id: 99,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 21 });
    await expect(controller.handleTabUpdated(21, { status: 'complete' })).resolves.toBe(false);

    tabs.set(22, {
      id: 22,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 22 });
    await expect(controller.handleTabUpdated(22, { status: 'complete' })).resolves.toBe(false);

    // 读取来源记录抛错：保守取消
    const throwingStore = createStore();
    await throwingStore.patch(10, { conversationId: 'conv-1', open: true });
    const failing = new WidgetFollowController({
      store: {
        ...throwingStore,
        get: async () => {
          throw new Error('store down');
        },
        transfer: (params: Parameters<WidgetTabSessionStore['transfer']>[0]) =>
          throwingStore.transfer(params),
      } as unknown as WidgetTabSessionStore,
      tabs: { get: async () => tabs.get(20)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      notifyTab: () => {},
    });
    failing.handleOpenedTab({ ...OPEN_INFO, tabId: 20 });
    tabs.set(23, {
      id: 23,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    failing.handleOpenedTab({ ...OPEN_INFO, tabId: 23 });
    await expect(failing.handleTabUpdated(23, { status: 'complete' })).resolves.toBe(false);
  });

  it('transfer 对相同标签与缺失来源保守返回未迁移', async () => {
    const store = createStore();
    await store.patch(10, { conversationId: 'conv-1', open: true });
    await expect(
      store.transfer({ fromTabId: 10, toTabId: 10, conversationId: 'conv-1' }),
    ).resolves.toMatchObject({ migrated: false });
    await expect(
      store.transfer({ fromTabId: 99, toTabId: 20, conversationId: 'conv-1' }),
    ).resolves.toMatchObject({ migrated: false, source: null });
    // 来源会话不匹配也拒绝
    await expect(
      store.transfer({ fromTabId: 10, toTabId: 20, conversationId: 'conv-other' }),
    ).resolves.toMatchObject({ migrated: false });
  });

  it('迁移后原页可再次主动接回并显示同一会话', async () => {
    const { store, tabs, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await controller.handleTabUpdated(20, { status: 'complete' });
    const source = await store.get(10);
    expect(source).toMatchObject({ conversationId: 'conv-1', open: false });
    // 点球：patch open=true，后台会收起 20
    await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_PATCH, token: source!.token, open: true },
      { id: 'ext', tab: { id: 10 } },
      'ext',
    );
    expect((await store.get(10))?.open).toBe(true);
    expect((await store.get(20))?.open).toBe(false);
  });
});

describe('前台新标签跟随安全加固（#449 复审）', () => {
  async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('仅显式 status=complete 才处理，无 status 更新忽略', async () => {
    const { store, tabs, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await flush();
    await expect(controller.handleTabUpdated(20, {})).resolves.toBe(false);
    await expect(controller.handleTabUpdated(20, { status: 'loading' })).resolves.toBe(false);
    expect(controller.getStats().pending).toBe(1);
    tabs.get(20)!.status = 'complete';
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect(controller.getStats()).toMatchObject({ pending: 0, migrated: 1 });
  });

  it('加载完成前切换标签或窗口失焦立即取消 pending；切回不补触发', async () => {
    const { store, tabs, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    controller.handleOpenedTab(OPEN_INFO);
    controller.handleTabActivated({ tabId: 10, windowId: 1 });
    expect(controller.getStats()).toMatchObject({ pending: 0, cancelled: 1 });
    tabs.get(20)!.status = 'complete';
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(await store.get(20)).toBeNull();

    // 激活目标自身不取消；窗口失焦（-1）取消
    await setupSource(store, { open: true });
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 21 });
    tabs.set(21, {
      id: 21,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    controller.handleTabActivated({ tabId: 21, windowId: 1 });
    expect(controller.getStats().pending).toBe(1);
    controller.handleWindowFocusChanged(-1);
    expect(controller.getStats()).toMatchObject({ pending: 0, cancelled: 2 });

    // 切到其他窗口取消；同窗口保持
    controller.handleOpenedTab({ ...OPEN_INFO, tabId: 22 });
    tabs.set(22, {
      id: 22,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    controller.handleWindowFocusChanged(1);
    expect(controller.getStats().pending).toBe(1);
    controller.handleWindowFocusChanged(2);
    expect(controller.getStats()).toMatchObject({ pending: 0, cancelled: 3 });
  });

  it('登记时标签已 complete 的快速情况自动完成核验与迁移', async () => {
    const { store, tabs, notifications, controller } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    controller.handleOpenedTab(OPEN_INFO);
    await flush();
    await flush();
    expect(controller.getStats()).toMatchObject({ pending: 0, migrated: 1 });
    expect((await store.get(10))?.open).toBe(false);
    expect((await store.get(20))?.conversationId).toBe('conv-1');
    expect(notifications).toHaveLength(2);
  });

  it('迁移前探测目标 content script 可接收/可挂载，失败取消', async () => {
    const store = createStore();
    await store.patch(10, { conversationId: 'conv-1', open: true });
    const tabs = new Map<number, FakeTab>([
      [
        20,
        {
          id: 20,
          windowId: 1,
          url: 'https://shop-b.test/item',
          active: true,
          status: 'complete',
        },
      ],
    ]);
    const canDisplayTab = vi.fn(async () => false);
    const controller = new WidgetFollowController({
      store,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      canDisplayTab,
      notifyTab: () => {},
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(canDisplayTab).toHaveBeenCalledWith(20);
    expect((await store.get(10))?.open).toBe(true);
    expect(await store.get(20)).toBeNull();

    // 探测抛错同样取消
    const throwingStore = createStore();
    await throwingStore.patch(10, { conversationId: 'conv-1', open: true });
    const failing = new WidgetFollowController({
      store: throwingStore,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      canDisplayTab: async () => {
        throw new Error('tab gone');
      },
      notifyTab: () => {},
    });
    failing.handleOpenedTab(OPEN_INFO);
    await expect(failing.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect((await throwingStore.get(10))?.open).toBe(true);
  });

  it('最终迁移前复核控制端代次/来源，失配或来源缺失取消', async () => {
    const { store, tabs, notifications } = createHarness();
    await setupSource(store);
    tabs.set(20, {
      id: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'complete',
    });
    const verifyControl = vi.fn(async () => false);
    const checking = new WidgetFollowController({
      store,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      verifyControl,
      notifyTab: () => {},
    });
    checking.handleOpenedTab({ ...OPEN_INFO, controlEpoch: 1 });
    await expect(checking.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(verifyControl).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'run-1',
        controlEpoch: 1,
        sourceTabId: 10,
        targetTabId: 20,
      }),
    );
    expect((await store.get(10))?.open).toBe(true);

    // verifyControl 存在但事件未携带代次（来源不明）：取消
    const missingEpoch = new WidgetFollowController({
      store,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      verifyControl: async () => true,
      notifyTab: () => {},
    });
    missingEpoch.handleOpenedTab(OPEN_INFO);
    await expect(missingEpoch.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);

    // 代次匹配则迁移
    const ok = new WidgetFollowController({
      store,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      verifyControl: async () => true,
      notifyTab: (tabId, session, options) => notifications.push({ tabId, session, options }),
    });
    ok.handleOpenedTab({ ...OPEN_INFO, controlEpoch: 2 });
    await expect(ok.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect((await store.get(10))?.open).toBe(false);

    // verifyControl 抛错保守取消；其他窗口的标签激活不影响本窗口 pending
    await setupSource(store, { open: true });
    const throwing = new WidgetFollowController({
      store,
      tabs: { get: async (id) => tabs.get(id)! },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      verifyControl: async () => {
        throw new Error('control down');
      },
      notifyTab: () => {},
    });
    tabs.set(21, {
      id: 21,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
      status: 'loading',
    });
    throwing.handleOpenedTab({ ...OPEN_INFO, tabId: 21, controlEpoch: 3 });
    await flush();
    throwing.handleTabActivated({ tabId: 99, windowId: 2 });
    expect(throwing.getStats().pending).toBe(1);
    tabs.get(21)!.status = 'complete';
    await expect(throwing.handleTabUpdated(21, { status: 'complete' })).resolves.toBe(false);
    expect((await store.get(10))?.open).toBe(true);
  });

  it('同会话已有存活主界面时取消新标签跟随，避免出现第二入口', async () => {
    const store = createStore();
    await setupSource(store);
    const tabs = new Map<number, FakeTab>([
      [
        10,
        { id: 10, windowId: 1, url: 'https://shop-a.test/', title: 'A', active: true, status: 'complete' },
      ],
      [
        20,
        { id: 20, windowId: 1, url: 'https://shop-b.test/item', title: 'B', active: true, status: 'complete' },
      ],
    ]);
    const hasActiveMain = vi.fn(async () => true);
    const notifications: unknown[] = [];
    const controller = new WidgetFollowController({
      store,
      tabs: { get: vi.fn(async (id: number) => tabs.get(id)!) },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      notifyTab: (tabId, session, options) => notifications.push({ tabId, session, options }),
      hasActiveMain,
      now: () => 500,
    });
    controller.handleOpenedTab(OPEN_INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
    expect(hasActiveMain).toHaveBeenCalledWith('conv-1');
    expect(notifications).toEqual([]);
    expect(await store.get(20)).toBeNull();
    const failed = new WidgetFollowController({
      store,
      tabs: { get: vi.fn(async (id: number) => tabs.get(id)!) },
      getSettings: async () => ({ enabled: true, blacklist: [] }),
      notifyTab: (tabId, session, options) => notifications.push({ tabId, session, options }),
      hasActiveMain: async () => {
        throw new Error('check failed');
      },
      now: () => 500,
    });
    failed.handleOpenedTab(OPEN_INFO);
    await expect(failed.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(false);
  });
});

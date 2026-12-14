import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SplitView } from '../split-view';
import { PageTargets } from '../page-targets';
import type { PageTargetBinding } from '@/shared/types/page-target';

const CHAT_BASE = 'chrome-extension://ext/sidepanel.html';

function tab(overrides: Record<string, unknown> = {}) {
  return {
    id: 2,
    index: 0,
    windowId: 10,
    groupId: -1,
    title: 'Order',
    url: 'https://shop.example/order',
    active: true,
    pinned: false,
    discarded: false,
    incognito: false,
    splitViewId: -1,
    ...overrides,
  };
}

const binding: PageTargetBinding = {
  windowId: 10,
  tabId: 2,
  url: 'https://shop.example/order',
  title: 'Order',
  boundAt: 1,
};

function createAdapter(options: { supported?: boolean } = {}) {
  return {
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      remove: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
    },
    splitView: {
      isSupported: vi.fn(() => options.supported ?? true),
      createPaired: vi.fn(),
      createSplit: vi.fn().mockResolvedValue(undefined),
      unsplit: vi.fn().mockResolvedValue(undefined),
    },
  };
}

/** 用真实 PageTargets，让核验逻辑保持与生产一致；窗口已由连接固定。 */
function createTargets(
  adapter: ReturnType<typeof createAdapter>,
  callerTabId?: number,
  windowId = 10,
) {
  return new PageTargets(
    {
      tabs: adapter.tabs,
      windows: {
        get: vi.fn().mockResolvedValue({ id: windowId }),
        update: vi.fn().mockResolvedValue({ id: windowId }),
      },
    } as never,
    windowId,
    callerTabId,
  );
}

/** 内存中的标签状态：创建/组对后真实更新，供前后两次读取核验。 */
function liveTabs(initial: ReturnType<typeof tab>[]) {
  const tabs = new Map<number, ReturnType<typeof tab>>(
    initial.map((item) => [item.id as number, { ...item }]),
  );
  const get = vi.fn(async (id: number) => {
    const found = tabs.get(id);
    if (!found) throw new Error(`No tab ${id}`);
    return { ...found };
  });
  return {
    tabs,
    get,
    update: (id: number, patch: Record<string, unknown>) => {
      const found = tabs.get(id);
      if (found) tabs.set(id, { ...found, ...patch });
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('browser', {
    runtime: { getURL: (path: string) => `chrome-extension://ext/${path}` },
  });
});

describe('SplitView 能力探测', () => {
  it('运行时方法缺失时报告不支持，且不读取或创建任何标签', async () => {
    const adapter = createAdapter({ supported: false });
    const splitView = new SplitView(adapter as never);
    const targets = createTargets(adapter);

    expect(splitView.capability()).toEqual({ supported: false, reason: 'unsupported' });

    const result = await splitView.open(targets, { binding });

    expect(result).toMatchObject({ status: 'unsupported', capability: { supported: false } });
    expect(adapter.tabs.get).not.toHaveBeenCalled();
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
  });

  it('Firefox 适配器降级：退出也不调用 unsplit', async () => {
    const adapter = createAdapter({ supported: false });
    const splitView = new SplitView(adapter as never);
    const targets = createTargets(adapter);

    const result = await splitView.exit(targets, {
      pair: { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 },
    });

    expect(result.status).toBe('unsupported');
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });
});

describe('SplitView 创建与复用', () => {
  it('无标签上下文时新建一个分屏聊天标签，并核验同窗口与配对后才报告 created', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    let createdChatId = 5;

    adapter.splitView.createPaired.mockImplementation(
      async (url: string, pageTabId: number, index: number) => {
        expect(url).toBe(`${CHAT_BASE}?split=1`);
        expect(pageTabId).toBe(2);
        expect(index).toBe(0);
        state.tabs.set(
          5,
          tab({ id: createdChatId, index: 1, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
        );
        state.update(2, { splitViewId: 77 });
        return state.tabs.get(5);
      },
    );
    adapter.tabs.get.mockImplementation(state.get);

    const splitView = new SplitView(adapter as never, () => 123);
    const result = await splitView.open(createTargets(adapter), { binding });

    expect(result).toMatchObject({
      status: 'created',
      canExit: true,
      pair: { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 },
    });
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
    expect(adapter.tabs.remove).not.toHaveBeenCalled();
  });

  it('工具栏扩展标签存在时原地组对，不新建第二个聊天标签', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab(), tab({ id: 3, index: 1, url: CHAT_BASE, active: true })]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createSplit.mockImplementation(async ([chatId, pageId]) => {
      expect([chatId, pageId]).toEqual([3, 2]);
      state.update(3, { splitViewId: 88 });
      state.update(2, { splitViewId: 88 });
    });

    const splitView = new SplitView(adapter as never);
    const result = await splitView.open(createTargets(adapter, 3), { binding });

    expect(result).toMatchObject({
      status: 'created',
      canExit: true,
      pair: { splitViewId: 88, windowId: 10, pageTabId: 2, chatTabId: 3 },
    });
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(adapter.tabs.remove).not.toHaveBeenCalled();
  });

  it('创建调用失败时报告 failed，不改动原网页且不解除任何分屏', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockRejectedValue(new Error('Unexpected property'));

    const splitView = new SplitView(adapter as never);
    const result = await splitView.open(createTargets(adapter), { binding });

    expect(result).toMatchObject({ status: 'failed', detail: 'create-rejected' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
    expect(adapter.tabs.remove).not.toHaveBeenCalled();
  });

  it('创建后核验不到同窗口配对时只清理本次新建的扩展标签', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockResolvedValue(
      tab({ id: 5, index: 1, url: `${CHAT_BASE}?split=1`, splitViewId: -1 }),
    );

    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const result = await splitView.open(createTargets(adapter), { binding });

    expect(result).toMatchObject({ status: 'failed', detail: 'pair-unverified' });
    expect(adapter.tabs.remove).toHaveBeenCalledWith(5);
    expect(adapter.tabs.remove).not.toHaveBeenCalledWith(2);
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('创建后 splitViewId 短暂未同步时会重试核验，不把成功误判为失败', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    let created = false;
    let pageReadsAfterCreate = 0;
    adapter.tabs.get.mockImplementation(async (id: number) => {
      const found = state.tabs.get(id);
      if (!found) throw new Error(`No tab ${id}`);
      if (created && id === 2) {
        pageReadsAfterCreate += 1;
        if (pageReadsAfterCreate <= 2) return { ...found, splitViewId: -1 };
      }
      return { ...found };
    });
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      created = true;
      return state.tabs.get(5);
    });

    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const result = await splitView.open(createTargets(adapter), { binding });

    expect(result).toMatchObject({ status: 'created', canExit: true });
    expect(pageReadsAfterCreate).toBe(3);
    expect(adapter.tabs.remove).not.toHaveBeenCalled();
  });

  it('当前扩展聊天标签已在其他分屏中时拒绝创建第二个配对，不拆用户分屏', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab(),
      tab({ id: 3, index: 1, url: CHAT_BASE, active: true, splitViewId: 55 }),
      tab({ id: 4, index: 2, url: 'https://other.example/doc', splitViewId: 55 }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);

    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const result = await splitView.open(createTargets(adapter, 3), { binding });

    expect(result).toMatchObject({
      status: 'occupied',
      detail: 'chat-tab-split',
    });
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
    expect(adapter.tabs.remove).not.toHaveBeenCalled();
    expect(state.tabs.get(3)?.splitViewId).toBe(55);
    expect(state.tabs.get(4)?.splitViewId).toBe(55);
  });

  it('原网页已与扩展聊天标签配对时只复用，不重复创建也不解除', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab({ splitViewId: 77 }),
      tab({ id: 5, index: 1, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.tabs.query.mockResolvedValue([...state.tabs.values()]);

    const splitView = new SplitView(adapter as never);
    const result = await splitView.open(createTargets(adapter), { binding });

    // 未由本进程创建，可复用但不能自动退出。
    expect(result).toMatchObject({
      status: 'paired',
      canExit: false,
      pair: { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 },
    });
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('本次创建后再次打开返回 paired 且保留退出能力', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });
    adapter.tabs.query.mockImplementation(async () => [...state.tabs.values()]);

    const splitView = new SplitView(adapter as never);
    const targets = createTargets(adapter);
    await splitView.open(targets, { binding });

    const again = await splitView.open(targets, { binding });

    expect(again).toMatchObject({ status: 'paired', canExit: true });
    expect(adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
  });

  it('原网页已与其他标签并排时保持用户布局，不拆组不跨窗', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab({ splitViewId: 77 }),
      tab({ id: 9, url: 'https://other.example/doc', splitViewId: 77 }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.tabs.query.mockResolvedValue([...state.tabs.values()]);

    const splitView = new SplitView(adapter as never);
    const result = await splitView.open(createTargets(adapter), { binding });

    expect(result.status).toBe('occupied');
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('目标关闭、移窗或受限时沿用目标核验状态，不尝试创建', async () => {
    const adapter = createAdapter();
    const splitView = new SplitView(adapter as never);
    const targets = createTargets(adapter);

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    await expect(splitView.open(targets, { binding })).resolves.toMatchObject({
      status: 'missing',
    });

    adapter.tabs.get.mockResolvedValueOnce(tab({ windowId: 11 }));
    await expect(splitView.open(targets, { binding })).resolves.toMatchObject({
      status: 'moved',
    });

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'chrome://settings' }));
    await expect(splitView.open(targets, { binding })).resolves.toMatchObject({
      status: 'restricted',
    });

    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
  });
});

describe('SplitView 退出', () => {
  async function openedPair() {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });
    const splitView = new SplitView(adapter as never);
    const targets = createTargets(adapter);
    const opened = await splitView.open(targets, { binding });
    return { adapter, state, splitView, targets, pair: opened.pair! };
  }

  it('只解除本次创建且仍匹配的配对，不关闭原网页', async () => {
    const { adapter, splitView, targets, pair } = await openedPair();

    const result = await splitView.exit(targets, { pair });

    expect(result.status).toBe('released');
    expect(adapter.splitView.unsplit).toHaveBeenCalledWith(77);
    expect(adapter.tabs.remove).not.toHaveBeenCalled();

    // 记录已消费：再次退出不会重复解除。
    const again = await splitView.exit(targets, { pair });
    expect(again).toMatchObject({ status: 'unproven', detail: 'not-recorded' });
    expect(adapter.splitView.unsplit).toHaveBeenCalledTimes(1);
  });

  it('没有本次创建记录时拒绝退出（不拆用户已有分屏）', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab({ splitViewId: 77 }),
      tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    const splitView = new SplitView(adapter as never);

    const result = await splitView.exit(createTargets(adapter), {
      pair: { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 },
    });

    expect(result).toMatchObject({ status: 'unproven', detail: 'not-recorded' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('配对 ID 或分屏分组与记录不一致时拒绝退出', async () => {
    const { adapter, splitView, targets, pair } = await openedPair();

    const mismatchedId = await splitView.exit(targets, {
      pair: { ...pair, chatTabId: 99 },
    });
    expect(mismatchedId).toMatchObject({ status: 'unproven', detail: 'not-recorded' });

    const mismatchedGroup = await splitView.exit(targets, {
      pair: { ...pair, splitViewId: 91 },
    });
    expect(mismatchedGroup).toMatchObject({ status: 'unproven', detail: 'not-recorded' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('其他窗口的连接不能退出本窗口的配对', async () => {
    const { adapter, splitView, pair } = await openedPair();
    const otherTargets = createTargets(adapter, 4, 20);

    const result = await splitView.exit(otherTargets, { pair });

    expect(result).toMatchObject({ status: 'unproven', detail: 'untrusted-window' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('聊天标签被导航或配对已变化时拒绝退出', async () => {
    const { adapter, state, splitView, targets, pair } = await openedPair();
    state.update(5, { url: 'https://shop.example/other' });

    const result = await splitView.exit(targets, { pair });

    expect(result).toMatchObject({ status: 'unproven', detail: 'pair-stale' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('原网页关闭后清理记录并拒绝退出，不执行 unsplit', async () => {
    const { adapter, state, splitView, targets, pair } = await openedPair();
    state.tabs.delete(2);

    const result = await splitView.exit(targets, { pair });

    expect(result).toMatchObject({ status: 'unproven', detail: 'pair-missing' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('解除失败保留记录，允许重试', async () => {
    const { adapter, splitView, targets, pair } = await openedPair();
    adapter.splitView.unsplit.mockRejectedValueOnce(new Error('unsplit rejected'));

    const failed = await splitView.exit(targets, { pair });
    expect(failed).toMatchObject({ status: 'failed', detail: 'unsplit-rejected' });

    const retried = await splitView.exit(targets, { pair });
    expect(retried.status).toBe('released');
    expect(adapter.splitView.unsplit).toHaveBeenCalledTimes(2);
  });

  it('畸形配对参数不触发后台操作', async () => {
    const { adapter, splitView, targets } = await openedPair();

    const result = await splitView.exit(targets, {
      pair: { splitViewId: 77, windowId: 10, pageTabId: '2', chatTabId: 5 },
    });

    expect(result).toMatchObject({ status: 'unproven', detail: 'invalid-pair' });
    expect(adapter.splitView.unsplit).not.toHaveBeenCalled();
  });
});

describe('SplitView 浮窗展开与定位扩展（#450）', () => {
  function withWindows(adapter: ReturnType<typeof createAdapter>) {
    (adapter as Record<string, unknown>).windows = {
      update: vi.fn().mockResolvedValue({ id: 10 }),
    };
    return adapter;
  }

  it('openForWidgetPage 能力不支持/标签缺失/跨窗口/受限时直接拒绝', async () => {
    const unsupported = createAdapter({ supported: false });
    const unsupportedView = new SplitView(unsupported as never);
    expect(
      await unsupportedView.openForWidgetPage(2, { handoffId: 'h1' }),
    ).toMatchObject({ status: 'unsupported' });

    const adapter = withWindows(createAdapter());
    const view = new SplitView(adapter as never);
    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    expect(await view.openForWidgetPage(2, { handoffId: 'h1' })).toMatchObject({
      status: 'missing',
    });

    adapter.tabs.get.mockResolvedValueOnce(tab({ windowId: 11 }));
    expect(
      await view.openForWidgetPage(2, { handoffId: 'h1', trustedWindowId: 10 }),
    ).toMatchObject({ status: 'untrustedWindow' });

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'chrome://settings' }));
    expect(await view.openForWidgetPage(2, { handoffId: 'h1' })).toMatchObject({
      status: 'restricted',
    });

    adapter.tabs.get.mockResolvedValueOnce(tab({ id: undefined }));
    expect(await view.openForWidgetPage(2, { handoffId: 'h1' })).toMatchObject({
      status: 'missing',
    });
  });

  it('open 后真实标签在核验与读取之间消失或被移窗时明确失败', async () => {
    const adapter = createAdapter();
    const targets = createTargets(adapter);
    // 第一次 get 供 PageTargets.verify 成功，第二次供 open 读取时失效。
    adapter.tabs.get
      .mockResolvedValueOnce(tab())
      .mockRejectedValueOnce(new Error('No tab'));
    const view = new SplitView(adapter as never);
    expect(await view.open(targets, { binding })).toMatchObject({ status: 'missing' });

    adapter.tabs.get.mockResolvedValueOnce(tab()).mockResolvedValueOnce(tab({ windowId: 12 }));
    expect(await view.open(targets, { binding })).toMatchObject({ status: 'moved' });
  });

  it('createPaired 未返回聊天标签 id 时报告 missing-chat-tab', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockResolvedValue(
      tab({ id: undefined, url: `${CHAT_BASE}?split=1` }),
    );
    const view = new SplitView(adapter as never);
    const result = await view.open(createTargets(adapter), { binding });
    expect(result).toMatchObject({ status: 'failed', detail: 'missing-chat-tab' });
  });

  it('locateChatTab 只定位仍配对的聊天标签，失效/移窗/聚焦失败返回 null', async () => {
    const adapter = withWindows(createAdapter());
    const state = liveTabs([
      tab({ splitViewId: 77 }),
      tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.tabs.query.mockImplementation(async () => [...state.tabs.values()]);
    const view = new SplitView(adapter as never);

    const located = await view.locateChatTab(2, 10);
    expect(located).toEqual({ splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 });
    expect(adapter.tabs.update).toHaveBeenCalledWith(5, { active: true });

    expect(await view.locateChatTab(2, 99)).toBeNull();

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    expect(await view.locateChatTab(2, 10)).toBeNull();

    // 原网页不再在分屏中：清理记录并返回 null
    state.update(2, { splitViewId: -1 });
    expect(await view.locateChatTab(2, 10)).toBeNull();

    // 分屏存在但另一侧不是扩展聊天页
    state.update(2, { splitViewId: 88 });
    state.update(5, { url: 'https://other.example/' , splitViewId: 88 });
    expect(await view.locateChatTab(2, 10)).toBeNull();

    // 聚焦失败也保守返回 null
    state.update(5, { url: `${CHAT_BASE}?split=1`, splitViewId: 77 });
    state.update(2, { splitViewId: 77 });
    adapter.tabs.update.mockRejectedValueOnce(new Error('focus failed'));
    expect(await view.locateChatTab(2, 10)).toEqual({
      splitViewId: 77,
      windowId: 10,
      pageTabId: 2,
      chatTabId: 5,
    });

    // 配对另一侧缺少 URL 时不被误认为扩展聊天页
    state.update(5, { url: undefined, splitViewId: 77 });
    expect(await view.locateChatTab(2, 10)).toBeNull();
  });

  it('locateChatTab 在记录与实时配对不一致时清掉旧记录；配对消失时同样清理', async () => {
    const adapter = withWindows(createAdapter());
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });
    const view = new SplitView(adapter as never);
    await view.open(createTargets(adapter), { binding });
    expect(view.getRecord({ splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 })).not.toBeNull();
    expect(view.getRecord({ splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 9 })).toBeNull();
    expect(view.getRecord({ splitViewId: 78, windowId: 10, pageTabId: 2, chatTabId: 5 })).toBeNull();

    // 用户改了配对的另一侧：记录被清理
    state.tabs.delete(5);
    adapter.tabs.query.mockResolvedValue([
      ...state.tabs.values(),
      tab({ id: 6, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
    ]);
    adapter.tabs.get.mockImplementation(async (id: number) =>
      id === 6 ? tab({ id: 6, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }) : state.tabs.get(id)!,
    );
    await view.locateChatTab(2, 10);
    expect(view.getRecord({ splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 })).toBeNull();

    // 另一侧标签不存在时清理记录
    adapter.tabs.query.mockResolvedValue([tab({ splitViewId: 77 })]);
    expect(await view.locateChatTab(2, 10)).toBeNull();
  });

  it('exitPair 直接调用时也核对能力与可信窗口', async () => {
    const adapter = createAdapter({ supported: false });
    const view = new SplitView(adapter as never);
    expect(
      await view.exitPair(
        { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 },
        10,
      ),
    ).toMatchObject({ status: 'unsupported' });
    expect(
      await view.exitPair(
        { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 },
        undefined,
      ),
    ).toMatchObject({ status: 'unsupported' });
  });

  it('getRecord 只在记录匹配时返回副本，handleTabRemoved 清理对应记录', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });
    const view = new SplitView(adapter as never);
    const opened = await view.open(createTargets(adapter), { binding });
    const pair = opened.pair!;
    expect(view.getRecord(pair)).toMatchObject({ createdChatTab: true });
    view.handleTabRemoved(5);
    expect(view.getRecord(pair)).toBeNull();
    expect(await view.exit(createTargets(adapter), { pair })).toMatchObject({
      status: 'unproven',
      detail: 'not-recorded',
    });
  });
});

describe('SplitView verifyLivePair 复核（#450 审查修复）', () => {
  it('核验同窗口、同分屏组与扩展聊天标签；任一不符返回 false', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab({ splitViewId: 77 }),
      tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    const view = new SplitView(adapter as never);
    const pair = { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 };

    expect(await view.verifyLivePair(pair, 10)).toBe(true);
    expect(await view.verifyLivePair(pair, 99)).toBe(false);

    state.tabs.delete(2);
    expect(await view.verifyLivePair(pair, 10)).toBe(false);

    state.tabs.set(2, tab({ splitViewId: 77 }));
    state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, windowId: 11, splitViewId: 77 }));
    expect(await view.verifyLivePair(pair, 10)).toBe(false);

    state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 88 }));
    expect(await view.verifyLivePair(pair, 10)).toBe(false);

    state.tabs.set(5, tab({ id: 5, url: 'https://user.example/', splitViewId: 77 }));
    expect(await view.verifyLivePair(pair, 10)).toBe(false);

    adapter.tabs.get.mockResolvedValueOnce(tab({ id: 999, splitViewId: 77 }));
    state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
    expect(await view.verifyLivePair(pair, 10)).toBe(false);
  });

  it('exit 对空配对参数按 invalid-pair 拒绝', async () => {
    const adapter = createAdapter();
    const view = new SplitView(adapter as never);
    const result = await view.exit(createTargets(adapter), { pair: null });
    expect(result).toMatchObject({ status: 'unproven', detail: 'invalid-pair' });
  });
});

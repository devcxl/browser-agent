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

function createAdapter() {
  return {
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      remove: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
    },
    splitView: {
      isSupported: vi.fn(() => true),
      createPaired: vi.fn(),
      createSplit: vi.fn().mockResolvedValue(undefined),
      unsplit: vi.fn().mockResolvedValue(undefined),
    },
  };
}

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

describe('SplitView 分支补齐', () => {
  it('未注入 wait 时使用默认等待并在重试核验后成功', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    let created = false;
    let pageReadsAfterCreate = 0;
    adapter.tabs.get.mockImplementation(async (id: number) => {
      const found = state.tabs.get(id);
      if (!found) throw new Error(`No tab ${id}`);
      if (created && id === 2) {
        pageReadsAfterCreate += 1;
        if (pageReadsAfterCreate === 1) return { ...found, splitViewId: -1 };
      }
      return { ...found };
    });
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      created = true;
      return state.tabs.get(5);
    });

    const splitView = new SplitView(adapter as never, Date.now);
    const result = await splitView.open(createTargets(adapter), { binding });
    expect(result).toMatchObject({ status: 'created', canExit: true });
    expect(pageReadsAfterCreate).toBe(2);
  });

  it('handleTabRemoved 对无关标签保留配对记录', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab()]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });
    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const opened = await splitView.open(createTargets(adapter), { binding });
    expect(opened.status).toBe('created');

    splitView.handleTabRemoved(99);
    expect(
      splitView.getRecord({ splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 }),
    ).not.toBeNull();
  });

  it('open 读取到缺少 id 的页面标签时返回 missing', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValueOnce(tab()).mockResolvedValueOnce(tab({ id: undefined }));
    const splitView = new SplitView(adapter as never);
    const result = await splitView.open(createTargets(adapter), { binding });
    expect(result).toMatchObject({ status: 'missing' });
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();
  });

  it('调用方不是扩展聊天页时新建配对', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab(),
      tab({ id: 4, index: 1, url: 'https://other.example/', active: true }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, index: 2, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });

    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const result = await splitView.open(createTargets(adapter, 4), { binding });
    expect(result).toMatchObject({ status: 'created' });
    expect(adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
  });

  it('调用方聊天页在另一窗口时不复用，改为新建配对', async () => {
    const adapter = createAdapter();
    const state = liveTabs([
      tab(),
      tab({ id: 3, index: 1, url: CHAT_BASE, windowId: 20, active: true }),
    ]);
    adapter.tabs.get.mockImplementation(state.get);
    adapter.splitView.createPaired.mockImplementation(async () => {
      state.tabs.set(5, tab({ id: 5, index: 2, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }));
      state.update(2, { splitViewId: 77 });
      return state.tabs.get(5);
    });

    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const result = await splitView.open(createTargets(adapter, 3), { binding });
    expect(result).toMatchObject({ status: 'created', pair: { chatTabId: 5 } });
    expect(adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
    expect(adapter.splitView.createSplit).not.toHaveBeenCalled();
  });

  it('复用已有聊天标签但配对未核验时不关闭用户标签', async () => {
    const adapter = createAdapter();
    const state = liveTabs([tab(), tab({ id: 3, index: 1, url: CHAT_BASE, active: true })]);
    adapter.tabs.get.mockImplementation(state.get);

    const splitView = new SplitView(adapter as never, Date.now, async () => {});
    const result = await splitView.open(createTargets(adapter, 3), { binding });
    expect(result).toMatchObject({ status: 'failed', detail: 'pair-unverified' });
    expect(adapter.splitView.createSplit).toHaveBeenCalledWith([3, 2]);
    expect(adapter.tabs.remove).not.toHaveBeenCalled();
  });
});

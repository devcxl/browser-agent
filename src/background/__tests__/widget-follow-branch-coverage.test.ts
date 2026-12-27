import { describe, expect, it, vi } from 'vitest';
import { WidgetFollowController } from '../widget-follow';
import { WidgetTabSessionStore } from '../widget-session';

function createStore(): WidgetTabSessionStore {
  let index = 0;
  return new WidgetTabSessionStore(
    null,
    () => 100 + index,
    () => `tok-${++index}`,
  );
}

function makeTabs() {
  const tabs = new Map<
    number,
    {
      id: number;
      windowId: number;
      url: string;
      title: string;
      active: boolean;
      status: 'complete';
    }
  >([
    [
      10,
      { id: 10, windowId: 1, url: 'https://a.test/', title: 'A', active: true, status: 'complete' },
    ],
    [
      20,
      { id: 20, windowId: 1, url: 'https://b.test/', title: 'B', active: true, status: 'complete' },
    ],
  ]);
  return {
    get: vi.fn(async (tabId: number) => {
      const tab = tabs.get(tabId);
      if (!tab) throw new Error('missing');
      return tab;
    }),
  };
}

const INFO = {
  runId: 'run-1',
  conversationId: 'conv-1',
  tabId: 20,
  windowId: 1,
  url: 'https://b.test/',
  title: 'B',
  active: true,
  sourceTabId: 10,
  sourceEmbedded: true,
};

async function prepareStore(): Promise<WidgetTabSessionStore> {
  const store = createStore();
  await store.patch(10, { conversationId: 'conv-1', open: true });
  return store;
}

describe('WidgetFollowController 分支补齐', () => {
  it('未配置 getSettings 时跳过配置校验并完成迁移', async () => {
    const store = await prepareStore();
    const notifications: Array<{ tabId: number }> = [];
    const controller = new WidgetFollowController({
      store,
      tabs: makeTabs(),
      notifyTab: (tabId) => notifications.push({ tabId }),
    });

    controller.handleOpenedTab(INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect(notifications.map((item) => item.tabId)).toEqual([10, 20]);
  });

  it('getSettings 返回 undefined 时视为允许展示并完成迁移', async () => {
    const store = await prepareStore();
    const notifications: Array<{ tabId: number }> = [];
    const controller = new WidgetFollowController({
      store,
      tabs: makeTabs(),
      getSettings: async () => undefined,
      notifyTab: (tabId) => notifications.push({ tabId }),
    });

    controller.handleOpenedTab(INFO);
    await expect(controller.handleTabUpdated(20, { status: 'complete' })).resolves.toBe(true);
    expect(notifications).toHaveLength(2);
  });
});

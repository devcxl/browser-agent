import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { initBackground } from '../index';
import { getAdapter } from '@/adapters';
import { WIDGET_TAB_SESSION_OPEN_INTENT } from '@/shared/widget-session';

const contentBridgeMocks = vi.hoisted(() => ({
  sendToContent: vi.fn(),
}));

vi.mock('../content-bridge', () => ({
  ContentBridge: vi.fn().mockImplementation(function () {
    return { sendToContent: contentBridgeMocks.sendToContent };
  }),
}));

// Mock the adapter module
vi.mock('@/adapters', () => ({
  getAdapter: vi.fn(),
  resetAdapter: vi.fn(),
}));

describe('Background initialization', () => {
  beforeEach(() => {
    contentBridgeMocks.sendToContent.mockReset();

    (globalThis as any).browser = {
      runtime: {
        id: 'ext-test',
        getURL: vi.fn((path: string) => `chrome-extension://ext-test/${path}`),
        onConnect: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
        onMessage: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      tabs: {
        onRemoved: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
          onChanged: {
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      },
      permissions: {
        getAll: vi.fn(async () => ({ permissions: [], origins: [] })),
      },
    };

    const mockAdapter = {
      browserType: 'chrome',
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
        move: vi.fn(),
        group: vi.fn(),
        ungroup: vi.fn(),
        getCurrent: vi.fn(),
        reload: vi.fn(),
        duplicate: vi.fn(),
        highlight: vi.fn(),
      },
      splitView: {
        isSupported: vi.fn(() => true),
        createPaired: vi.fn(),
        createSplit: vi.fn(),
        unsplit: vi.fn(),
      },
      windows: {
        getAll: vi.fn().mockResolvedValue([]),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
        getCurrent: vi.fn(),
        getLastFocused: vi.fn(),
      },
      tabGroups: {
        query: vi.fn().mockResolvedValue([]),
        get: vi.fn(),
        update: vi.fn(),
        move: vi.fn(),
      },
      history: {
        search: vi.fn().mockResolvedValue([]),
        deleteUrl: vi.fn().mockResolvedValue(undefined),
        deleteRange: vi.fn().mockResolvedValue(undefined),
        deleteAll: vi.fn().mockResolvedValue(undefined),
      },
      notifications: {
        create: vi.fn().mockResolvedValue('notif-mock'),
      },
      addListener: vi.fn().mockReturnValue(() => {}),
    };

    (getAdapter as any).mockReturnValue(mockAdapter);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should initialize router, eventHub, and register RPC methods', () => {
    const { router, eventHub, destroy } = initBackground();

    expect(router).toBeDefined();
    expect(eventHub).toBeDefined();

    // Check that runtime.onConnect listener was registered
    expect(browser.runtime.onConnect.addListener).toHaveBeenCalled();

    destroy();
  });

  it('should clean up on destroy', () => {
    const { destroy } = initBackground();

    destroy();

    expect(browser.runtime.onConnect.removeListener).toHaveBeenCalled();
    expect(browser.runtime.onMessage.removeListener).toHaveBeenCalled();
    expect(browser.tabs.onRemoved.removeListener).toHaveBeenCalled();
  });

  it('所有注册方法都有后台策略', () => {
    const { router, rpcPolicy, destroy } = initBackground();
    expect(rpcPolicy.missingMethods(router.listMethods())).toEqual([]);
    destroy();
  });

  it('split 能力经后台适配层判定，并拒绝缺少本连接会话的创建请求', async () => {
    const adapter = getAdapter() as any;
    const { router, createTargetSession, destroy } = initBackground();

    const capability = await router.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'split.capability',
    });
    expect(capability.result).toEqual({ supported: true });

    adapter.splitView.isSupported.mockReturnValue(false);
    const open = await router.handle(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'split.open',
        params: { binding: { windowId: 1, tabId: 5, url: 'https://example.com/', boundAt: 1 } },
      },
      { pageTargetSession: createTargetSession(1) },
    );
    expect(open.result).toMatchObject({
      status: 'unsupported',
      capability: { supported: false },
    });
    expect(adapter.tabs.create).not.toHaveBeenCalled();
    expect(adapter.splitView.createPaired).not.toHaveBeenCalled();

    const missingSession = await router.handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'split.exit',
      params: { pair: { splitViewId: 1, windowId: 1, pageTabId: 5, chatTabId: 6 } },
    });
    expect(missingSession.error?.message).toContain('网页目标会话');

    destroy();
  });

  it('只接受扩展自身页面的 chat-agent 连接', () => {
    const { destroy } = initBackground();
    const listener = vi.mocked(browser.runtime.onConnect.addListener).mock.calls[0]![0] as (
      port: unknown,
    ) => void;

    const sidepanelPort = {
      name: 'chat-agent',
      sender: {
        id: 'ext-test',
        url: 'chrome-extension://ext-test/sidepanel.html',
      },
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
      postMessage: vi.fn(),
    };
    listener(sidepanelPort);
    expect(sidepanelPort.onMessage.addListener).toHaveBeenCalledTimes(1);

    const contentPort = {
      name: 'chat-agent',
      sender: { id: 'ext-test', url: 'https://example.com', tab: { id: 1 } },
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
      postMessage: vi.fn(),
    };
    listener(contentPort);
    expect(contentPort.onMessage.addListener).not.toHaveBeenCalled();

    destroy();
  });

  it('接受在标签页或 iframe 中打开的扩展页面连接', () => {
    const { destroy } = initBackground();
    const listener = vi.mocked(browser.runtime.onConnect.addListener).mock.calls[0]![0] as (
      port: unknown,
    ) => void;

    // 扩展页面在标签页中打开（Firefox action、手动打开）或作为浮动面板 iframe 嵌入时，
    // sender 同样带 tab；origin 校验才是正确边界。
    const tabPagePort = {
      name: 'chat-agent',
      sender: {
        id: 'ext-test',
        url: 'chrome-extension://ext-test/sidepanel.html',
        tab: { id: 1 },
      },
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
      postMessage: vi.fn(),
    };
    listener(tabPagePort);
    expect(tabPagePort.onMessage.addListener).toHaveBeenCalledTimes(1);

    destroy();
  });

  it('后台高风险动作需要审批票据，批准后执行', async () => {
    const adapter = getAdapter() as any;
    adapter.tabs.get.mockResolvedValue({ id: 1 });
    adapter.tabs.remove.mockResolvedValue(undefined);
    const { destroy } = initBackground();
    const listener = vi.mocked(browser.runtime.onConnect.addListener).mock.calls[0]![0] as (
      port: unknown,
    ) => void;
    const responses: unknown[] = [];
    const port = {
      name: 'chat-agent',
      sender: { id: 'ext-test', url: 'chrome-extension://ext-test/sidepanel.html' },
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
      postMessage: vi.fn((message: unknown) => responses.push(message)),
    };
    listener(port);
    const handler = vi.mocked(port.onMessage.addListener).mock.calls[0]![0] as (
      message: unknown,
    ) => Promise<void>;

    await handler({ jsonrpc: '2.0', id: 1, method: 'tabs.remove', params: { tabIds: [1] } });
    expect(responses[0]).toMatchObject({ id: 1, error: { code: -32002 } });

    await handler({
      jsonrpc: '2.0',
      id: 2,
      method: 'policy.approve',
      params: { riskLevel: 'high', targetIds: [1] },
    });
    expect(responses[1]).toMatchObject({ id: 2, result: { success: true } });

    await handler({ jsonrpc: '2.0', id: 3, method: 'tabs.remove', params: { tabIds: [1] } });
    expect(responses[2]).toMatchObject({ id: 3, result: { removedCount: 1 } });
    expect(adapter.tabs.remove).toHaveBeenCalledWith([1]);
    destroy();
  });

  it('browser.getState 返回低敏快照', async () => {
    const { router, destroy } = initBackground();
    const response = await router.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'browser.getState',
    });
    expect(response.result).toMatchObject({
      windows: [],
      tabs: [],
      tabGroups: [],
      capturedAt: expect.any(Number),
    });
    destroy();
  });

  it('should handle notifications.create RPC method', async () => {
    const { router, destroy } = initBackground();

    const response = await router.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'notifications.create',
      params: { title: 'Test', message: 'Hello' },
    });

    expect(response.error).toBeUndefined();
    expect(response.result).toBe('notif-mock');

    destroy();
  });

  it('should handle history.search RPC method', async () => {
    const { router, destroy } = initBackground();
    const mockItems = [{ id: '1', url: 'https://example.com', title: 'Example' }];
    (getAdapter() as any).history.search.mockResolvedValue(mockItems);

    const response = await router.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'history.search',
      params: { text: 'test', maxResults: 10 },
    });

    expect(response.error).toBeUndefined();
    expect(response.result).toEqual(mockItems);
    destroy();
  });

  it('should handle history.delete RPC method', async () => {
    const { router, destroy } = initBackground();

    const response = await router.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'history.delete',
      params: { url: 'https://example.com' },
    });

    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({ success: true });
    destroy();
  });

  it('should handle history.deleteAll RPC method', async () => {
    const { router, destroy } = initBackground();

    const response = await router.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'history.deleteAll',
      params: {},
    });

    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({ success: true });
    destroy();
  });

  it('should handle content.execute RPC method with provided tabId', async () => {
    contentBridgeMocks.sendToContent.mockResolvedValue({ title: 'Example' });
    const adapter = getAdapter() as any;
    adapter.tabs.get.mockResolvedValue({
      id: 5,
      windowId: 1,
      title: 'Example',
      url: 'https://example.com/',
    });
    const { router, createTargetSession, destroy } = initBackground();
    const pageTargetSession = createTargetSession(1);

    const response = await router.handle(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'content.execute',
        params: { tabId: 5, method: 'page.getMetadata', params: {} },
      },
      { pageTargetSession },
    );

    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({ title: 'Example' });
    expect(contentBridgeMocks.sendToContent).toHaveBeenCalledWith(5, 'page.getMetadata', {});
    destroy();
  });

  it('content.execute 缺少 tabId 时拒绝执行，不回退到活动标签页', async () => {
    const adapter = getAdapter() as any;
    adapter.tabs.query.mockResolvedValue([{ id: 7 }]);
    const { router, createTargetSession, destroy } = initBackground();
    const pageTargetSession = createTargetSession(1);

    const response = await router.handle(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'content.execute',
        params: { method: 'page.getSelection', params: {} },
      },
      { pageTargetSession },
    );

    expect(response.error?.message).toContain('明确的 tabId');
    expect(adapter.tabs.query).not.toHaveBeenCalledWith({ active: true, currentWindow: true });
    expect(contentBridgeMocks.sendToContent).not.toHaveBeenCalled();
    destroy();
  });

  it('content.execute 拒绝活动扩展页等非网页目标', async () => {
    const adapter = getAdapter() as any;
    adapter.tabs.get.mockResolvedValue({
      id: 8,
      windowId: 1,
      title: 'Extension',
      url: 'chrome-extension://ext-test/sidepanel.html',
    });
    const { router, createTargetSession, destroy } = initBackground();
    const pageTargetSession = createTargetSession(1);

    const response = await router.handle(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'content.execute',
        params: { tabId: 8, method: 'page.getSelection', params: {} },
      },
      { pageTargetSession },
    );

    expect(response.error?.message).toContain('不是可操作的网页');
    expect(contentBridgeMocks.sendToContent).not.toHaveBeenCalled();
    destroy();
  });
  it('content.execute 拒绝本连接发起窗口之外的同域标签', async () => {
    const adapter = getAdapter() as any;
    adapter.tabs.get.mockResolvedValue({
      id: 9,
      windowId: 2,
      title: 'Other window',
      url: 'https://example.com/',
    });
    const { router, createTargetSession, destroy } = initBackground();
    const pageTargetSession = createTargetSession(1);

    const response = await router.handle(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'content.execute',
        params: { tabId: 9, method: 'page.getSelection', params: {} },
      },
      { pageTargetSession },
    );

    expect(response.error?.message).toContain('不属于本连接的发起来源窗口');
    expect(contentBridgeMocks.sendToContent).not.toHaveBeenCalled();
    destroy();
  });
  it('两个连接的目标会话互不授权：A 不能核验 B 窗口的绑定', async () => {
    const adapter = getAdapter() as any;
    adapter.tabs.get.mockResolvedValue({
      id: 22,
      windowId: 2,
      title: 'B window',
      url: 'https://example.com/',
    });
    const { router, createTargetSession, destroy } = initBackground();
    const sessionA = createTargetSession(1);
    const sessionB = createTargetSession(2);

    const responseA = await router.handle(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'target.verify',
        params: {
          binding: {
            windowId: 2,
            tabId: 22,
            url: 'https://example.com/',
            boundAt: 1,
          },
        },
      },
      { pageTargetSession: sessionA },
    );
    expect(responseA.result).toMatchObject({ status: 'untrustedWindow' });

    const responseB = await router.handle(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'target.verify',
        params: {
          binding: {
            windowId: 2,
            tabId: 22,
            url: 'https://example.com/',
            boundAt: 1,
          },
        },
      },
      { pageTargetSession: sessionB },
    );
    expect(responseB.result).toMatchObject({ status: 'valid' });
    destroy();
  });

  it('浮窗分屏 RPC 路由：缺省/无配对时返回结构化结果，不抛错', async () => {
    const adapter = getAdapter() as any;
    adapter.splitView.isSupported.mockReturnValue(false);
    const { router, createTargetSession, destroy } = initBackground();

    const unsupported = await router.handle(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'split.expandWidget',
        params: { conversationId: 'conv-1' },
      },
      {
        sender: {
          url: 'chrome-extension://ext-test/sidepanel.html?embedded=1',
          tab: { id: 2, windowId: 10 },
        },
      },
    );
    expect(unsupported.result).toMatchObject({ status: 'unsupported' });
    adapter.splitView.isSupported.mockReturnValue(true);

    const claim = await router.handle(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'split.claimHandoff',
        params: { handoffId: 'missing' },
      },
      { sender: { tab: { id: 5 } } },
    );
    expect(claim.result).toMatchObject({ status: 'missing' });

    const confirm = await router.handle(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'split.confirmHandoff',
        params: { handoffId: 'missing', ok: true },
      },
      { sender: { tab: { id: 5 } } },
    );
    expect(confirm.result).toMatchObject({ ok: false });

    const sync = await router.handle(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'split.syncSelection',
        params: { conversationId: 'conv-2' },
      },
      { sender: { tab: { id: 5 } } },
    );
    expect(sync.result).toBe(false);

    const returned = await router.handle(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'split.returnToWidget',
        params: {
          conversationId: 'conv-1',
          pair: { splitViewId: 1, windowId: 10, pageTabId: 2, chatTabId: 5 },
        },
      },
      {
        pageTargetSession: createTargetSession(10),
        sender: { tab: { id: 5 } },
      },
    );
    expect(returned.result).toMatchObject({ status: 'unproven' });

    destroy();
  });

  it('content script 浮窗打开意图消息经后台判定（主界面不存在时允许打开浮窗）', async () => {
    const adapter = getAdapter() as any;
    adapter.tabs.get.mockResolvedValue({
      id: 2,
      index: 0,
      windowId: 10,
      groupId: -1,
      title: '商品页',
      url: 'https://shop.example/order',
      active: true,
      pinned: false,
      discarded: false,
      incognito: false,
      splitViewId: -1,
    });
    adapter.tabs.query.mockResolvedValue([]);
    const { destroy } = initBackground();
    const listener = vi.mocked(browser.runtime.onMessage.addListener).mock.calls[0]![0] as (
      message: unknown,
      sender: unknown,
      sendResponse: (response: unknown) => void,
    ) => boolean | undefined;

    const responses: unknown[] = [];
    const handled = listener(
      { type: WIDGET_TAB_SESSION_OPEN_INTENT },
      { id: 'ext-test', tab: { id: 2, windowId: 10 } },
      (response) => responses.push(response),
    );
    expect(handled).toBe(true);
    await vi.waitFor(() => expect(responses.length).toBe(1));
    expect(responses[0]).toEqual({ action: 'open' });

    const rejected: unknown[] = [];
    listener(
      { type: WIDGET_TAB_SESSION_OPEN_INTENT },
      { id: 'other-ext', tab: { id: 2 } },
      (response) => rejected.push(response),
    );
    expect(rejected[0]).toEqual({ error: '来源不是本扩展' });

    destroy();
  });
});

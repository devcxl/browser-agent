import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockInitBackground = vi.fn(() => ({
  router: { handle: vi.fn() },
  eventHub: { onStateChanged: vi.fn(), start: vi.fn(), stop: vi.fn() },
  destroy: vi.fn(),
}));

vi.mock('@/background/index', () => ({
  initBackground: mockInitBackground,
}));

vi.mock('@/adapters', () => ({
  getAdapter: vi.fn(() => ({
    browserType: 'chrome',
    tabs: { query: vi.fn().mockResolvedValue([]), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), move: vi.fn(), group: vi.fn(), ungroup: vi.fn(), getCurrent: vi.fn(), reload: vi.fn(), duplicate: vi.fn(), highlight: vi.fn() },
    windows: { getAll: vi.fn().mockResolvedValue([]), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), getCurrent: vi.fn(), getLastFocused: vi.fn() },
    tabGroups: { query: vi.fn().mockResolvedValue([]), get: vi.fn(), update: vi.fn(), move: vi.fn() },
    history: { search: vi.fn().mockResolvedValue([]), deleteUrl: vi.fn().mockResolvedValue(undefined), deleteRange: vi.fn().mockResolvedValue(undefined), deleteAll: vi.fn().mockResolvedValue(undefined) },
    notifications: { create: vi.fn().mockResolvedValue('notif-mock') },
    addListener: vi.fn().mockReturnValue(() => {}),
  })),
}));

describe('Background entrypoint', () => {
  beforeEach(async () => {
    vi.resetModules();
    mockInitBackground.mockClear();

    (globalThis as any).browser = {
      runtime: {
        onConnect: { addListener: vi.fn(), removeListener: vi.fn() },
        getURL: vi.fn((path: string) => `chrome-extension://ext/${path}`),
      },
      action: {
        onClicked: { addListener: vi.fn() },
      },
      tabs: {
        create: vi.fn().mockResolvedValue({ id: 9 }),
        query: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ id: 7 }),
      },
      windows: { update: vi.fn().mockResolvedValue({ id: 1 }) },
    };

    // Mock WXT's defineBackground global
    (globalThis as any).defineBackground = vi.fn((fn: () => void) => {
      fn();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as any).defineBackground;
  });

  it('should call initBackground to register all RPC methods', async () => {
    await import('@/entrypoints/background');

    expect(mockInitBackground).toHaveBeenCalledTimes(1);
  });

  it('should register browser.action.onClicked listener', async () => {
    const onClickedSpy = vi.fn();
    (globalThis as any).browser.action.onClicked.addListener = onClickedSpy;

    await import('@/entrypoints/background');

    expect(onClickedSpy).toHaveBeenCalledTimes(1);
  });

  it('工具栏入口复用本窗口已有主界面标签，不新建第二个聊天页或独立窗口', async () => {
    let listener: ((tab?: { windowId?: number }) => void) | undefined;
    (globalThis as any).browser.action.onClicked.addListener = vi.fn(
      (fn: (tab?: { windowId?: number }) => void) => {
        listener = fn;
      },
    );
    (globalThis as any).browser.tabs.query.mockResolvedValue([
      { id: 7, windowId: 2, url: 'chrome-extension://ext/sidepanel.html?split=1' },
      { id: 8, windowId: 2, url: 'chrome-extension://ext/sidepanel.html?embedded=1' },
    ]);

    await import('@/entrypoints/background');
    listener?.({ windowId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((globalThis as any).browser.tabs.query).toHaveBeenCalledWith({ windowId: 2 });
    expect((globalThis as any).browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
    expect((globalThis as any).browser.windows.update).toHaveBeenCalledWith(2, {
      focused: true,
    });
    expect((globalThis as any).browser.tabs.create).not.toHaveBeenCalled();
  });

  it('工具栏入口无主界面时在当前窗口打开会话与设置标签页', async () => {
    let listener: ((tab?: { windowId?: number }) => void) | undefined;
    (globalThis as any).browser.action.onClicked.addListener = vi.fn(
      (fn: (tab?: { windowId?: number }) => void) => {
        listener = fn;
      },
    );
    (globalThis as any).browser.tabs.query.mockResolvedValue([
      { id: 3, windowId: 2, url: 'https://shop.example/' },
    ]);

    await import('@/entrypoints/background');
    listener?.({ windowId: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((globalThis as any).browser.tabs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        windowId: 2,
        url: expect.stringContaining('sidepanel.html'),
      }),
    );
    expect((globalThis as any).browser.windows.create).toBeUndefined();
  });

  it('工具栏入口查询失败时仍只打开主界面标签页，不弹独立窗口', async () => {
    let listener: ((tab?: { windowId?: number }) => void) | undefined;
    (globalThis as any).browser.action.onClicked.addListener = vi.fn(
      (fn: (tab?: { windowId?: number }) => void) => {
        listener = fn;
      },
    );
    (globalThis as any).browser.tabs.query.mockRejectedValue(new Error('query failed'));

    await import('@/entrypoints/background');
    listener?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((globalThis as any).browser.tabs.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: expect.stringContaining('sidepanel.html') }),
    );
  });

  it('同一窗口工具栏连续并发点击共享同一次打开/复用流程，不创建多份主界面', async () => {
    let listener: ((tab?: { windowId?: number }) => void) | undefined;
    (globalThis as any).browser.action.onClicked.addListener = vi.fn(
      (fn: (tab?: { windowId?: number }) => void) => {
        listener = fn;
      },
    );
    let resolveQuery: ((tabs: unknown[]) => void) | undefined;
    (globalThis as any).browser.tabs.query.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveQuery = resolve;
        }),
    );

    await import('@/entrypoints/background');
    listener?.({ windowId: 3 });
    listener?.({ windowId: 3 });
    listener?.({ windowId: 3 });
    expect((globalThis as any).browser.tabs.query).toHaveBeenCalledTimes(1);

    resolveQuery?.([{ id: 11, windowId: 3, url: 'chrome-extension://ext/sidepanel.html' }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((globalThis as any).browser.tabs.query).toHaveBeenCalledTimes(1);
    expect((globalThis as any).browser.tabs.update).toHaveBeenCalledWith(11, { active: true });
    expect((globalThis as any).browser.tabs.create).not.toHaveBeenCalled();
  });
});

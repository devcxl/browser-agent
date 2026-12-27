import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConfigStore } from '../config-store';
import type { AsrSettings, UserPreferences } from '@/shared/types';
import { createI18nMock } from '@/test/i18n-mock';

/**
 * 创建 mock browser.storage.local
 */
function mockBrowserStorage() {
  const storage: Record<string, unknown> = {};
  const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>) => void> = [];

  const mock = {
    get: vi.fn(async (keys: string | string[] | Record<string, unknown> | null) => {
      if (keys === null) {
        return { ...storage };
      }
      const keysArr = Array.isArray(keys) ? (keys as string[]) : [keys as string];
      const result: Record<string, unknown> = {};
      for (const key of keysArr) {
        if (key in storage) {
          result[key] = storage[key];
        }
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(storage, items);
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, newValue] of Object.entries(items)) {
        changes[key] = { newValue, oldValue: storage[key] };
      }
      for (const listener of listeners) {
        listener(changes);
      }
    }),
    clear: vi.fn(async () => {
      Object.keys(storage).forEach((k) => delete storage[k]);
    }),
    onChanged: {
      addListener: vi.fn((listener: (typeof listeners)[0]) => {
        listeners.push(listener);
      }),
      removeListener: vi.fn((listener: (typeof listeners)[0]) => {
        const idx = listeners.indexOf(listener);
        if (idx >= 0) listeners.splice(idx, 1);
      }),
    },
  };

  return { mock, storage, listeners };
}

describe('ConfigStore', () => {
  let browserMock: ReturnType<typeof mockBrowserStorage>;

  beforeEach(() => {
    browserMock = mockBrowserStorage();
    vi.stubGlobal('browser', {
      storage: {
        local: browserMock.mock,
        onChanged: browserMock.mock.onChanged,
      },
      i18n: createI18nMock(),
    });
    ConfigStore.resetInstance();
  });

  // #1 单例
  it('should return the same instance', () => {
    const a = ConfigStore.getInstance();
    const b = ConfigStore.getInstance();
    expect(a).toBe(b);
  });

  // #2 get 存在值
  it('should return stored value via get', async () => {
    const store = ConfigStore.getInstance();
    // 模拟 browser.storage.local.get 返回数据
    browserMock.mock.get.mockResolvedValueOnce({ providers: [{ id: 'p1' }] });
    const result = await store.get('providers');
    expect(result).toEqual([{ id: 'p1' }]);
  });

  // #3 get 不存在返回默认值
  it('should return default value when key is not stored', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({});
    const result = await store.get<unknown[]>('providers');
    expect(result).toEqual([]);
  });

  // #4 getAll 合并默认值
  it('should merge stored values with defaults', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({ providers: [{ id: 'p1' }] });
    const result = await store.getAll();
    expect(result.providers).toEqual([{ id: 'p1' }]);
    expect(result.agentSettings.maxToolRounds).toBe(99);
    expect(result.preferences.theme).toBe('system');
    expect(result.asrSettings).toEqual({ defaultEngine: 'browser', providers: [] });
  });

  it('asrSettings 读取时归一化，缺失返回默认', async () => {
    const store = ConfigStore.getInstance();

    browserMock.mock.get.mockResolvedValueOnce({});
    expect(await store.get('asrSettings')).toEqual({
      defaultEngine: 'browser',
      providers: [],
    });

    browserMock.mock.get.mockResolvedValueOnce({
      asrSettings: {
        defaultEngine: 'provider',
        providers: [{ id: 'a1', name: 'A', type: 'openai-compatible', model: 'm' }],
      },
    });
    const result = await store.get<AsrSettings>('asrSettings');
    expect(result.defaultEngine).toBe('provider');
    expect(result.providerId).toBe('a1');
    expect(result.providers[0]).toMatchObject({ id: 'a1', kind: 'file' });
  });

  it('patch asrSettings 时归一化', async () => {
    const store = ConfigStore.getInstance();
    await store.patch({
      asrSettings: { defaultEngine: 'provider', providers: [], extra: true } as never,
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      asrSettings: { defaultEngine: 'browser', providers: [] },
    });
  });

  it('onChange 对 asrSettings 做与读写一致的归一化', () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    store.onChange(callback);

    for (const listener of browserMock.listeners) {
      listener({
        asrSettings: {
          newValue: {
            defaultEngine: 'provider',
            providers: [{ id: 'a1', name: 'A', type: 'deepseek' }],
          },
        },
      });
    }

    expect(callback).toHaveBeenCalledWith({
      asrSettings: {
        defaultEngine: 'provider',
        providerId: 'a1',
        providers: [{ id: 'a1', name: 'A', kind: 'file', type: 'deepseek' }],
      },
    });
  });

  it('asrSettings 写入时归一化并丢弃未知字段', async () => {
    const store = ConfigStore.getInstance();
    await store.set('asrSettings', {
      defaultEngine: 'provider',
      providers: [{ id: 'a1', name: 'A', type: 'openai-compatible', model: 'm' }],
      unknown: true,
    } as never);

    expect(browserMock.mock.set).toHaveBeenCalledWith({
      asrSettings: {
        defaultEngine: 'provider',
        providerId: 'a1',
        providers: [{ id: 'a1', name: 'A', kind: 'file', type: 'openai-compatible', model: 'm' }],
      },
    });
  });

  it('webmcpSettings 缺失时返回默认，读取时归一化', async () => {
    const store = ConfigStore.getInstance();

    browserMock.mock.get.mockResolvedValueOnce({});
    expect(await store.get('webmcpSettings')).toEqual({
      enabled: false,
      allowedOrigins: [],
    });

    browserMock.mock.get.mockResolvedValueOnce({
      webmcpSettings: {
        enabled: true,
        allowedOrigins: ['https://example.com/a', 'not-a-url'],
      },
    });
    expect(await store.get('webmcpSettings')).toEqual({
      enabled: true,
      allowedOrigins: ['https://example.com'],
    });
  });

  it('webmcpSettings 写入与 patch 时归一化', async () => {
    const store = ConfigStore.getInstance();

    await store.set('webmcpSettings', {
      enabled: true,
      allowedOrigins: ['https://example.com', 'https://example.com'],
      unknown: true,
    } as never);
    expect(browserMock.mock.set).toHaveBeenLastCalledWith({
      webmcpSettings: { enabled: true, allowedOrigins: ['https://example.com'] },
    });

    await store.patch({
      webmcpSettings: { enabled: false, allowedOrigins: ['ftp://nope'] } as never,
    });
    expect(browserMock.mock.set).toHaveBeenLastCalledWith({
      webmcpSettings: { enabled: false, allowedOrigins: [] },
    });
  });

  it('onChange 对 webmcpSettings 做与读写一致的归一化', () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    store.onChange(callback);

    for (const listener of browserMock.listeners) {
      listener({
        webmcpSettings: {
          newValue: { enabled: true, allowedOrigins: ['https://example.com/path'] },
        },
      });
    }

    expect(callback).toHaveBeenCalledWith({
      webmcpSettings: { enabled: true, allowedOrigins: ['https://example.com'] },
    });
  });

  // #5 set
  it('should call chrome.storage.local.set', async () => {
    const store = ConfigStore.getInstance();
    await store.set('providers', [{ id: 'p2' }]);
    expect(browserMock.mock.set).toHaveBeenCalledWith({ providers: [{ id: 'p2' }] });
  });

  // #6 patch
  it('should call chrome.storage.local.set with partial', async () => {
    const store = ConfigStore.getInstance();
    await store.patch({
      preferences: {
        theme: 'dark',
        sidebarExpanded: false,
        chatDetailLevel: 'standard',
        chatColumnWidth: 920,
        readOnlyMode: false,
      },
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: {
        theme: 'dark',
        sidebarExpanded: false,
        chatDetailLevel: 'standard',
        chatColumnWidth: 920,
        readOnlyMode: false,
      },
    });
  });

  // #7 onChange 监听
  it('should trigger onChange callback', async () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    store.onChange(callback);

    // 直接触发 chrome.storage.onChanged
    const change: Record<string, chrome.storage.StorageChange> = {
      providers: { newValue: [{ id: 'p1' }] },
    };
    for (const listener of browserMock.listeners) {
      listener(change);
    }

    expect(callback).toHaveBeenCalledWith({ providers: [{ id: 'p1' }] });
  });

  it('onChange 对 preferences/floatingButtonSettings 做与读写一致的归一化', () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    store.onChange(callback);

    const change: Record<string, chrome.storage.StorageChange> = {
      preferences: { newValue: { theme: 'dark' } },
      floatingButtonSettings: {
        newValue: {
          enabled: true,
          position: null,
          blacklist: [],
          panelWidth: 9999,
          panelSize: { width: 999, height: 100 },
        },
      },
    };
    for (const listener of browserMock.listeners) {
      listener(change);
    }

    const delivered = callback.mock.calls[0]![0] as {
      preferences: { accentColor: string };
      floatingButtonSettings: {
        panelWidth?: number;
        panelSize?: { width: number; height: number };
      };
    };
    expect(delivered.preferences.accentColor).toBe('#c2410c');
    // 旧 panelWidth 保留兼容但不读取、不迁移、不清理
    expect(delivered.floatingButtonSettings.panelWidth).toBe(9999);
    // 新 panelSize 归一化到合法范围
    expect(delivered.floatingButtonSettings.panelSize).toEqual({ width: 560, height: 420 });
  });

  // #8 onChange 取消
  it('should stop listening after unsubscribe', async () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    const unsubscribe = store.onChange(callback);
    unsubscribe();

    const change: Record<string, chrome.storage.StorageChange> = {
      providers: { newValue: [{ id: 'p1' }] },
    };
    for (const listener of browserMock.listeners) {
      listener(change);
    }

    expect(callback).not.toHaveBeenCalled();
  });

  // #9 clear
  it('should call chrome.storage.local.clear', async () => {
    const store = ConfigStore.getInstance();
    await store.clear();
    expect(browserMock.mock.clear).toHaveBeenCalled();
  });

  // #10 getDefaults
  it('should return a deep copy of defaults', async () => {
    const store = ConfigStore.getInstance();
    const defaults = store.getDefaults();
    expect(defaults.providers).toEqual([]);
    expect(defaults.agentSettings.maxToolRounds).toBe(99);
    // 修改返回的值不应影响后续调用
    defaults.agentSettings.maxToolRounds = 999;
    const defaults2 = store.getDefaults();
    expect(defaults2.agentSettings.maxToolRounds).toBe(99);
  });

  // #11 resetInstance
  it('should return new instance after reset', async () => {
    const a = ConfigStore.getInstance();
    ConfigStore.resetInstance();
    const b = ConfigStore.getInstance();
    expect(a).not.toBe(b);
  });

  // #12 floatingButtonSettings 默认值
  it('should return default floatingButtonSettings when not stored', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({});
    const result = await store.get('floatingButtonSettings');
    expect(result).toEqual({ enabled: true, position: null, blacklist: [] });
  });

  it('should keep Jev disabled and unconfigured by default', async () => {
    const store = ConfigStore.getInstance();
    const result = await store.get('jevSettings');
    expect(result).toEqual({ enabled: false, apiKey: '' });
  });

  it('tabClassificationSettings 缺失时返回默认 8 类，读取时归一化', async () => {
    const store = ConfigStore.getInstance();

    browserMock.mock.get.mockResolvedValueOnce({});
    const defaults = await store.get<{
      candidateCategories: Array<{ name: string; color: string }>;
    }>('tabClassificationSettings');
    expect(defaults.candidateCategories.map((item) => item.name)).toEqual([
      '工作',
      '学习',
      '开发',
      '购物',
      '娱乐',
      '社交',
      '新闻',
      '其他',
    ]);

    browserMock.mock.get.mockResolvedValueOnce({
      tabClassificationSettings: {
        candidateCategories: [
          { name: ' 工作 ', color: 'blue' },
          { name: '工作', color: 'red' },
          { name: '无效', color: 'not-a-color' },
        ],
      },
    });
    expect(await store.get('tabClassificationSettings')).toEqual({
      candidateCategories: [{ name: '工作', color: 'blue' }],
    });
  });

  it('tabClassificationSettings 写入、patch 与 onChange 时归一化', async () => {
    const store = ConfigStore.getInstance();

    await store.set('tabClassificationSettings', {
      candidateCategories: [{ name: ' 工作 ', color: 'blue' }],
      unknown: true,
    } as never);
    expect(browserMock.mock.set).toHaveBeenLastCalledWith({
      tabClassificationSettings: { candidateCategories: [{ name: '工作', color: 'blue' }] },
    });

    await store.patch({
      tabClassificationSettings: { candidateCategories: [] },
    });
    expect(browserMock.mock.set).toHaveBeenLastCalledWith({
      tabClassificationSettings: expect.objectContaining({
        candidateCategories: expect.arrayContaining([expect.objectContaining({ name: '工作' })]),
      }),
    });

    const callback = vi.fn();
    store.onChange(callback);
    for (const listener of browserMock.listeners) {
      listener({
        tabClassificationSettings: {
          newValue: { candidateCategories: [{ name: ' 学习 ', color: 'cyan' }] },
        },
      });
    }
    expect(callback).toHaveBeenCalledWith({
      tabClassificationSettings: { candidateCategories: [{ name: '学习', color: 'cyan' }] },
    });
  });

  // #13 floatingButtonSettings 写入
  it('should set floatingButtonSettings correctly', async () => {
    const store = ConfigStore.getInstance();
    const settings = {
      enabled: false,
      position: { side: 'left' as const, top: 100 },
      blacklist: ['example.com'],
      panelSize: { width: 480, height: 600 },
    };
    await store.set('floatingButtonSettings', settings);
    expect(browserMock.mock.set).toHaveBeenCalledWith({ floatingButtonSettings: settings });
  });

  it('should normalize panelSize on write and preserve deprecated panelWidth untouched', async () => {
    const store = ConfigStore.getInstance();
    await store.set('floatingButtonSettings', {
      enabled: true,
      position: null,
      blacklist: [],
      panelWidth: 999,
      panelSize: { width: 9999, height: 100 },
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 999,
        panelSize: { width: 560, height: 420 },
      },
    });
  });

  it('should not fill default panelWidth when writing settings without it', async () => {
    const store = ConfigStore.getInstance();
    await store.set('floatingButtonSettings', {
      enabled: true,
      position: null,
      blacklist: [],
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
    });
  });

  it('should ignore legacy panelWidth on read and normalize panelSize', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 620,
        panelSize: { width: 340, height: 1000 },
      },
    });
    const result = await store.get<{
      panelWidth?: number;
      panelSize?: { width: number; height: number };
    }>('floatingButtonSettings');
    expect(result.panelWidth).toBe(620);
    expect(result.panelSize).toEqual({ width: 340, height: 1000 });
  });

  it('should drop invalid panelSize on read', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
        panelSize: { width: 'bad', height: 500 },
      },
    });
    const result = await store.get<{ panelSize?: unknown }>('floatingButtonSettings');
    expect(result.panelSize).toBeUndefined();
  });

  // #14 getAll 包含 floatingButtonSettings 默认值
  it('should include default floatingButtonSettings in getAll', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({});
    const result = await store.getAll();
    expect(result.floatingButtonSettings).toEqual({
      enabled: true,
      position: null,
      blacklist: [],
    });
  });

  // ── 主色（accentColor）读写校验 ─────────────────────

  it('get preferences 缺省主色时补默认暖橙', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      preferences: { theme: 'dark', sidebarExpanded: true },
    });
    const prefs = await store.get<{ accentColor: string }>('preferences');
    expect(prefs.accentColor).toBe('#c2410c');
  });

  it('get preferences 主色非法时回退默认暖橙', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      preferences: { theme: 'light', accentColor: 'orange' },
    });
    const prefs = await store.get<{ accentColor: string }>('preferences');
    expect(prefs.accentColor).toBe('#c2410c');
  });

  it('set preferences 写入时归一化主色并落库', async () => {
    const store = ConfigStore.getInstance();
    await store.set('preferences', {
      theme: 'light',
      sidebarExpanded: true,
      chatDetailLevel: 'standard',
      readOnlyMode: false,
      accentColor: '#2563EB',
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: expect.objectContaining({ accentColor: '#2563eb' }),
    });
  });

  it('set preferences 非法主色落库为默认暖橙', async () => {
    const store = ConfigStore.getInstance();
    await store.set('preferences', {
      theme: 'light',
      sidebarExpanded: true,
      chatDetailLevel: 'standard',
      readOnlyMode: false,
      accentColor: '#12345',
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: expect.objectContaining({ accentColor: '#c2410c' }),
    });
  });

  it('patch preferences 仅在携带主色时做校验', async () => {
    const store = ConfigStore.getInstance();
    await store.patch({
      preferences: {
        theme: 'dark',
        sidebarExpanded: false,
        chatDetailLevel: 'standard',
        chatColumnWidth: 920,
        readOnlyMode: false,
        accentColor: 'nope',
      },
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: expect.objectContaining({ accentColor: '#c2410c' }),
    });
  });

  it('getAll 合并默认值并校验主色', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      preferences: { theme: 'dark', sidebarExpanded: false, accentColor: '#XYZXYZ' },
    });
    const result = await store.getAll();
    expect(result.preferences.accentColor).toBe('#c2410c');
    expect(result.preferences.theme).toBe('dark');
  });

  it('getDefaults 包含默认主色', () => {
    const store = ConfigStore.getInstance();
    expect(store.getDefaults().preferences.accentColor).toBe('#c2410c');
  });

  // ── 聊天列宽（chatColumnWidth）读写校验 ─────────────

  it('get preferences 缺省聊天列宽时回退默认 920', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      preferences: { theme: 'light', sidebarExpanded: true },
    });
    const prefs = await store.get<{ chatColumnWidth: number }>('preferences');
    expect(prefs.chatColumnWidth).toBe(920);
  });

  it('get preferences 聊天列宽非法回退 920、越界 clamp', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      preferences: { chatColumnWidth: 'wide' },
    });
    expect((await store.get<{ chatColumnWidth: number }>('preferences')).chatColumnWidth).toBe(920);

    browserMock.mock.get.mockResolvedValueOnce({ preferences: { chatColumnWidth: 800 } });
    expect((await store.get<{ chatColumnWidth: number }>('preferences')).chatColumnWidth).toBe(920);

    browserMock.mock.get.mockResolvedValueOnce({ preferences: { chatColumnWidth: 9999 } });
    expect((await store.get<{ chatColumnWidth: number }>('preferences')).chatColumnWidth).toBe(
      1400,
    );

    browserMock.mock.get.mockResolvedValueOnce({ preferences: { chatColumnWidth: 1200 } });
    expect((await store.get<{ chatColumnWidth: number }>('preferences')).chatColumnWidth).toBe(
      1200,
    );
  });

  it('set preferences 写入时归一化聊天列宽并落库', async () => {
    const store = ConfigStore.getInstance();
    await store.set('preferences', {
      theme: 'light',
      sidebarExpanded: true,
      chatDetailLevel: 'standard',
      chatColumnWidth: 1500,
      readOnlyMode: false,
      accentColor: '#2563eb',
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: expect.objectContaining({ chatColumnWidth: 1400 }),
    });
  });

  it('patch preferences 携带聊天列宽时归一化，不携带时保持部分更新语义', async () => {
    const store = ConfigStore.getInstance();
    await store.patch({
      preferences: {
        theme: 'light',
        sidebarExpanded: true,
        chatDetailLevel: 'standard',
        chatColumnWidth: 810,
        readOnlyMode: false,
      },
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: expect.objectContaining({ chatColumnWidth: 920 }),
    });

    browserMock.mock.set.mockClear();
    await store.patch({
      preferences: { theme: 'dark' } as unknown as UserPreferences,
    });
    expect(browserMock.mock.set).toHaveBeenCalledWith({
      preferences: { theme: 'dark' },
    });
  });

  it('onChange 归一化聊天列宽', () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    store.onChange(callback);

    const change: Record<string, chrome.storage.StorageChange> = {
      preferences: { newValue: { theme: 'dark', chatColumnWidth: 5000 } },
    };
    for (const listener of browserMock.listeners) {
      listener(change);
    }

    const delivered = callback.mock.calls[0]![0] as {
      preferences: { chatColumnWidth: number };
    };
    expect(delivered.preferences.chatColumnWidth).toBe(1400);
  });

  it('sitePolicy 缺省为空策略，非法值按空处理', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({});
    expect(await store.get('sitePolicy')).toEqual({ version: 1, sites: {} });

    browserMock.mock.get.mockResolvedValueOnce({ sitePolicy: { sites: 'bad' } });
    expect(await store.get('sitePolicy')).toEqual({ version: 1, sites: {} });
  });

  it('sitePolicy 读取与写入都做归一化', async () => {
    const store = ConfigStore.getInstance();
    browserMock.mock.get.mockResolvedValueOnce({
      sitePolicy: {
        version: 3,
        sites: { 'example.com': { read: 'ALLOW', act: 'block', updatedAt: 1 } },
      },
    });
    expect(await store.get('sitePolicy')).toEqual({
      version: 1,
      sites: { 'example.com': { read: 'ask', act: 'block', updatedAt: 1 } },
    });

    await store.set('sitePolicy', {
      sites: { 'example.com': { read: 'allow', act: 'nope', updatedAt: 2 } },
    } as never);
    expect(browserMock.mock.set).toHaveBeenLastCalledWith({
      sitePolicy: {
        version: 1,
        sites: { 'example.com': { read: 'allow', act: 'ask', updatedAt: 2 } },
      },
    });
  });

  it('sitePolicy 通过 patch 与 getAll 归一化', async () => {
    const store = ConfigStore.getInstance();
    await store.patch({
      sitePolicy: {
        sites: { 'example.com': { read: 'block', act: 'allow', updatedAt: 3 } },
      },
    } as never);
    expect(browserMock.mock.set).toHaveBeenLastCalledWith({
      sitePolicy: {
        version: 1,
        sites: { 'example.com': { read: 'block', act: 'allow', updatedAt: 3 } },
      },
    });

    browserMock.mock.get.mockResolvedValueOnce({
      sitePolicy: { sites: { 'example.com': { read: 'allow', act: 'ask', updatedAt: 4 } } },
    });
    const all = await store.getAll();
    expect(all.sitePolicy.sites['example.com']!.read).toBe('allow');
  });

  it('sitePolicy 变更事件同样归一化', async () => {
    const store = ConfigStore.getInstance();
    const callback = vi.fn();
    store.onChange(callback);
    for (const listener of browserMock.listeners) {
      listener({ sitePolicy: { newValue: { sites: { 'a.com': { read: 'allow' } } } } });
    }
    expect(callback).toHaveBeenCalledWith({
      sitePolicy: {
        version: 1,
        sites: { 'a.com': { read: 'allow', act: 'ask', updatedAt: 0 } },
      },
    });
  });
});

import { describe, it, expect, vi } from 'vitest';
import { SessionsProxy } from '../proxies/sessions-proxy';
import type { IBrowserAdapter } from '@/adapters/types';

function createMockAdapter(): IBrowserAdapter {
  return {
    browserType: 'chrome',
    tabs: {} as any,
    windows: {} as any,
    tabGroups: {} as any,
    history: {} as any,
    notifications: {} as any,
    bookmarks: {} as any,
    downloads: {} as any,
    cookies: {} as any,
    sessions: {
      getRecentlyClosed: vi
        .fn()
        .mockResolvedValue([{ lastModified: 1000, tab: { id: 1, title: 'Tab1' } }]),
      restore: vi.fn().mockResolvedValue({ lastModified: 1000, tab: { id: 1, title: 'Restored' } }),
    },
    storage: {} as any,
    clipboard: {} as any,
    addListener: vi.fn(),
  } as unknown as IBrowserAdapter;
}

describe('SessionsProxy', () => {
  it('restore 委托给 adapter.sessions.restore', async () => {
    const adapter = createMockAdapter();
    const proxy = new SessionsProxy(adapter);

    const result = await proxy.restore({ sessionId: 's1' });

    expect(adapter.sessions.restore).toHaveBeenCalledWith('s1');
    expect(result.tab?.title).toBe('Restored');
  });

  it('restore 遇到无效 ID 时把浏览器异常向上抛出，由工具层转换为失败', async () => {
    const adapter = createMockAdapter();
    vi.mocked(adapter.sessions.restore).mockRejectedValue(new Error('Invalid session id'));
    const proxy = new SessionsProxy(adapter);

    await expect(proxy.restore({ sessionId: 'missing' })).rejects.toThrow('Invalid session id');
  });

  it('list 默认最多返回 25 条最近关闭记录', async () => {
    const adapter = createMockAdapter();
    const proxy = new SessionsProxy(adapter);

    const result = await proxy.list();

    expect(adapter.sessions.getRecentlyClosed).toHaveBeenCalledWith({ maxResults: 25 });
    expect(result).toHaveLength(1);
  });

  it('list 透传调用方过滤条件', async () => {
    const adapter = createMockAdapter();
    const proxy = new SessionsProxy(adapter);

    const result = await proxy.list({ maxResults: 10 });

    expect(adapter.sessions.getRecentlyClosed).toHaveBeenCalledWith({ maxResults: 10 });
    expect(result).toHaveLength(1);
  });
});

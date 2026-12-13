import { describe, it, expect, vi } from 'vitest';
import { openCitationSource } from '../source-navigation';
import type { IJsonRpcClient } from '@/shared/types';

function makeRpc(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    request: vi.fn().mockImplementation((method: string) => {
      if (method in overrides) {
        const value = overrides[method];
        return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
      }
      return Promise.resolve({});
    }),
  } as unknown as Pick<IJsonRpcClient, 'request'>;
}

describe('openCitationSource', () => {
  it('有 tabId 时切换标签页并聚焦其窗口', async () => {
    const rpc = makeRpc({ 'tabs.get': { id: 7, windowId: 2 } });

    await expect(
      openCitationSource(rpc, { ref: 1, url: 'https://a.test/', tabId: 7 }),
    ).resolves.toBe(true);

    expect(rpc.request).toHaveBeenCalledWith('tabs.update', {
      tabId: 7,
      updateProperties: { active: true },
    });
    expect(rpc.request).toHaveBeenCalledWith('tabs.get', { tabId: 7 });
    expect(rpc.request).toHaveBeenCalledWith('windows.update', {
      windowId: 2,
      updateInfo: { focused: true },
    });
    expect(rpc.request).not.toHaveBeenCalledWith('tabs.create', expect.anything());
  });

  it('窗口聚焦失败（如 Firefox 无 windows）时仍视为切换成功', async () => {
    const rpc = makeRpc({
      'tabs.get': { id: 7, windowId: 2 },
      'windows.update': new Error('windows API unavailable'),
    });

    await expect(
      openCitationSource(rpc, { ref: 1, url: 'https://a.test/', tabId: 7 }),
    ).resolves.toBe(true);
  });

  it('没有 tabId 时用新标签打开 URL', async () => {
    const rpc = makeRpc();

    await expect(openCitationSource(rpc, { ref: 1, url: 'https://a.test/' })).resolves.toBe(true);

    expect(rpc.request).toHaveBeenCalledWith('tabs.create', {
      createProperties: { url: 'https://a.test/' },
    });
  });

  it('标签已关闭时回退到 URL 新标签打开', async () => {
    const rpc = makeRpc({ 'tabs.update': new Error('tab closed') });

    await expect(
      openCitationSource(rpc, { ref: 1, url: 'https://a.test/', tabId: 7 }),
    ).resolves.toBe(true);

    expect(rpc.request).toHaveBeenCalledWith('tabs.create', {
      createProperties: { url: 'https://a.test/' },
    });
  });

  it('无法打开的 URL 返回 false，供 UI 给出降级提示', async () => {
    const blocked = makeRpc({ 'tabs.create': new Error('blocked') });
    await expect(openCitationSource(blocked, { ref: 1, url: 'https://a.test/' })).resolves.toBe(
      false,
    );

    const unsupported = makeRpc();
    await expect(
      openCitationSource(unsupported, { ref: 2, url: 'chrome://settings/' }),
    ).resolves.toBe(false);
    expect(unsupported.request).not.toHaveBeenCalled();
  });
});

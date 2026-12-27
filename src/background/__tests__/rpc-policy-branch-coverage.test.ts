import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IBrowserAdapter } from '@/adapters/types';
import { ConfigStore } from '@/shared/storage';
import { RpcPolicy, RPC_METHOD_POLICIES } from '../rpc-policy';

function makeAdapter() {
  return {
    tabs: {
      get: vi.fn(async (id: number) => ({ id })),
      query: vi.fn(async () => []),
    },
    windows: { get: vi.fn(async (id: number) => ({ id })) },
  } as unknown as IBrowserAdapter;
}

function stubBrowser(options: { expert?: boolean; permissions?: string[] } = {}) {
  const storage: Record<string, unknown> = {
    expertModeSettings: { enabled: options.expert ?? false, switches: {} },
  };
  const local = {
    get: vi.fn(async (keys: string) => (keys in storage ? { [keys]: storage[keys] } : {})),
    set: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
  };
  vi.stubGlobal('browser', {
    storage: { local, onChanged: local.onChanged },
    permissions: {
      getAll: vi.fn(async () => ({
        permissions: options.permissions ?? [],
        origins: [],
      })),
    },
  });
  ConfigStore.resetInstance();
}

describe('RpcPolicy 分支覆盖', () => {
  let adapter: ReturnType<typeof makeAdapter>;
  let now: number;

  beforeEach(() => {
    adapter = makeAdapter();
    now = 1_000;
    stubBrowser();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    ConfigStore.resetInstance();
    delete (RPC_METHOD_POLICIES as Record<string, unknown>)['test.unknownSiteTarget'];
  });

  function policy() {
    return new RpcPolicy(adapter, () => now);
  }

  it('siteKey 为空字符串或超过长度上限时按未绑定处理', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical', siteKey: '   ' });
    expect(await p.check('cookies.get', { url: 'https://example.com' })).toMatchObject({
      allowed: false,
    });

    p.clear();
    p.approve({ riskLevel: 'critical', siteKey: 'x'.repeat(513) });
    expect(await p.check('cookies.get', { url: 'https://example.com' })).toMatchObject({
      allowed: false,
    });
  });

  it('target=tab 方法校验 tabId 有效性并放行合法目标', async () => {
    stubBrowser({ expert: true, permissions: ['debugger'] });
    const p = policy();
    p.approve({ riskLevel: 'critical', targetIds: [5] });

    expect(await p.check('debugger.attach', { tabId: 5 })).toEqual({ allowed: true });
    expect(adapter.tabs.get).toHaveBeenCalledWith(5);

    expect(await p.check('debugger.attach', {})).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });
    expect(await p.check('debugger.attach', { tabId: '5' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });
    expect(await p.check('debugger.attach', { tabId: Number.POSITIVE_INFINITY })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });
  });

  it('target=window 方法校验 windowId 并检查窗口存在性', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', targetIds: [3] });

    expect(await p.check('windows.remove', { windowId: 3 })).toEqual({ allowed: true });
    expect(adapter.windows.get).toHaveBeenCalledWith(3);

    expect(await p.check('windows.remove', {})).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });
    expect(await p.check('windows.remove', { windowId: '3' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });
    expect(await p.check('windows.remove', { windowId: Number.NaN })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });

    (adapter.windows.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
    expect(await p.check('windows.remove', { windowId: 3 })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('目标不存在'),
    });
  });

  it('票据 targetIds 为空时不能覆盖需要目标的请求', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high' });

    expect(await p.check('tabs.remove', { tabIds: [1] })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('审批'),
    });
  });

  it('未知 siteTarget 默认分支 fail closed', async () => {
    (RPC_METHOD_POLICIES as Record<string, unknown>)['test.unknownSiteTarget'] = {
      riskLevel: 'high',
      siteTarget: 'unknown' as never,
    };
    const p = policy();
    p.approve({ riskLevel: 'high', siteKey: 'example.com' });

    expect(await p.check('test.unknownSiteTarget', { url: 'https://example.com' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('无法解析目标站点'),
    });
  });
});

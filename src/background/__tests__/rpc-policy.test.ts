import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IBrowserAdapter } from '@/adapters/types';
import { ConfigStore } from '@/shared/storage';
import { RpcPolicy } from '../rpc-policy';

function makeAdapter() {
  return {
    tabs: {
      get: vi.fn(async (id: number) => ({ id })),
      query: vi.fn(async () => [{ id: 9, url: 'https://example.com/page' }]),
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
  return { storage, local };
}

describe('RpcPolicy', () => {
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
  });

  function policy() {
    return new RpcPolicy(adapter, () => now);
  }

  it('低/中风险方法直接放行', async () => {
    const p = policy();
    expect(await p.check('tabs.query')).toEqual({ allowed: true });
    expect(await p.check('tabs.update')).toEqual({ allowed: true });
  });

  it('未登记方法默认拒绝', async () => {
    expect(await policy().check('unknown.method')).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('未登记'),
    });
  });

  it('高风险方法缺少票据时拒绝', async () => {
    expect(await policy().check('tabs.remove', { tabIds: [1] })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('审批'),
    });
  });

  it('用户批准后，票据 + 目标匹配时允许', async () => {
    const p = policy();
    const approval = p.approve({ riskLevel: 'high', targetIds: [1, 2] });
    expect(approval.success).toBe(true);

    expect(await p.check('tabs.remove', { tabIds: [1] })).toEqual({ allowed: true });
    expect(adapter.tabs.get).toHaveBeenCalledWith(1);
  });

  it('目标不在票据范围内时拒绝', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', targetIds: [1] });

    expect(await p.check('tabs.remove', { tabIds: [2] })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('审批'),
    });
  });

  it('目标不存在时拒绝', async () => {
    (adapter.tabs.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
    const p = policy();
    p.approve({ riskLevel: 'high', targetIds: [1] });

    expect(await p.check('tabs.remove', { tabIds: [1] })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('目标不存在'),
    });
  });

  it('高风险方法缺少目标参数时拒绝', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', targetIds: [1] });
    expect(await p.check('tabs.remove', {})).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('缺少目标'),
    });
  });

  it('票据过期后拒绝', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', targetIds: [1] });
    now += 61_000;
    expect(await p.check('tabs.remove', { tabIds: [1] })).toMatchObject({
      allowed: false,
    });
  });

  it('critical 方法需要 Expert Mode', async () => {
    stubBrowser({ expert: false });
    const p = policy();
    p.approve({ riskLevel: 'critical' });
    expect(await p.check('cookies.get', { url: 'https://example.com' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('Expert Mode'),
    });
  });

  it('critical + Expert + 票据时允许', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical', siteKey: 'example.com' });
    expect(await p.check('cookies.get', { url: 'https://example.com' })).toEqual({
      allowed: true,
    });
  });

  it('cookies 票据站点不匹配时拒绝', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical', siteKey: 'example.com' });

    expect(await p.check('cookies.get', { url: 'https://evil.example.net/a' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('example.net'),
    });
  });

  it('cookies 票据缺少站点绑定时 fail closed', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical' });

    expect(await p.check('cookies.get', { url: 'https://example.com' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('站点'),
    });
  });

  it('cookies 仅给 domain 时按注册域校验', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical', siteKey: 'example.com' });

    expect(await p.check('cookies.getAll', { domain: '.example.com' })).toEqual({ allowed: true });
    expect(await p.check('cookies.getAll', { domain: '.other.com' })).toMatchObject({
      allowed: false,
    });
  });

  it('cookies 无 url/domain 时拒绝，不回退到活动标签页', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical', siteKey: 'example.com' });

    expect(await p.check('cookies.getAll', {})).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('无法解析目标站点'),
    });
    expect(adapter.tabs.query).not.toHaveBeenCalled();
  });

  it('tabs.captureScreenshot 绑定活动标签页站点，切换站点后拒绝', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', siteKey: 'example.com' });

    expect(await p.check('tabs.captureScreenshot')).toEqual({ allowed: true });

    // 审批后用户切到另一站点（或页面重定向）：票据不再匹配
    (adapter.tabs.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: 10, url: 'https://other.example.org/page' },
    ]);
    expect(await p.check('tabs.captureScreenshot')).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('example.org'),
    });
  });

  it('无法解析目标站点时拒绝站点绑定方法', async () => {
    (adapter.tabs.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
    const p = policy();
    p.approve({ riskLevel: 'high', siteKey: 'example.com' });

    expect(await p.check('tabs.captureScreenshot')).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('无法解析目标站点'),
    });
  });

  it('活动标签页缺少 URL 或查询失败时 fail closed', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', siteKey: 'example.com' });

    (adapter.tabs.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{ id: 9 }]);
    expect(await p.check('tabs.captureScreenshot')).toMatchObject({ allowed: false });

    (adapter.tabs.query as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('tabs down'));
    expect(await p.check('tabs.captureScreenshot')).toMatchObject({ allowed: false });
  });

  it('非站点绑定方法不受票据站点字段影响', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high', targetIds: [1], siteKey: 'example.com' });

    expect(await p.check('tabs.remove', { tabIds: [1] })).toEqual({ allowed: true });
  });

  it('非法 siteKey 按未绑定处理，站点绑定方法 fail closed', async () => {
    stubBrowser({ expert: true });
    const p = policy();
    p.approve({ riskLevel: 'critical', siteKey: 42 });

    expect(await p.check('cookies.get', { url: 'https://example.com' })).toMatchObject({
      allowed: false,
    });
  });

  it('Expert 方法缺少可选权限时拒绝', async () => {
    stubBrowser({ expert: true, permissions: [] });
    const p = policy();
    p.approve({ riskLevel: 'critical' });
    expect(await p.check('management.setEnabled', { id: 'x', enabled: true })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('management'),
    });
  });

  it('Expert 方法有权限 + 票据时允许', async () => {
    stubBrowser({ expert: true, permissions: ['management'] });
    const p = policy();
    p.approve({ riskLevel: 'critical' });
    expect(await p.check('management.setEnabled', { id: 'x', enabled: true })).toEqual({
      allowed: true,
    });
  });

  it('低风险 Expert 方法同样要求 Expert Mode', async () => {
    stubBrowser({ expert: false });
    expect(await policy().check('proxy.getSettings')).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('Expert Mode'),
    });
  });

  it('票据风险等级不能低于方法风险', async () => {
    const p = policy();
    p.approve({ riskLevel: 'high' });
    expect(await p.check('history.deleteAll')).toMatchObject({ allowed: false });
  });

  it('拒绝非法风险等级的票据', () => {
    expect(() => policy().approve({ riskLevel: 'low' })).toThrow('风险等级无效');
  });
});

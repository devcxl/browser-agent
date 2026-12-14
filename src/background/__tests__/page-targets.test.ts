import { describe, it, expect, vi } from 'vitest';
import { PageTargets } from '../page-targets';
import type { PageTargetBinding } from '@/shared/types/page-target';

function createAdapter() {
  return {
    tabs: {
      query: vi.fn(),
      get: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    windows: {
      get: vi.fn().mockResolvedValue({ id: 10 }),
      update: vi.fn(),
    },
  };
}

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

async function allowWindow(targets: PageTargets, windowId = 10) {
  await targets.registerWindow({ windowId });
}

describe('PageTargets', () => {
  it('保留发起标签与可信窗口供分屏复用', () => {
    const targets = new PageTargets(createAdapter() as never, 10, 3);

    expect(targets.getTrustedWindowId()).toBe(10);
    expect(targets.getCallerTabId()).toBe(3);
  });

  it('登记面板发起窗口后才允许选页，并只返回该窗口的可操作网页', async () => {
    const adapter = createAdapter();
    adapter.tabs.query.mockResolvedValue([
      tab({ id: 1, title: 'Extension', url: 'chrome-extension://ext/sidepanel.html' }),
      tab({ id: 2, title: 'Order', url: 'https://shop.example/order', active: false }),
      tab({ id: 3, title: 'Settings', url: 'chrome://settings' }),
    ]);
    const targets = new PageTargets(adapter as never);

    await expect(targets.listCandidates({ windowId: 10 })).rejects.toThrow('发起窗口');

    await allowWindow(targets);
    const result = await targets.listCandidates({ windowId: 10 });

    expect(adapter.tabs.query).toHaveBeenCalledWith({ windowId: 10 });
    expect(result.windowId).toBe(10);
    expect(result.activePage).toMatchObject({ tabId: 1, operable: false });
    expect(result.candidates.map((item) => item.tabId)).toEqual([2]);
  });

  it('拒绝调用端伪造未登记窗口跨窗选页', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets, 10);

    await expect(targets.listCandidates({ windowId: 20 })).rejects.toThrow('发起来源窗口');
    expect(adapter.tabs.query).not.toHaveBeenCalled();
  });

  it('两个窗口有同域标签时只返回发起窗口候选，不跨窗口合并', async () => {
    const adapter = createAdapter();
    adapter.tabs.query.mockImplementation(async (query: { windowId?: number }) => {
      if (query.windowId === 10) {
        return [tab({ id: 2, windowId: 10, url: 'https://shop.example/order/a' })];
      }
      return [tab({ id: 22, windowId: 20, url: 'https://shop.example/order/b' })];
    });
    const firstTargets = new PageTargets(adapter as never);
    const secondTargets = new PageTargets(adapter as never);
    await allowWindow(firstTargets, 10);
    await allowWindow(secondTargets, 20);

    const first = await firstTargets.listCandidates({ windowId: 10 });
    const second = await secondTargets.listCandidates({ windowId: 20 });

    expect(first.candidates.map((item) => item.tabId)).toEqual([2]);
    expect(second.candidates.map((item) => item.tabId)).toEqual([22]);
  });

  it('核验有效目标时返回最新 URL/标题，不重新导航', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(
      tab({ title: 'Order updated', url: 'https://shop.example/order/paid' }),
    );
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    const result = await targets.verify({ binding });

    expect(result.status).toBe('valid');
    expect(result.binding).toMatchObject({
      windowId: 10,
      tabId: 2,
      title: 'Order updated',
      url: 'https://shop.example/order/paid',
    });
    expect(adapter.tabs.update).not.toHaveBeenCalled();
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('同站点内路径变化仍有效，但 HTTP(S) 跳到另一站点立即失效', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'https://shop.example/order/paid?step=2' }));
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'valid' });

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'https://evil.example/order' }));
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'navigated' });
  });

  it('目标关闭、移窗、受限或窗口未登记时给出可解释状态，不寻找同域替代页', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'missing' });

    adapter.tabs.get.mockResolvedValueOnce(tab({ windowId: 11 }));
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'moved' });

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'chrome://settings' }));
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'restricted' });

    expect(adapter.tabs.query).not.toHaveBeenCalled();
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('未登记发起窗口时 target RPC 一律失败，而不是回退猜窗口', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab());
    const targets = new PageTargets(adapter as never);

    await expect(targets.verify({ binding })).rejects.toThrow('尚未登记发起窗口');
    expect(adapter.tabs.get).not.toHaveBeenCalled();
  });

  it('同一连接首次登记窗口后拒绝再登记其他窗口', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets, 10);

    await expect(targets.registerWindow({ windowId: 20 })).rejects.toThrow('已绑定其他发起窗口');
  });

  it('拒绝畸形绑定与缺失参数，失败关闭而不是猜默认值', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    await expect(targets.verify()).rejects.toThrow('页面目标参数无效');
    await expect(targets.verify({ binding: { windowId: 10, tabId: 2 } })).rejects.toThrow(
      '页面目标参数无效',
    );
    await expect(
      targets.verify({ binding: { windowId: '10', tabId: 2, url: 'https://x.test/' } }),
    ).rejects.toThrow('页面目标参数无效');
    await expect(
      targets.verify({ binding: { windowId: 10, tabId: '2', url: 'https://x.test/' } }),
    ).rejects.toThrow('页面目标参数无效');
  });

  it('登记窗口缺少 id 或窗口不存在时拒绝', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);

    await expect(targets.registerWindow({})).rejects.toThrow('缺少发起窗口');
    adapter.windows.get.mockRejectedValueOnce(new Error('No window'));
    await expect(targets.registerWindow({ windowId: 10 })).rejects.toThrow('发起窗口不存在');
  });

  it('没有活动标签时 activePage 为 null，非法 windowId 仍使用本连接窗口', async () => {
    const adapter = createAdapter();
    adapter.tabs.query.mockResolvedValue([tab({ active: false })]);
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    const result = await targets.listCandidates({ windowId: 'not-a-number' });

    expect(result.activePage).toBeNull();
    expect(result.windowId).toBe(10);
  });

  it('实时标签缺少数值 id 时按缺失处理', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValueOnce({ windowId: 10, url: 'https://shop.example/order' });
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'missing' });
  });

  it('有效目标标题为空时保留原绑定标题', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab({ title: '' }));
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    const result = await targets.verify({ binding });

    expect(result.status).toBe('valid');
    expect(result.binding.title).toBe('Order');
  });

  it('绑定缺少 boundAt 时补当前时间，不把数据形状差异当作失效', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab());
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    const result = await targets.verify({
      binding: { windowId: 10, tabId: 2, url: 'https://shop.example/order' },
    });

    expect(result.status).toBe('valid');
    expect(result.binding.boundAt).toBeGreaterThan(0);
  });

  it('窗口聚焦失败不影响已完成的标签定位', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab());
    adapter.windows.update.mockRejectedValueOnce(new Error('windows unavailable'));
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    await expect(targets.focus({ binding })).resolves.toMatchObject({ success: true });
    expect(adapter.tabs.update).toHaveBeenCalledWith(2, { active: true });
  });

  it('批量核验非数组或缺少 id 的标签时安全降级', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValueOnce({ windowId: 10, url: 'https://shop.example/order' });
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    await expect(targets.verifyTabs({ tabIds: 'nope' })).resolves.toEqual({ tabs: [] });
    await expect(targets.verifyTabs({ tabIds: [2] })).resolves.toEqual({
      tabs: [{ tabId: 2, status: 'missing' }],
    });
  });
  it('两个连接各自固定窗口，A 不能验证、定位或批量核验 B 的标签', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockImplementation(async (tabId: number) =>
      tab({
        id: tabId,
        windowId: tabId === 22 ? 20 : 10,
        url: 'https://shop.example/order',
      }),
    );
    const sessionA = new PageTargets(adapter as never);
    const sessionB = new PageTargets(adapter as never);
    await allowWindow(sessionA, 10);
    await allowWindow(sessionB, 20);
    const bindingB: PageTargetBinding = {
      windowId: 20,
      tabId: 22,
      url: 'https://shop.example/order',
      boundAt: 1,
    };

    await expect(sessionA.verify({ binding: bindingB })).resolves.toMatchObject({
      status: 'untrustedWindow',
    });
    await expect(sessionA.focus({ binding: bindingB })).resolves.toMatchObject({
      success: false,
      status: 'untrustedWindow',
    });
    await expect(sessionA.verifyTabs({ tabIds: [22] })).resolves.toMatchObject({
      tabs: [{ tabId: 22, status: 'untrustedWindow' }],
    });
    expect(adapter.tabs.update).not.toHaveBeenCalled();
  });

  it('定位只聚焦有效标签与所属窗口，不导航、不创建标签', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab());
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    await expect(targets.focus({ binding })).resolves.toMatchObject({ success: true });
    expect(adapter.tabs.update).toHaveBeenCalledWith(2, { active: true });
    expect(adapter.windows.update).toHaveBeenCalledWith(10, { focused: true });
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('目标失效时定位直接失败，不尝试打开旧网址或替代页', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab({ windowId: 11 }));
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    await expect(targets.focus({ binding })).resolves.toMatchObject({
      success: false,
      status: 'moved',
    });
    expect(adapter.tabs.update).not.toHaveBeenCalled();
    expect(adapter.windows.update).not.toHaveBeenCalled();
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('批量核验返回标签实时窗口与可操作状态', async () => {
    const adapter = createAdapter();
    adapter.tabs.get
      .mockResolvedValueOnce(tab({ id: 2 }))
      .mockRejectedValueOnce(new Error('No tab'))
      .mockResolvedValueOnce(tab({ id: 4, url: 'chrome://settings' }));
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    const result = await targets.verifyTabs({ tabIds: [2, 3, 4, 2, 'x'] });

    expect(result.tabs).toEqual([
      { tabId: 2, status: 'valid', page: expect.objectContaining({ tabId: 2 }) },
      { tabId: 3, status: 'missing' },
      { tabId: 4, status: 'restricted', page: expect.objectContaining({ tabId: 4 }) },
    ]);
  });

  it('内容脚本请求前核验标签存在、属于发起窗口且是可操作网页', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets);

    adapter.tabs.get.mockResolvedValueOnce(tab());
    await expect(targets.assertOperable(2)).resolves.toBeUndefined();

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'chrome://settings' }));
    await expect(targets.assertOperable(2)).rejects.toThrow('不是可操作的网页');

    adapter.tabs.get.mockResolvedValueOnce(tab({ windowId: 11 }));
    await expect(targets.assertOperable(2)).rejects.toThrow('不属于本连接的发起来源窗口');

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    await expect(targets.assertOperable(2)).rejects.toThrow('不存在');
  });
});

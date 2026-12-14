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

    await expect(targets.listCandidates({ windowId: 20 })).rejects.toThrow('发起窗口');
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
    const targets = new PageTargets(adapter as never);
    await allowWindow(targets, 10);
    await allowWindow(targets, 20);

    const first = await targets.listCandidates({ windowId: 10 });
    const second = await targets.listCandidates({ windowId: 20 });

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

  it('未登记窗口的绑定一律拒绝，即使标签存在', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue(tab());
    const targets = new PageTargets(adapter as never);

    await expect(targets.verify({ binding })).resolves.toMatchObject({
      status: 'untrustedWindow',
    });
    expect(adapter.tabs.get).not.toHaveBeenCalled();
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

    const result = await targets.verifyTabs({ tabIds: [2, 3, 4, 2, 'x'] });

    expect(result.tabs).toEqual([
      { tabId: 2, status: 'valid', page: expect.objectContaining({ tabId: 2 }) },
      { tabId: 3, status: 'missing' },
      { tabId: 4, status: 'restricted', page: expect.objectContaining({ tabId: 4 }) },
    ]);
  });

  it('内容脚本请求前核验标签存在且是可操作网页', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);

    adapter.tabs.get.mockResolvedValueOnce(tab());
    await expect(targets.assertOperable(2)).resolves.toBeUndefined();

    adapter.tabs.get.mockResolvedValueOnce(tab({ url: 'chrome://settings' }));
    await expect(targets.assertOperable(2)).rejects.toThrow('不是可操作的网页');

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    await expect(targets.assertOperable(2)).rejects.toThrow('不存在');
  });
});

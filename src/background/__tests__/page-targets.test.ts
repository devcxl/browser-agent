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
      update: vi.fn(),
    },
  };
}

const binding: PageTargetBinding = {
  windowId: 10,
  tabId: 2,
  url: 'https://shop.example/order',
  title: 'Order',
  boundAt: 1,
};

describe('PageTargets', () => {
  it('选页只返回指定窗口的可操作网页，并排除活动扩展页', async () => {
    const adapter = createAdapter();
    adapter.tabs.query.mockResolvedValue([
      {
        id: 1,
        index: 0,
        windowId: 10,
        groupId: -1,
        title: 'Extension',
        url: 'chrome-extension://ext/sidepanel.html',
        active: true,
        pinned: false,
        discarded: false,
        incognito: false,
      },
      {
        id: 2,
        index: 1,
        windowId: 10,
        groupId: -1,
        title: 'Order',
        url: 'https://shop.example/order',
        active: false,
        pinned: false,
        discarded: false,
        incognito: false,
      },
      {
        id: 3,
        index: 2,
        windowId: 10,
        groupId: -1,
        title: 'Settings',
        url: 'chrome://settings',
        active: false,
        pinned: false,
        discarded: false,
        incognito: false,
      },
    ]);
    const targets = new PageTargets(adapter as never);

    const result = await targets.listCandidates({ windowId: 10 });

    expect(adapter.tabs.query).toHaveBeenCalledWith({ windowId: 10 });
    expect(result.windowId).toBe(10);
    expect(result.activePage).toMatchObject({ tabId: 1, operable: false });
    expect(result.candidates.map((item) => item.tabId)).toEqual([2]);
  });

  it('两个窗口有同域标签时只返回指定窗口的候选，不跨窗口合并', async () => {
    const adapter = createAdapter();
    adapter.tabs.query.mockImplementation(async (query: { windowId?: number }) => {
      if (query.windowId === 10) {
        return [
          {
            id: 2,
            index: 0,
            windowId: 10,
            groupId: -1,
            title: 'Order A',
            url: 'https://shop.example/order/a',
            active: true,
            pinned: false,
            discarded: false,
            incognito: false,
          },
        ];
      }
      return [
        {
          id: 22,
          index: 0,
          windowId: 20,
          groupId: -1,
          title: 'Order B',
          url: 'https://shop.example/order/b',
          active: true,
          pinned: false,
          discarded: false,
          incognito: false,
        },
      ];
    });
    const targets = new PageTargets(adapter as never);

    const first = await targets.listCandidates({ windowId: 10 });
    const second = await targets.listCandidates({ windowId: 20 });

    expect(first.windowId).toBe(10);
    expect(first.candidates.map((item) => item.tabId)).toEqual([2]);
    expect(first.candidates[0]!.url).toBe('https://shop.example/order/a');
    expect(second.windowId).toBe(20);
    expect(second.candidates.map((item) => item.tabId)).toEqual([22]);
    expect(second.candidates[0]!.url).toBe('https://shop.example/order/b');
  });

  it('未提供 windowId 时只从当前窗口取活动页定位窗口，不跨窗口回退', async () => {
    const adapter = createAdapter();
    adapter.tabs.query
      .mockResolvedValueOnce([
        {
          id: 9,
          index: 0,
          windowId: 22,
          groupId: -1,
          title: 'Current',
          url: 'https://current.example/',
          active: true,
          pinned: false,
          discarded: false,
          incognito: false,
        },
      ])
      .mockResolvedValueOnce([]);
    const targets = new PageTargets(adapter as never);

    const result = await targets.listCandidates();

    expect(adapter.tabs.query).toHaveBeenNthCalledWith(1, {
      active: true,
      currentWindow: true,
    });
    expect(adapter.tabs.query).toHaveBeenNthCalledWith(2, { windowId: 22 });
    expect(result.windowId).toBe(22);
    expect(result.candidates).toEqual([]);
  });

  it('核验有效目标时返回最新 URL/标题，不重新导航', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue({
      id: 2,
      windowId: 10,
      title: 'Order updated',
      url: 'https://shop.example/order/paid',
    });
    const targets = new PageTargets(adapter as never);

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

  it('目标关闭、移窗或受限时给出可解释状态，不寻找同域替代页', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'missing' });

    adapter.tabs.get.mockResolvedValueOnce({
      id: 2,
      windowId: 11,
      title: 'Order',
      url: 'https://shop.example/order',
    });
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'moved' });

    adapter.tabs.get.mockResolvedValueOnce({
      id: 2,
      windowId: 10,
      title: 'Settings',
      url: 'chrome://settings',
    });
    await expect(targets.verify({ binding })).resolves.toMatchObject({ status: 'restricted' });

    expect(adapter.tabs.query).not.toHaveBeenCalled();
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('定位只聚焦有效标签与所属窗口，不导航、不创建标签', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue({
      id: 2,
      windowId: 10,
      title: 'Order',
      url: 'https://shop.example/order',
    });
    const targets = new PageTargets(adapter as never);

    await expect(targets.focus({ binding })).resolves.toMatchObject({ success: true });
    expect(adapter.tabs.update).toHaveBeenCalledWith(2, { active: true });
    expect(adapter.windows.update).toHaveBeenCalledWith(10, { focused: true });
    expect(adapter.tabs.update).not.toHaveBeenCalledWith(
      2,
      expect.objectContaining({ url: expect.anything() }),
    );
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('目标失效时定位直接失败，不尝试打开旧网址或替代页', async () => {
    const adapter = createAdapter();
    adapter.tabs.get.mockResolvedValue({
      id: 2,
      windowId: 11,
      title: 'Order',
      url: 'https://shop.example/order',
    });
    const targets = new PageTargets(adapter as never);

    await expect(targets.focus({ binding })).resolves.toMatchObject({
      success: false,
      status: 'moved',
    });
    expect(adapter.tabs.update).not.toHaveBeenCalled();
    expect(adapter.windows.update).not.toHaveBeenCalled();
    expect(adapter.tabs.create).not.toHaveBeenCalled();
  });

  it('内容脚本请求前核验标签存在且是可操作网页', async () => {
    const adapter = createAdapter();
    const targets = new PageTargets(adapter as never);

    adapter.tabs.get.mockResolvedValueOnce({ id: 2, url: 'https://shop.example/' });
    await expect(targets.assertOperable(2)).resolves.toBeUndefined();

    adapter.tabs.get.mockResolvedValueOnce({ id: 2, url: 'chrome://settings' });
    await expect(targets.assertOperable(2)).rejects.toThrow('不是可操作的网页');

    adapter.tabs.get.mockRejectedValueOnce(new Error('No tab'));
    await expect(targets.assertOperable(2)).rejects.toThrow('不存在');
  });
});

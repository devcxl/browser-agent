import { describe, it, expect, vi } from 'vitest';
import { PageTargetController } from '../page-target-controller';
import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import type { PageTargetBinding } from '@/shared/types/page-target';

function createRpc() {
  return { request: vi.fn() } as unknown as Pick<IJsonRpcClient, 'request'>;
}

const binding: PageTargetBinding = {
  windowId: 10,
  tabId: 2,
  url: 'https://shop.example/order',
  title: 'Order',
  boundAt: 1,
};

describe('PageTargetController', () => {
  it('先读取扩展页所在窗口的活动标签，再按 windowId 请求候选', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request)
      .mockResolvedValueOnce([
        { id: 1, windowId: 10, url: 'chrome-extension://ext/sidepanel.html', active: true },
      ])
      .mockResolvedValueOnce({ windowId: 10, activePage: null, candidates: [] });
    const controller = new PageTargetController(rpc);

    const result = await controller.listCurrentWindow();

    expect(rpc.request).toHaveBeenNthCalledWith(1, 'tabs.query', {
      queryInfo: { active: true, currentWindow: true },
    });
    expect(rpc.request).toHaveBeenNthCalledWith(2, 'target.listCandidates', { windowId: 10 });
    expect(result.windowId).toBe(10);
  });

  it('无法确定窗口时不传 windowId，由后台只使用当前窗口', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce({ windowId: 11, activePage: null, candidates: [] });
    const controller = new PageTargetController(rpc);

    await controller.listCurrentWindow();

    expect(rpc.request).toHaveBeenNthCalledWith(2, 'target.listCandidates', {});
  });

  it('核验与定位只调用对应后台方法', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request)
      .mockResolvedValueOnce({ status: 'valid', binding })
      .mockResolvedValueOnce({ success: true, status: 'valid' });
    const controller = new PageTargetController(rpc);

    await controller.verify(binding);
    await controller.focus(binding);

    expect(rpc.request).toHaveBeenNthCalledWith(1, 'target.verify', { binding });
    expect(rpc.request).toHaveBeenNthCalledWith(2, 'target.focus', { binding });
  });
});

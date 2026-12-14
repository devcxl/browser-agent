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
  it('用面板自身 windows.getCurrent 固定窗口，登记后再请求候选', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request)
      .mockResolvedValueOnce({ id: 10 })
      .mockResolvedValueOnce({ windowId: 10 })
      .mockResolvedValueOnce({ windowId: 10, activePage: null, candidates: [] });
    const controller = new PageTargetController(rpc);

    const result = await controller.listCurrentWindow();

    expect(rpc.request).toHaveBeenNthCalledWith(1, 'windows.getCurrent');
    expect(rpc.request).toHaveBeenNthCalledWith(2, 'target.registerWindow', { windowId: 10 });
    expect(rpc.request).toHaveBeenNthCalledWith(3, 'target.listCandidates', { windowId: 10 });
    expect(result.windowId).toBe(10);
  });

  it('无法确定窗口时直接失败，不交给后台猜窗口', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request).mockResolvedValueOnce({});
    const controller = new PageTargetController(rpc);

    await expect(controller.listCurrentWindow()).rejects.toThrow('无法确定当前窗口');
    expect(rpc.request).toHaveBeenCalledTimes(1);
  });

  it('核验、批量核验与定位只调用对应后台方法', async () => {
    const rpc = createRpc();
    vi.mocked(rpc.request)
      .mockResolvedValueOnce({ status: 'valid', binding })
      .mockResolvedValueOnce({ tabs: [] })
      .mockResolvedValueOnce({ success: true, status: 'valid' });
    const controller = new PageTargetController(rpc);

    await controller.verify(binding);
    await controller.verifyTabs([2, 3]);
    await controller.focus(binding);

    expect(rpc.request).toHaveBeenNthCalledWith(1, 'target.verify', { binding });
    expect(rpc.request).toHaveBeenNthCalledWith(2, 'target.verifyTabs', { tabIds: [2, 3] });
    expect(rpc.request).toHaveBeenNthCalledWith(3, 'target.focus', { binding });
  });
});

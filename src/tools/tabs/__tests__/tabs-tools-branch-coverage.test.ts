import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import { createTabsTools } from '../index';

function createMockRpc(): IJsonRpcClient {
  return {
    request: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  };
}

function getTool(name: string, rpc: IJsonRpcClient) {
  return createTabsTools(rpc).find((tool) => tool.name === name)!;
}

const mockTab = {
  id: 7,
  title: '示例页',
  url: 'https://example.com',
  active: true,
  windowId: 1,
};

describe('tabs 工具补充分支', () => {
  it('tab_search 传递 windowId 与 currentWindow 到查询条件', async () => {
    const rpc = createMockRpc();
    vi.mocked(rpc.request).mockResolvedValue([mockTab]);
    const tool = getTool('tab_search', rpc);

    await tool.execute({ windowId: 9, currentWindow: true });

    expect(rpc.request).toHaveBeenCalledWith('tabs.query', {
      queryInfo: { windowId: 9, currentWindow: true },
    });
  });

  it('tab_navigate 提供 tabId 时直接更新，不查询当前活动标签页', async () => {
    const rpc = createMockRpc();
    vi.mocked(rpc.request).mockResolvedValue({ ...mockTab, id: 5 });
    const tool = getTool('tab_navigate', rpc);

    const result = await tool.execute({ url: 'https://next.com', tabId: 5 });

    expect(result.success).toBe(true);
    expect(rpc.request).toHaveBeenCalledTimes(1);
    expect(rpc.request).toHaveBeenCalledWith('tabs.update', {
      tabId: 5,
      updateProperties: { url: 'https://next.com' },
    });
  });

  it('tab_set 的 tabs.move 返回单对象时直接使用该对象', async () => {
    const rpc = createMockRpc();
    vi.mocked(rpc.request).mockResolvedValue({ ...mockTab, id: 7, index: 3 });
    const tool = getTool('tab_set', rpc);

    const result = await tool.execute({ tabId: 7, index: 3 });

    expect(rpc.request).toHaveBeenCalledWith('tabs.move', {
      tabIds: [7],
      moveProperties: { index: 3, windowId: undefined },
    });
    expect(result).toMatchObject({ success: true, data: { id: 7, index: 3 } });
  });

  it('tab_close preflight 缺少 tabIds 时返回空清单且不调用 RPC', async () => {
    const rpc = createMockRpc();
    const tool = getTool('tab_close', rpc);

    const result = await tool.preflight!({});

    expect(result).toEqual({ affectedObjects: [], warnings: [] });
    expect(rpc.request).not.toHaveBeenCalled();
  });
});

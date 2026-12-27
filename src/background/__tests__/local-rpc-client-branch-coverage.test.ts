import { describe, it, expect, vi } from 'vitest';
import { LocalRpcClient } from '../local-rpc-client';
import type { JsonRpcRouter } from '../jsonrpc-router';
import type { RpcPolicy } from '../rpc-policy';
import type { PageTargets } from '../page-targets';

function setup() {
  const handle = vi.fn();
  const check = vi.fn();
  const target = { sessionId: 'target-session' } as unknown as PageTargets;
  const getTargetSession = vi.fn(() => target);
  const client = new LocalRpcClient(
    { handle } as unknown as JsonRpcRouter,
    { check } as unknown as RpcPolicy,
    getTargetSession,
  );
  return { client, handle, check, target, getTargetSession };
}

describe('LocalRpcClient 分支覆盖', () => {
  it('connected 恒为 true，允许时转发请求并传递当前目标会话', async () => {
    const { client, handle, check, target, getTargetSession } = setup();
    check.mockResolvedValue({ allowed: true });
    handle.mockResolvedValue({ jsonrpc: '2.0', id: 1, result: { ok: true } });

    expect(client.connected).toBe(true);
    await expect(client.request('tabs.query', { queryInfo: {} })).resolves.toEqual({ ok: true });

    expect(check).toHaveBeenCalledWith('tabs.query', { queryInfo: {} });
    expect(handle).toHaveBeenCalledWith(
      { jsonrpc: '2.0', id: 1, method: 'tabs.query', params: { queryInfo: {} } },
      { pageTargetSession: target },
    );
    expect(getTargetSession).toHaveBeenCalled();

    handle.mockResolvedValueOnce({ jsonrpc: '2.0', id: 2, result: 42 });
    await expect(client.request('tabs.query')).resolves.toBe(42);
    expect(handle).toHaveBeenLastCalledWith(
      { jsonrpc: '2.0', id: 2, method: 'tabs.query', params: undefined },
      { pageTargetSession: target },
    );
  });

  it('策略拒绝时抛出原因，未提供原因时使用默认错误信息', async () => {
    const { client, handle, check } = setup();
    check.mockResolvedValueOnce({ allowed: false, reason: '策略禁止' });
    await expect(client.request('cookies.get', { url: 'https://example.com' })).rejects.toThrow(
      '策略禁止',
    );

    check.mockResolvedValueOnce({ allowed: false });
    await expect(client.request('cookies.get')).rejects.toThrow('后台策略拒绝执行');
    expect(handle).not.toHaveBeenCalled();
  });

  it('router 返回 error 时抛出其 message', async () => {
    const { client, handle, check } = setup();
    check.mockResolvedValue({ allowed: true });
    handle.mockResolvedValue({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32000, message: 'rpc exploded' },
    });

    await expect(client.request('tabs.query')).rejects.toThrow('rpc exploded');
  });

  it('通知与连接生命周期方法均为空操作', () => {
    const { client } = setup();
    expect(() => {
      client.notify();
      client.onRequest();
      client.onNotification();
      client.offRequest();
      client.offNotification();
      client.disconnect();
    }).not.toThrow();
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { WebMcpSettings } from '@/shared/types/webmcp';
import type { ToolDefinition } from '@/shared/types/tool';
import { createWebMcpTools } from '../webmcp-tools';

function makeRpc(overrides: Partial<Record<string, unknown>> = {}) {
  const request = vi.fn(
    async (_method: string, params?: Record<string, unknown>): Promise<unknown> => {
      const inner = params?.method as string;
      if (inner in overrides) {
        const value = overrides[inner];
        if (value instanceof Error) throw value;
        return value;
      }
      if (inner === 'webmcp.listTools') {
        return {
          available: true,
          origin: 'https://allowed.test',
          tools: [
            {
              id: '0:get_count',
              name: 'get_count',
              origin: 'https://allowed.test',
              frame: 'top',
            },
          ],
        };
      }
      if (inner === 'webmcp.getStatus') {
        return { available: true, origin: 'https://allowed.test' };
      }
      if (inner === 'webmcp.callTool') return { result: '7' };
      if (inner === 'webmcp.cancel') return { success: true };
      throw new Error(`unexpected ${inner}`);
    },
  );
  return { request } as unknown as IJsonRpcClient & { request: typeof request };
}

const enabledSettings: WebMcpSettings = {
  enabled: true,
  allowedOrigins: ['https://allowed.test'],
};

describe('createWebMcpTools', () => {
  it('未启用时两个工具都明确拒绝，且不调用内容桥', async () => {
    const rpc = makeRpc();
    const getSettings = vi.fn(async () => ({ enabled: false, allowedOrigins: [] }));
    const [list, call] = (createWebMcpTools(rpc, getSettings)) as [ToolDefinition, ToolDefinition];

    await expect(list.execute({})).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('未启用'),
    });
    await expect(call.execute({ toolId: '0:get_count', input: {} })).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('未启用'),
    });
    expect(rpc.request).not.toHaveBeenCalled();
  });

  it('列出已授权站点的只读工具', async () => {
    const rpc = makeRpc();
    const [list] = (createWebMcpTools(rpc, async () => enabledSettings)) as [ToolDefinition, ToolDefinition];

    const result = await list.execute({});

    expect(result).toMatchObject({
      success: true,
      data: { authorized: true, origin: 'https://allowed.test' },
    });
    expect((result.data as { tools: unknown[] }).tools).toHaveLength(1);
    expect(rpc.request).toHaveBeenCalledWith('content.execute', {
      method: 'webmcp.listTools',
      params: {},
    });
  });

  it('站点未授权时不返回工具', async () => {
    const rpc = makeRpc();
    const [list] = (createWebMcpTools(rpc, async () => ({
      enabled: true,
      allowedOrigins: [],
    }))) as [ToolDefinition, ToolDefinition];

    const result = await list.execute({});

    expect(result).toMatchObject({
      success: true,
      data: { authorized: false, tools: [] },
    });
    expect((result.data as { note: string }).note).toContain('未授权');
  });

  it('API 不可用时返回提示而不是整轮错误', async () => {
    const rpc = makeRpc({
      'webmcp.listTools': { available: false, origin: 'https://allowed.test', tools: [] },
    });
    const [list] = (createWebMcpTools(rpc, async () => enabledSettings)) as [ToolDefinition, ToolDefinition];

    const result = await list.execute({});
    expect(result).toMatchObject({ success: true });
    expect((result.data as { note: string }).note).toContain('不支持 WebMCP');
  });

  it('执行已授权站点的工具并返回结果', async () => {
    const rpc = makeRpc();
    const [, call] = (createWebMcpTools(rpc, async () => enabledSettings)) as [ToolDefinition, ToolDefinition];

    const result = await call.execute({
      toolId: '0:get_count',
      toolName: 'get_count',
      input: {},
      tabId: 5,
    });

    expect(result).toMatchObject({
      success: true,
      data: { result: '7', origin: 'https://allowed.test', toolName: 'get_count' },
    });
    expect(rpc.request).toHaveBeenCalledWith('content.execute', {
      tabId: 5,
      method: 'webmcp.getStatus',
      params: {},
    });
    expect(rpc.request).toHaveBeenCalledWith(
      'content.execute',
      expect.objectContaining({
        tabId: 5,
        method: 'webmcp.callTool',
        params: expect.objectContaining({ toolId: '0:get_count', input: {} }),
      }),
    );
  });

  it('站点未授权时拒绝执行', async () => {
    const rpc = makeRpc();
    const [, call] = (createWebMcpTools(rpc, async () => ({
      enabled: true,
      allowedOrigins: [],
    }))) as [ToolDefinition, ToolDefinition];

    await expect(call.execute({ toolId: '0:get_count', input: {} })).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('未授权'),
    });
  });

  it('非对象入参被拒绝', async () => {
    const rpc = makeRpc();
    const [, call] = (createWebMcpTools(rpc, async () => enabledSettings)) as [ToolDefinition, ToolDefinition];

    await expect(call.execute({ toolId: '0:get_count', input: 'x' })).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining('必须是对象'),
    });
  });

  it('执行失败时尽力取消并返回错误', async () => {
    const rpc = makeRpc({ 'webmcp.callTool': new Error('boom') });
    const [, call] = (createWebMcpTools(rpc, async () => enabledSettings)) as [ToolDefinition, ToolDefinition];

    const result = await call.execute({ toolId: '0:get_count', input: {} });

    expect(result).toEqual({ success: false, error: 'boom' });
    expect(rpc.request).toHaveBeenCalledWith(
      'content.execute',
      expect.objectContaining({
        method: 'webmcp.cancel',
        params: expect.objectContaining({ executionId: expect.any(String) }),
      }),
    );
  });

  it('preflight 展示页面与工具名', async () => {
    const [, call] = (createWebMcpTools(makeRpc(), async () => enabledSettings)) as [ToolDefinition, ToolDefinition];
    const result = await call.preflight?.({ tabId: 5, toolName: 'get_count' });
    expect(result?.affectedObjects[0]).toMatchObject({
      type: 'page',
      id: '5',
      title: 'get_count',
    });
  });

  it('列出工具失败时返回错误', async () => {
    const rpc = makeRpc({ 'webmcp.listTools': new Error('bridge down') });
    const [list] = createWebMcpTools(rpc, async () => enabledSettings);
    await expect(list.execute({})).resolves.toEqual({ success: false, error: 'bridge down' });
  });

  it('执行前页面能力不可用时返回错误', async () => {
    const rpc = makeRpc({
      'webmcp.getStatus': { available: false, origin: 'https://allowed.test' },
    });
    const [, call] = createWebMcpTools(rpc, async () => enabledSettings);
    await expect(call.execute({ toolId: '0:get_count', input: {} })).resolves.toEqual({
      success: false,
      error: '当前页面不支持 WebMCP',
    });
  });

  it('状态查询失败时返回错误', async () => {
    const rpc = makeRpc({ 'webmcp.getStatus': new Error('no content script') });
    const [, call] = createWebMcpTools(rpc, async () => enabledSettings);
    await expect(call.execute({ toolId: '0:get_count', input: {} })).resolves.toEqual({
      success: false,
      error: 'no content script',
    });
  });

  it('拒绝 null 与数组入参', async () => {
    const rpc = makeRpc();
    const [, call] = createWebMcpTools(rpc, async () => enabledSettings);

    await expect(
      call.execute({ toolId: '0:get_count', input: null }),
    ).resolves.toMatchObject({ success: false, error: expect.stringContaining('必须是对象') });
    await expect(
      call.execute({ toolId: '0:get_count', input: [1, 2] }),
    ).resolves.toMatchObject({ success: false, error: expect.stringContaining('必须是对象') });
  });

  it('非数字 tabId 视为未指定', async () => {
    const rpc = makeRpc();
    const [, call] = createWebMcpTools(rpc, async () => enabledSettings);
    await call.execute({ toolId: '0:get_count', input: {}, tabId: 'x' });
    expect(rpc.request).toHaveBeenCalledWith('content.execute', {
      method: 'webmcp.getStatus',
      params: {},
    });
  });

  it('preflight 缺省展示当前页与默认标题', async () => {
    const [, call] = createWebMcpTools(makeRpc(), async () => enabledSettings);
    const result = await call.preflight?.({});
    expect(result?.affectedObjects[0]).toMatchObject({
      type: 'page',
      id: 'current',
      title: 'WebMCP 工具',
    });
  });
});

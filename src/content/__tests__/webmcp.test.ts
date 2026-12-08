import { describe, it, expect, vi } from 'vitest';
import { WebMcpAdapter } from '../webmcp';

function makeTool(name: string, readOnly: boolean, extra: Record<string, unknown> = {}) {
  return {
    name,
    title: `${name} title`,
    description: `${name} description`,
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: readOnly },
    ...extra,
  };
}

describe('WebMcpAdapter', () => {
  it('API 缺失时返回 unavailable', async () => {
    const adapter = new WebMcpAdapter(() => undefined);
    expect(adapter.getStatus()).toEqual({ available: false, origin: location.origin });
    await expect(adapter.listTools()).resolves.toEqual({
      available: false,
      origin: location.origin,
      tools: [],
    });
  });

  it('只列出 readOnlyHint 工具并保留描述符', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('get_count', true), makeTool('add_todo', false)]),
      executeTool: vi.fn(),
    };
    const adapter = new WebMcpAdapter(() => context);

    const result = await adapter.listTools();

    expect(result.available).toBe(true);
    expect(result.tools).toEqual([
      expect.objectContaining({
        id: '0:get_count',
        name: 'get_count',
        title: 'get_count title',
        description: 'get_count description',
        inputSchema: { type: 'object', properties: {} },
        origin: location.origin,
        frame: 'top',
      }),
    ]);
  });

  it('执行只读工具并返回字符串结果', async () => {
    const tool = makeTool('get_count', true);
    const context = {
      getTools: vi.fn(async () => [tool]),
      executeTool: vi.fn(async () => 7),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();

    const result = await adapter.callTool(list.tools[0]!.id, {}, 'exec-1');

    expect(result).toEqual({ result: '7' });
    expect(context.executeTool).toHaveBeenCalledWith(
      tool,
      {},
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('拒绝非对象入参', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('get_count', true)]),
      executeTool: vi.fn(),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();

    await expect(adapter.callTool(list.tools[0]!.id, 'x', 'exec-1')).rejects.toThrow(
      '入参必须是对象',
    );
    await expect(adapter.callTool(list.tools[0]!.id, null, 'exec-1')).rejects.toThrow(
      '入参必须是对象',
    );
  });

  it('工具失效后拒绝执行', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('get_count', true)]),
      executeTool: vi.fn(),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();
    adapter.invalidate();

    await expect(adapter.callTool(list.tools[0]!.id, {}, 'exec-1')).rejects.toThrow('工具已失效');
  });

  it('取消正在执行的工具', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('slow', true)]),
      executeTool: vi.fn(
        (_tool: unknown, _input: unknown, options?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      ),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();

    const pending = adapter.callTool(list.tools[0]!.id, {}, 'exec-1');
    expect(adapter.cancel('exec-1')).toEqual({ success: true });
    await expect(pending).rejects.toThrow('已取消');
    expect(adapter.cancel('exec-1')).toEqual({ success: false });
  });

  it('结果超长时截断', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('long', true)]),
      executeTool: vi.fn(async () => 'x'.repeat(9_000)),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();

    const result = await adapter.callTool(list.tools[0]!.id, {}, 'exec-1');
    expect(result.result.startsWith('x'.repeat(8_000))).toBe(true);
    expect(result.result).toContain('结果过长已截断');
    expect(result.result).toContain('原始长度 9000');
  });

  it('getTools 返回空/缺失列表时安全降级', async () => {
    const context = { getTools: vi.fn(async () => undefined as never), executeTool: vi.fn() };
    const adapter = new WebMcpAdapter(() => context);
    await expect(adapter.listTools()).resolves.toMatchObject({ available: true, tools: [] });
  });

  it('跳过没有名称或 annotations 非对象的工具', async () => {
    const context = {
      getTools: vi.fn(async () => [
        { annotations: { readOnlyHint: true } },
        { name: 'plain', annotations: { readOnlyHint: true } },
        { name: 'string-annotations', annotations: 'x' },
      ]),
      executeTool: vi.fn(),
    };
    const adapter = new WebMcpAdapter(() => context);
    const result = await adapter.listTools();
    expect(result.tools.map((tool) => tool.name)).toEqual(['plain']);
    expect(result.tools[0]!.title).toBeUndefined();
    expect(result.tools[0]!.description).toBeUndefined();
    expect(result.tools[0]!.inputSchema).toBeUndefined();
    expect(result.tools[0]!.outputSchema).toBeUndefined();
  });

  it('listTools 异常时返回 error 文本', async () => {
    const adapter = new WebMcpAdapter(() => ({
      getTools: vi.fn(async () => {
        throw 'boom';
      }),
      executeTool: vi.fn(),
    }));
    const result = await adapter.listTools();
    expect(result).toMatchObject({ available: true, tools: [], error: 'boom' });
  });

  it('没有 API 时执行工具直接拒绝', async () => {
    const adapter = new WebMcpAdapter(() => undefined);
    await expect(adapter.callTool('0:x', {}, 'exec-1')).rejects.toThrow('不支持 WebMCP');
  });

  it('非只读工具入口拒绝', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('write', true)]),
      executeTool: vi.fn(),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();
    // 手动塞入只读标记为 false 的条目，模拟工具在 list 后被页面改写
    (adapter as unknown as { tools: Map<string, unknown> }).tools.set(list.tools[0]!.id, {
      tool: {},
      annotations: { readOnlyHint: false },
    });
    await expect(adapter.callTool(list.tools[0]!.id, {}, 'exec-1')).rejects.toThrow(
      '仅支持只读',
    );
  });

  it('非字符串结果转为字符串，null 转为空串', async () => {
    const results = [null, { a: 1 }];
    const context = {
      getTools: vi.fn(async () => [makeTool('t', true)]),
      executeTool: vi.fn(async () => results.shift()),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();

    await expect(adapter.callTool(list.tools[0]!.id, {}, 'e1')).resolves.toEqual({ result: '' });
    await expect(adapter.callTool(list.tools[0]!.id, {}, 'e2')).resolves.toEqual({
      result: '[object Object]',
    });
  });

  it('非 AbortError 原样抛出', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('t', true)]),
      executeTool: vi.fn(async () => {
        throw 'plain-failure';
      }),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();
    await expect(adapter.callTool(list.tools[0]!.id, {}, 'exec-1')).rejects.toBe('plain-failure');
  });

  it('invalidate 中止所有进行中的调用', async () => {
    const context = {
      getTools: vi.fn(async () => [makeTool('slow', true)]),
      executeTool: vi.fn(
        (_tool: unknown, _input: unknown, options?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      ),
    };
    const adapter = new WebMcpAdapter(() => context);
    const list = await adapter.listTools();
    const pending = adapter.callTool(list.tools[0]!.id, {}, 'exec-1');
    adapter.invalidate();
    await expect(pending).rejects.toThrow('已取消');
  });

  it('工具数量与文本长度有上限', async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      name: `t${index}`,
      title: 'x'.repeat(3_000),
      description: 'y'.repeat(3_000),
      annotations: { readOnlyHint: true },
    }));
    const adapter = new WebMcpAdapter(() => ({
      getTools: vi.fn(async () => many),
      executeTool: vi.fn(),
    }));

    const result = await adapter.listTools();
    expect(result.tools).toHaveLength(50);
    expect(result.tools[0]!.title).toHaveLength(2_000);
    expect(result.tools[0]!.description).toHaveLength(2_000);
  });

  it('失效后重新发现新文档的工具', async () => {
    const context = {
      getTools: vi
        .fn()
        .mockResolvedValueOnce([makeTool('old_page_tool', true)])
        .mockResolvedValueOnce([makeTool('new_page_tool', true)]),
      executeTool: vi.fn(),
    };
    const adapter = new WebMcpAdapter(() => context);
    const before = await adapter.listTools();
    expect(before.tools[0]!.name).toBe('old_page_tool');

    adapter.invalidate();
    const after = await adapter.listTools();

    expect(after.tools.map((tool) => tool.name)).toEqual(['new_page_tool']);
    await expect(adapter.callTool(before.tools[0]!.id, {}, 'exec-1')).rejects.toThrow(
      '工具已失效',
    );
  });
});

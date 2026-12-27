import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import { createBookmarksTools } from '../index';

function createMockRpc(): IJsonRpcClient {
  return {
    request: vi.fn(),
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  };
}

describe('Bookmarks tools', () => {
  describe('createBookmarksTools', () => {
    it('返回 6 个工具', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      expect(tools).toHaveLength(6);
    });

    it('所有工具的 category 为 "bookmarks"', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      for (const tool of tools) {
        expect(tool.category).toBe('bookmarks');
      }
    });

    it('bookmark_search: riskLevel medium, confirmationRequired false', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_search')!;
      expect(tool).toBeDefined();
      expect(tool.riskLevel).toBe('low');
      expect(tool.confirmationRequired).toBe(false);
    });

    it('bookmark_add: riskLevel low, confirmationRequired false', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_add')!;
      expect(tool).toBeDefined();
      expect(tool.riskLevel).toBe('low');
      expect(tool.confirmationRequired).toBe(false);
    });

    it('bookmark_edit: riskLevel medium, confirmationRequired false', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_edit')!;
      expect(tool).toBeDefined();
      expect(tool.riskLevel).toBe('medium');
      expect(tool.confirmationRequired).toBe(false);
    });

    it('bookmark_move: riskLevel medium, confirmationRequired false', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_move')!;
      expect(tool).toBeDefined();
      expect(tool.riskLevel).toBe('medium');
      expect(tool.confirmationRequired).toBe(false);
    });

    it('bookmark_move execute 调用 rpc.request("bookmarks.move")', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue({ id: '1', parentId: 'folder-2' });

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_move')!;
      const result = await tool.execute({ id: '1', parentId: 'folder-2', index: 0 });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.move', {
        id: '1',
        destination: { parentId: 'folder-2', index: 0 },
      });
      expect(result.success).toBe(true);
    });

    it('bookmark_remove: riskLevel high, confirmationRequired true, 有 preflight', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_remove')!;
      expect(tool).toBeDefined();
      expect(tool.riskLevel).toBe('high');
      expect(tool.confirmationRequired).toBe(true);
      expect(tool.preflight).toBeDefined();
    });

    it('bookmark_tree: riskLevel low, confirmationRequired false', () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      expect(tool).toBeDefined();
      expect(tool.riskLevel).toBe('low');
      expect(tool.confirmationRequired).toBe(false);
    });

    it('bookmark_search execute 调用 rpc.request("bookmarks.search")', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue([
        { id: '1', title: 'Test', url: 'https://example.com' },
      ]);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_search')!;
      const result = await tool.execute({ query: 'test' });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.search', { query: 'test' });
      expect(result).toEqual({
        success: true,
        data: [{ id: '1', title: 'Test', url: 'https://example.com' }],
      });
    });

    it('bookmark_remove execute 调用 rpc.request("bookmarks.delete")', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue(undefined);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_remove')!;
      const result = await tool.execute({ id: '123' });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.delete', { id: '123' });
      expect(result).toEqual({ success: true });
    });

    it('bookmark_tree execute 调用 rpc.request("bookmarks.getTree")', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue([{ id: '0', title: 'root', children: [] }]);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      const result = await tool.execute({});

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.getTree', {});
      expect(result).toEqual({ success: true, data: [{ id: '0', title: 'root', children: [] }] });
    });

    it('bookmark_tree 传入 nodeId 时只返回该节点及其子树', async () => {
      const tree = [
        {
          id: '0',
          title: '',
          children: [
            {
              id: '1',
              title: '书签栏',
              children: [
                {
                  id: '11',
                  title: '技术',
                  children: [{ id: '111', title: 'Example', url: 'https://example.com' }],
                },
              ],
            },
            { id: '2', title: '其他书签', children: [] },
          ],
        },
      ];
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue(tree);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      const result = await tool.execute({ nodeId: '11' });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.getTree', {});
      expect(result).toEqual({
        success: true,
        data: [
          {
            id: '11',
            title: '技术',
            children: [{ id: '111', title: 'Example', url: 'https://example.com' }],
          },
        ],
      });
    });

    it('bookmark_tree nodeId 找不到节点时返回失败', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue([{ id: '0', title: 'root', children: [] }]);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      const result = await tool.execute({ nodeId: 'missing' });

      expect(result).toEqual({ success: false, error: '未找到书签节点：missing' });
    });

    it('bookmark_tree nodeId 为空白时返回完整树', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue([{ id: '0', title: 'root', children: [] }]);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      const result = await tool.execute({ nodeId: '  ' });

      expect(result).toEqual({ success: true, data: [{ id: '0', title: 'root', children: [] }] });
    });

    it('bookmark_tree limit 按层数截断书签树', async () => {
      const tree = [
        {
          id: '0',
          title: '',
          children: [
            {
              id: '1',
              title: '书签栏',
              children: [
                {
                  id: '11',
                  title: '技术',
                  children: [{ id: '111', title: 'Example', url: 'https://example.com' }],
                },
              ],
            },
            { id: '2', title: '其他书签', children: [] },
          ],
        },
      ];
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue(tree);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      const result = await tool.execute({ limit: 2 });

      expect(result).toEqual({
        success: true,
        data: [
          {
            id: '0',
            title: '',
            children: [
              { id: '1', title: '书签栏' },
              { id: '2', title: '其他书签' },
            ],
          },
        ],
      });
    });

    it('bookmark_tree nodeId 与 limit 组合时从该节点起算层数', async () => {
      const tree = [
        {
          id: '0',
          title: '',
          children: [
            {
              id: '1',
              title: '书签栏',
              children: [
                {
                  id: '11',
                  title: '技术',
                  children: [{ id: '111', title: 'Example', url: 'https://example.com' }],
                },
              ],
            },
          ],
        },
      ];
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue(tree);

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;
      const result = await tool.execute({ nodeId: '11', limit: 1 });

      expect(result).toEqual({ success: true, data: [{ id: '11', title: '技术' }] });
    });

    it('bookmark_tree limit 非法时返回失败且不请求 rpc', async () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_tree')!;

      for (const limit of [0, -1, 1.5, '2']) {
        const result = await tool.execute({ limit });
        expect(result).toEqual({ success: false, error: 'limit 必须为正整数' });
      }
      expect(rpc.request).not.toHaveBeenCalled();
    });

    it('bookmark_add execute 调用 rpc.request("bookmarks.create")', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue({
        id: 'new-1',
        title: 'Test',
        url: 'https://example.com',
      });

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_add')!;
      const result = await tool.execute({ title: 'Test', url: 'https://example.com' });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.create', {
        title: 'Test',
        url: 'https://example.com',
      });
      expect(result).toEqual({
        success: true,
        data: { id: 'new-1', title: 'Test', url: 'https://example.com' },
      });
    });

    it('bookmark_edit execute 调用 rpc.request("bookmarks.update")', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue({
        id: '1',
        title: 'New Title',
        url: 'https://new.example.com',
      });

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_edit')!;
      const result = await tool.execute({
        id: '1',
        title: 'New Title',
        url: 'https://new.example.com',
      });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.update', {
        id: '1',
        changes: { title: 'New Title', url: 'https://new.example.com' },
      });
      expect(result).toEqual({
        success: true,
        data: { id: '1', title: 'New Title', url: 'https://new.example.com' },
      });
    });

    it('bookmark_remove preflight 查询书签详情', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue({
        title: 'Test Bookmark',
        url: 'https://example.com',
      });

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_remove')!;
      const result = await tool.preflight!({ id: '123' });

      expect(rpc.request).toHaveBeenCalledWith('bookmarks.get', { id: '123' });
      expect(result.affectedObjects).toHaveLength(1);
      expect(result.affectedObjects[0]?.title).toBe('Test Bookmark');
      expect(result.affectedObjects[0]?.url).toBe('https://example.com');
      expect(result.warnings).toEqual([]);
    });

    it('bookmark_remove preflight 合并 id 与 idList 并忽略查询失败项', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request)
        .mockResolvedValueOnce({ id: 'a', title: 'A', url: 'https://a.example.com' })
        .mockRejectedValueOnce(new Error('not found'))
        .mockResolvedValueOnce({ id: 'c', title: 'C' });

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_remove')!;
      const result = await tool.preflight!({ id: 'a', idList: ['b', 'c'] });

      expect(rpc.request).toHaveBeenCalledTimes(3);
      expect(rpc.request).toHaveBeenCalledWith('bookmarks.get', { id: 'b' });
      expect(result.affectedObjects).toHaveLength(2);
      expect(result.affectedObjects.map((o) => o.title)).toEqual(['A', 'C']);
      expect(result.affectedObjects[1]?.url).toBeUndefined();
      expect(result.warnings).toEqual([]);
    });

    it('bookmark_remove preflight 批量超过 5 个时返回批量警告', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue({
        id: 'x',
        title: 'X',
        url: 'https://x.example.com',
      });

      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_remove')!;
      const ids = Array.from({ length: 6 }, (_, i) => `bm-${i}`);
      const result = await tool.preflight!({ idList: ids });

      expect(result.affectedObjects).toHaveLength(6);
      expect(result.warnings).toEqual(['正在批量删除 6 个书签，请确认操作。']);
    });

    it('bookmark_remove preflight 空参数不调用 rpc', async () => {
      const rpc = createMockRpc();
      const tools = createBookmarksTools(rpc);
      const tool = tools.find((t) => t.name === 'bookmark_remove')!;
      const result = await tool.preflight!({});

      expect(rpc.request).not.toHaveBeenCalled();
      expect(result.affectedObjects).toEqual([]);
      expect(result.warnings).toEqual([]);
    });
  });
});
const SAMPLE_PARAMS: Record<string, Record<string, unknown>> = {
  bookmark_search: { query: 'x' },
  bookmark_add: {},
  bookmark_edit: { id: '1' },
  bookmark_move: { id: '1' },
  bookmark_remove: { id: '1' },
  bookmark_tree: {},
};

describe('bookmark_remove preflight idList 分支', () => {
  it('idList 数组参与合并且空结果不报错', async () => {
    const rpc = createMockRpc();
    vi.mocked(rpc.request).mockResolvedValue({ id: 'a', title: 'A', url: 'https://a.com' });
    const tool = createBookmarksTools(rpc).find((t) => t.name === 'bookmark_remove')!;

    const result = await tool.preflight!({ id: 'a', idList: ['b'] });

    expect(rpc.request).toHaveBeenCalledTimes(2);
    expect(result.affectedObjects).toHaveLength(2);
  });
});

describe('bookmarks 全工具异常归一化', () => {
  it('每个工具执行异常都返回失败结果（Error 与非 Error 两侧）', async () => {
    const rpc = createMockRpc();
    const tools = createBookmarksTools(rpc);
    for (const tool of tools) {
      for (const rejection of [new Error('E1'), 'E2-string']) {
        vi.mocked(rpc.request).mockRejectedValue(rejection);
        const result = await tool.execute(SAMPLE_PARAMS[tool.name] ?? {});
        expect(result.success).toBe(false);
      }
    }
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import { createSessionsTools } from '../index';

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

describe('Sessions tools', () => {
  describe('createSessionsTools', () => {
    it('只暴露浏览器实际支持的查看与恢复工具', () => {
      const tools = createSessionsTools(createMockRpc());
      expect(tools.map((tool) => tool.name)).toEqual(['session_restore', 'session_list']);
    });

    it('所有工具的 category 为 "sessions"', () => {
      const tools = createSessionsTools(createMockRpc());
      for (const tool of tools) {
        expect(tool.category).toBe('sessions');
      }
    });

    it('session_restore: riskLevel medium, confirmationRequired true', () => {
      const tools = createSessionsTools(createMockRpc());
      const tool = tools.find((t) => t.name === 'session_restore')!;
      expect(tool.riskLevel).toBe('medium');
      expect(tool.confirmationRequired).toBe(true);
    });

    it('session_list: riskLevel low, confirmationRequired false，描述为最近关闭记录', () => {
      const tools = createSessionsTools(createMockRpc());
      const tool = tools.find((t) => t.name === 'session_list')!;
      expect(tool.riskLevel).toBe('low');
      expect(tool.confirmationRequired).toBe(false);
      expect(tool.description).toContain('最近关闭');
      expect(tool.description).not.toContain('快照列表');
    });

    it('session_restore 成功时返回恢复结果', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue({ id: 'snap-1', restored: true });

      const tool = createSessionsTools(rpc).find((t) => t.name === 'session_restore')!;
      const result = await tool.execute({ sessionId: 'snap-1' });

      expect(rpc.request).toHaveBeenCalledWith('sessions.restore', { sessionId: 'snap-1' });
      expect(result).toEqual({ success: true, data: { id: 'snap-1', restored: true } });
    });

    it('session_restore 未知会话时返回明确失败而不是假成功', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockRejectedValue(new Error('Invalid session id'));

      const tool = createSessionsTools(rpc).find((t) => t.name === 'session_restore')!;
      const result = await tool.execute({ sessionId: 'missing' });

      expect(result).toEqual({ success: false, error: 'Invalid session id' });
    });

    it('session_list 把最近关闭记录传给 rpc', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockResolvedValue([{ id: 'snap-1' }]);

      const tool = createSessionsTools(rpc).find((t) => t.name === 'session_list')!;
      const result = await tool.execute({ maxResults: 5 });

      expect(rpc.request).toHaveBeenCalledWith('sessions.list', { maxResults: 5 });
      expect(result).toEqual({ success: true, data: [{ id: 'snap-1' }] });
    });

    it('session_list 在平台不支持时返回明确失败', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockRejectedValue(new Error('sessions is not supported'));

      const tool = createSessionsTools(rpc).find((t) => t.name === 'session_list')!;
      const result = await tool.execute({});

      expect(result).toEqual({ success: false, error: 'sessions is not supported' });
    });

    it('非 Error 异常也转换为通用失败，不泄漏未处理拒绝', async () => {
      const rpc = createMockRpc();
      vi.mocked(rpc.request).mockRejectedValue('boom');

      const tool = createSessionsTools(rpc).find((t) => t.name === 'session_list')!;
      const result = await tool.execute({});

      expect(result).toEqual({ success: false, error: '会话操作失败' });
    });
  });
});

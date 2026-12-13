import { describe, it, expect, vi } from 'vitest';
import { createPageSnapshotTool } from '../page-snapshot';

describe('page_snapshot tool', () => {
  it('返回符合只读约定的元数据', () => {
    const tool = createPageSnapshotTool(vi.fn());

    expect(tool.name).toBe('page_snapshot');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('low');
    expect(tool.sideEffect).toBe('none');
    expect(tool.siteScoped).toBe(true);
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resultSensitivity).toBe('sensitive');
    expect(tool.requireContentScript).toBe(true);
  });

  it('description 明确 iframe 排除、bbox 口径与 ref 失效', () => {
    const { description } = createPageSnapshotTool(vi.fn());

    expect(description).toContain('iframe');
    expect(description).toContain('open Shadow DOM');
    expect(description).toContain('视口坐标');
    expect(description).toContain('最多 200 项');
    expect(description).toContain('100 字符');
    expect(description).toContain('重新快照');
    expect(description).toContain('身份变化');
    expect(description).toContain('nodeLimitReached');
  });

  it('通过 content.execute 调用 page.snapshot 并透传 tabId', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true, data: { itemCount: 0 } });
    const tool = createPageSnapshotTool(executeFn);

    const result = await tool.execute({ tabId: 7 });

    expect(executeFn).toHaveBeenCalledWith({
      tabId: 7,
      method: 'page.snapshot',
      params: {},
    });
    expect(result).toEqual({ success: true, data: { itemCount: 0 } });
  });
});

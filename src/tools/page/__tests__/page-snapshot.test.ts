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

  it('description 明确 iframe 排除、bbox 口径、稳定 ref 与增量快照契约', () => {
    const tool = createPageSnapshotTool(vi.fn());
    const { description } = tool;

    expect(description).toContain('iframe');
    expect(description).toContain('open Shadow DOM');
    expect(description).toContain('视口坐标');
    expect(description).toContain('最多 200 项');
    expect(description).toContain('100 字符');
    expect(description).toContain('重新快照');
    expect(description).toContain('身份变化');
    expect(description).toContain('nodeLimitReached');
    expect(description).toContain('full=true');
    expect(description).toContain('增量');
    expect(description).toContain('removed');
    expect(description).not.toContain('DOM 较大变化');
    expect(tool.schema.properties.full).toBeDefined();
    expect(tool.maxResultChars).toBeGreaterThanOrEqual(60_000);
  });

  it('透传 full=true 请求全量快照', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true, data: {} });
    const tool = createPageSnapshotTool(executeFn);

    await tool.execute({ tabId: 7, full: true });

    expect(executeFn).toHaveBeenCalledWith({
      tabId: 7,
      method: 'page.snapshot',
      params: { full: true },
    });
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

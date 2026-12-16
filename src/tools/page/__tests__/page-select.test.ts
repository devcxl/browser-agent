import { describe, it, expect, vi } from 'vitest';
import { createPageSelectTool } from '../page-select';

describe('page_select tool', () => {
  it('元数据 page/medium/write/ref-only 与描述边界', () => {
    const tool = createPageSelectTool(vi.fn());
    expect(tool.name).toBe('page_select');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('medium');
    expect(tool.sideEffect).toBe('write');
    expect(tool.siteScoped).toBe(true);
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resultSensitivity).toBe('low');
    expect(tool.description).toContain('自定义 combobox');
    expect(tool.description).toContain('unsupported-control');
    expect(tool.description).toContain('sensitive-field');
  });

  it('透传参数到 page.select', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageSelectTool(executeFn);
    await tool.execute({ tabId: 4, ref: 's1:2', value: 'bj', checked: true });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 4,
      method: 'page.select',
      params: { ref: 's1:2', value: 'bj', label: undefined, checked: true },
    });
  });

  it('preflight 不含选项文本', async () => {
    const tool = createPageSelectTool(vi.fn());
    const result = await tool.preflight!({ tabId: 2, ref: 's1:1', label: '秘密选项' });
    expect(result.affectedObjects[0]!.reason).toContain('ref s1:1');
    expect(JSON.stringify(result)).not.toContain('秘密选项');
  });

  it('preflight 缺省 tabId/ref 使用 current 与未指定占位', async () => {
    const tool = createPageSelectTool(vi.fn());
    const preflight = await tool.preflight!({});
    expect(preflight.affectedObjects[0]).toMatchObject({
      type: 'page',
      id: 'current',
      reason: expect.stringContaining('未指定'),
    });
  });
});

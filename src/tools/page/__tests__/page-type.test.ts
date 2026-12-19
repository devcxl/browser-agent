import { describe, it, expect, vi } from 'vitest';
import { createPageTypeTool } from '../page-type';

describe('page_type tool', () => {
  it('元数据：page/medium/write/免确认/ref-only', () => {
    const tool = createPageTypeTool(vi.fn());
    expect(tool.name).toBe('page_type');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('medium');
    expect(tool.sideEffect).toBe('write');
    expect(tool.siteScoped).toBe(true);
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resultSensitivity).toBe('low');
    expect(tool.requireContentScript).toBe(true);
    expect(tool.description).toContain('ref');
    expect(tool.description).toContain('sensitive-field');
    expect(tool.description).toContain('不提供 selector/xpath/text');
    expect(tool.schema.properties).not.toHaveProperty('selector');
    expect(tool.schema.properties.waitTimeoutMs).toBeDefined();
    expect(tool.description).toContain('2000ms');
    expect(tool.description).toContain('不填写');
    expect(tool.schema.properties.includeSnapshot).toBeDefined();
    expect(tool.description).toContain('includeSnapshot');
    expect(tool.description).toContain('data.snapshot');
  });

  it('通过 content.execute 调用 page.type 并只传必要参数', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true, data: { length: 3 } });
    const tool = createPageTypeTool(executeFn);
    await tool.execute({ tabId: 5, ref: 's1:0', text: 'abc', mode: 'append' });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 5,
      method: 'page.type',
      params: { ref: 's1:0', text: 'abc', mode: 'append' },
    });
  });

  it('透传 waitTimeoutMs 到 page.type', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageTypeTool(executeFn);
    await tool.execute({ tabId: 5, ref: 's1:0', text: 'abc', waitTimeoutMs: 300 });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 5,
      method: 'page.type',
      params: { ref: 's1:0', text: 'abc', mode: undefined, waitTimeoutMs: 300 },
    });
  });

  it('透传 includeSnapshot 到 page.type', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageTypeTool(executeFn);
    await tool.execute({ tabId: 5, ref: 's1:0', text: 'abc', includeSnapshot: true });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 5,
      method: 'page.type',
      params: { ref: 's1:0', text: 'abc', mode: undefined, includeSnapshot: true },
    });
  });

  it('preflight 列出目标页面与 ref，但不包含输入文本', async () => {
    const tool = createPageTypeTool(vi.fn());
    const preflight = await tool.preflight!({ tabId: 3, ref: 's1:2', text: 'secret text' });
    expect(preflight.affectedObjects[0]).toMatchObject({ type: 'page', id: '3' });
    expect(preflight.affectedObjects[0]!.reason).toContain('ref s1:2');
    expect(JSON.stringify(preflight)).not.toContain('secret text');
  });

  it('preflight 缺省 tabId/ref 使用 current 与未指定占位', async () => {
    const tool = createPageTypeTool(vi.fn());
    const preflight = await tool.preflight!({});
    expect(preflight.affectedObjects[0]).toMatchObject({
      type: 'page',
      id: 'current',
      reason: expect.stringContaining('未指定'),
    });
  });
});

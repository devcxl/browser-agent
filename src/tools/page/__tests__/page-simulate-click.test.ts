import { describe, it, expect, vi } from 'vitest';
import { createPageSimulateClickTool } from '../page-simulate-click';

describe('page_click tool', () => {
  it('should return tool definition with correct metadata', () => {
    const executeFn = vi.fn();
    const tool = createPageSimulateClickTool(executeFn);

    expect(tool.name).toBe('page_click');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('high');
    expect(tool.sideEffect).toBe('write');
    expect(tool.confirmationRequired).toBe(true);
    expect(tool.requireContentScript).toBe(true);
    expect(tool.resultSensitivity).toBe('sensitive');
  });

  it('schema 暴露 ref，并在 description 中写明优先级与忽略规则', () => {
    const tool = createPageSimulateClickTool(vi.fn());

    expect(tool.schema.properties.ref).toBeDefined();
    expect(tool.description).toContain('ref > selector > xpath > text');
    expect(tool.description).toContain('同时提供时 selector/xpath/text 会被忽略');
    expect(tool.schema.properties.ref!.description).toContain(
      '同时提供时 selector/xpath/text 会被忽略',
    );
    expect(tool.description).toContain('重新快照');
    expect(tool.description).toContain('identity-changed');
    expect(tool.description).toContain('2000ms');
    expect(tool.description).toContain('5000ms');
    expect(tool.description).toContain('waitTimeoutMs');
    expect(tool.description).toContain('timeout/elapsedMs');
    expect(tool.schema.properties.waitTimeoutMs).toBeDefined();
    expect(tool.schema.properties.includeSnapshot).toBeDefined();
    expect(tool.description).toContain('includeSnapshot');
    expect(tool.description).toContain('data.snapshot');
  });

  it('should execute with selector and passthrough tabId', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true, data: { clicked: true } });
    const tool = createPageSimulateClickTool(executeFn);

    const result = await tool.execute({ tabId: 7, selector: '#myButton' });

    expect(executeFn).toHaveBeenCalledWith({
      tabId: 7,
      method: 'page.simulateClick',
      params: { tabId: 7, selector: '#myButton' },
    });
    expect(result).toEqual({ success: true, data: { clicked: true } });
  });

  it('should execute with xpath and text params', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageSimulateClickTool(executeFn);

    await tool.execute({ xpath: '//button[contains(text(), "提交")]', text: '提交' });

    expect(executeFn).toHaveBeenCalledWith({
      tabId: undefined,
      method: 'page.simulateClick',
      params: { tabId: undefined, xpath: '//button[contains(text(), "提交")]', text: '提交' },
    });
  });

  it('waits with waitTimeoutMs passthrough', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageSimulateClickTool(executeFn);

    await tool.execute({ tabId: 3, ref: 's2:17', waitTimeoutMs: 250 });

    expect(executeFn).toHaveBeenCalledWith({
      tabId: 3,
      method: 'page.simulateClick',
      params: { tabId: 3, ref: 's2:17', waitTimeoutMs: 250 },
    });
  });

  it('forwards includeSnapshot option', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageSimulateClickTool(executeFn);
    await tool.execute({ tabId: 3, ref: 's2:17', includeSnapshot: true });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 3,
      method: 'page.simulateClick',
      params: { tabId: 3, ref: 's2:17', includeSnapshot: true },
    });
  });

  it('passes ref through to content script', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageSimulateClickTool(executeFn);

    await tool.execute({ tabId: 3, ref: 's2:17' });

    expect(executeFn).toHaveBeenCalledWith({
      tabId: 3,
      method: 'page.simulateClick',
      params: { tabId: 3, ref: 's2:17' },
    });
  });

  it('preflight 列出目标页面与点击目标', async () => {
    const tool = createPageSimulateClickTool(vi.fn());

    const fromRef = await tool.preflight!({ tabId: 3, ref: 's2:17' });
    expect(fromRef.affectedObjects).toEqual([
      {
        type: 'page',
        id: '3',
        title: '当前页面',
        reason: '点击页面元素（ref s2:17）',
      },
    ]);
    expect(fromRef.warnings[0]).toContain('副作用');

    const fromSelector = await tool.preflight!({ selector: '#save' });
    expect(fromSelector.affectedObjects[0]!.id).toBe('current');
    expect(fromSelector.affectedObjects[0]!.reason).toContain('选择器 #save');

    const fromXpath = await tool.preflight!({ xpath: '//button' });
    expect(fromXpath.affectedObjects[0]!.reason).toContain('XPath //button');
    const fromText = await tool.preflight!({ text: '提交' });
    expect(fromText.affectedObjects[0]!.reason).toContain('文本 "提交"');
    const missing = await tool.preflight!({});
    expect(missing.affectedObjects[0]!.reason).toContain('未指定目标');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createPagePressKeyTool } from '../page-press-key';
import { createPageHoverTool } from '../page-hover';
import { createPageWaitTool } from '../page-wait';

describe('page_press_key / page_hover / page_wait tools', () => {
  it('page_press_key 元数据、参数升级与 preflight', async () => {
    const tool = createPagePressKeyTool(vi.fn());
    expect(tool.name).toBe('page_press_key');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('medium');
    expect(tool.sideEffect).toBe('write');
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resolveRiskLevel?.({ key: 'Tab' })).toBeUndefined();
    expect(tool.resolveRiskLevel?.({ key: 'Enter' })).toBe('high');
    expect(tool.resolveRiskLevel?.({ key: 'l', modifiers: ['Control'] })).toBeUndefined();
    const preflight = await tool.preflight!({ tabId: 2, ref: 's1:0', key: 'Enter' });
    expect(preflight.affectedObjects[0]!.reason).toContain('ref s1:0');
    expect(preflight.warnings[0]).toContain('提交');
  });

  it('page_hover 为 low/none/免确认，并透传 page.hover', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageHoverTool(executeFn);
    expect(tool.riskLevel).toBe('low');
    expect(tool.sideEffect).toBe('none');
    expect(tool.confirmationRequired).toBe(false);
    await tool.execute({ tabId: 1, ref: 's1:2' });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 1,
      method: 'page.hover',
      params: { ref: 's1:2' },
    });
  });

  it('page_wait 为 low/none/免确认，并透传 page.wait 参数', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageWaitTool(executeFn);
    expect(tool.riskLevel).toBe('low');
    expect(tool.sideEffect).toBe('none');
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.description).toContain('上限 30 秒');
    expect(tool.description).toContain('不做网络空闲等待');
    await tool.execute({ tabId: 3, selector: '#a', condition: 'visible', timeoutMs: 1000 });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 3,
      method: 'page.wait',
      params: { condition: 'visible', ref: undefined, selector: '#a', timeoutMs: 1000 },
    });
  });

  it('page_press_key 透传 page.pressKey 参数', async () => {
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPagePressKeyTool(executeFn);
    await tool.execute({ tabId: 2, ref: 's1:0', key: 'Enter', modifiers: ['Shift'] });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 2,
      method: 'page.pressKey',
      params: { ref: 's1:0', key: 'Enter', modifiers: ['Shift'] },
    });
  });

  it('page_hover / page_wait / page_press_key preflight 覆盖缺省目标与 ref', async () => {
    const hover = createPageHoverTool(vi.fn());
    const hoverPref = await hover.preflight!({ tabId: 3, ref: 's1:2' });
    expect(hoverPref.affectedObjects[0]).toMatchObject({
      id: '3',
      reason: expect.stringContaining('s1:2'),
    });
    const hoverDefault = await hover.preflight!({});
    expect(hoverDefault.affectedObjects[0]).toMatchObject({
      id: 'current',
      reason: expect.stringContaining('未指定'),
    });
    expect(hoverDefault.warnings).toEqual([]);

    const wait = createPageWaitTool(vi.fn());
    const waitPref = await wait.preflight!({ tabId: 4, condition: 'visible' });
    expect(waitPref.affectedObjects[0]).toMatchObject({
      id: '4',
      reason: expect.stringContaining('visible'),
    });
    const waitDefault = await wait.preflight!({});
    expect(waitDefault.affectedObjects[0]!.reason).toContain('appear');
    expect(waitDefault.affectedObjects[0]!.id).toBe('current');

    const press = createPagePressKeyTool(vi.fn());
    const pressDefault = await press.preflight!({});
    expect(pressDefault.affectedObjects[0]).toMatchObject({
      id: 'current',
      reason: expect.stringContaining('未指定'),
    });
    const pressWithRef = await press.preflight!({ tabId: 5, ref: 's1:9', key: 'Tab' });
    expect(pressWithRef.affectedObjects[0]).toMatchObject({
      id: '5',
      reason: expect.stringContaining('ref s1:9'),
    });
  });
});

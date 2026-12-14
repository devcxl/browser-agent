import { describe, it, expect } from 'vitest';
import { collectPageToolTabIds, describePageTargetIssue } from '../page-target-guard';

describe('describePageTargetIssue', () => {
  it('为目标关闭、移窗、受限、跨站与未登记窗口提供可解释原因', () => {
    expect(describePageTargetIssue('missing')).toBe('目标标签已关闭');
    expect(describePageTargetIssue('moved')).toBe('目标已移到其他窗口');
    expect(describePageTargetIssue('restricted')).toBe('目标页面不可操作');
    expect(describePageTargetIssue('navigated')).toBe('目标已跳转到其他站点');
    expect(describePageTargetIssue('untrustedWindow')).toBe('目标窗口未通过核验');
  });
});

describe('collectPageToolTabIds', () => {
  const target = { windowId: 1, tabId: 7, url: 'https://target.test/', boundAt: 1 };

  it('多目标 tabIds 优先并去重', () => {
    const tool = { category: 'page', schema: { properties: { tabIds: {} } } };
    expect(collectPageToolTabIds(tool, { tabIds: [1, 2, 2, 'x'] }, target)).toEqual([1, 2]);
  });

  it('显式 tabId 与页面工具缺省目标', () => {
    const tool = { category: 'page', schema: { properties: { tabId: {} } } };
    expect(collectPageToolTabIds(tool, { tabId: 3 }, target)).toEqual([3]);
    expect(collectPageToolTabIds(tool, {}, target)).toEqual([7]);
  });

  it('页面工具声明 tabId 但没有页面目标时返回空列表', () => {
    const tool = { category: 'page', schema: { properties: { tabId: {} } } };
    expect(collectPageToolTabIds(tool, {})).toEqual([]);
  });

  it('非页面工具或没有 tabId 参数的页面工具不被注入目标', () => {
    expect(
      collectPageToolTabIds(
        { category: 'tabs', schema: { properties: { tabId: {} } } },
        {},
        target,
      ),
    ).toEqual([]);
    expect(
      collectPageToolTabIds(
        { category: 'page', schema: { properties: { format: {} } } },
        {},
        target,
      ),
    ).toEqual([]);
  });
});

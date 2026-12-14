import { describe, it, expect } from 'vitest';
import { isOperablePageUrl, toPageTargetPageInfo } from '../page-target';
import type { Tab } from '../types/browser';

function tab(overrides: Partial<Tab> = {}): Tab {
  return {
    id: 1,
    index: 0,
    windowId: 10,
    groupId: -1,
    title: 'Example',
    url: 'https://example.com/',
    active: true,
    pinned: false,
    discarded: false,
    incognito: false,
    ...overrides,
  };
}

describe('isOperablePageUrl', () => {
  it('只接受 http(s) 网页', () => {
    expect(isOperablePageUrl('https://example.com/a')).toBe(true);
    expect(isOperablePageUrl('http://example.com/a')).toBe(true);
  });

  it('拒绝扩展页、浏览器页、文件页与空值', () => {
    expect(isOperablePageUrl('chrome-extension://ext/sidepanel.html')).toBe(false);
    expect(isOperablePageUrl('moz-extension://ext/sidepanel.html')).toBe(false);
    expect(isOperablePageUrl('chrome://settings')).toBe(false);
    expect(isOperablePageUrl('about:blank')).toBe(false);
    expect(isOperablePageUrl('file:///tmp/a.html')).toBe(false);
    expect(isOperablePageUrl(undefined)).toBe(false);
    expect(isOperablePageUrl('not a url')).toBe(false);
  });
});

describe('toPageTargetPageInfo', () => {
  it('保留标签身份并标记是否可作为网页目标', () => {
    expect(toPageTargetPageInfo(tab())).toEqual({
      tabId: 1,
      windowId: 10,
      title: 'Example',
      url: 'https://example.com/',
      active: true,
      operable: true,
    });
  });

  it('扩展页仍可作为“当前展示页”返回，但 operable 为 false', () => {
    expect(
      toPageTargetPageInfo(
        tab({ url: 'chrome-extension://ext/sidepanel.html', title: 'Extension', active: true }),
      ),
    ).toMatchObject({
      tabId: 1,
      operable: false,
      active: true,
    });
  });

  it('标题或 URL 缺失时归一为空串，并保持不可操作', () => {
    expect(toPageTargetPageInfo(tab({ title: undefined, url: undefined, active: false }))).toEqual({
      tabId: 1,
      windowId: 10,
      title: '',
      url: '',
      active: false,
      operable: false,
    });
  });

  it('缺少数值 id 时返回 null，避免把无身份标签当成目标', () => {
    expect(toPageTargetPageInfo(tab({ id: undefined }))).toBeNull();
  });
});

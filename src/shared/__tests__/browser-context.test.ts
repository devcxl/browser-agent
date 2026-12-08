import { describe, it, expect } from 'vitest';
import type { BrowserState, Tab } from '../types/browser';
import { buildLowSensitivityContext } from '../browser-context';

function tab(id: number, windowId: number, overrides: Partial<Tab> = {}): Tab {
  return {
    id,
    index: 0,
    windowId,
    groupId: -1,
    active: false,
    pinned: false,
    discarded: false,
    incognito: false,
    ...overrides,
  };
}

function state(overrides: Partial<BrowserState> = {}): BrowserState {
  return {
    windows: [
      {
        id: 1,
        focused: true,
        incognito: false,
        alwaysOnTop: false,
        title: 'Main',
      },
      {
        id: 2,
        focused: false,
        incognito: false,
        alwaysOnTop: false,
      },
    ],
    tabs: [
      tab(10, 1, {
        active: true,
        pinned: true,
        groupId: 5,
        title: 'A',
        url: 'https://a.test',
      }),
      tab(11, 1, { title: 'B', url: 'https://b.test' }),
      tab(20, 2, { active: true, title: 'C', url: 'https://c.test', groupId: 6 }),
    ],
    tabGroups: [
      { id: 5, collapsed: false, color: 'blue', title: 'Work', windowId: 1 },
      { id: 6, collapsed: false, color: 'red', windowId: 2 },
    ],
    capturedAt: 1,
    ...overrides,
  };
}

describe('buildLowSensitivityContext', () => {
  it('绑定焦点窗口的活动标签页，只保留低敏字段', () => {
    const context = buildLowSensitivityContext(state());

    expect(context.activeTab).toEqual({
      id: 10,
      title: 'A',
      url: 'https://a.test',
      windowId: 1,
    });
    expect(context.currentWindow.id).toBe(1);
    expect(context.currentWindow.tabs).toEqual([
      {
        id: 10,
        title: 'A',
        url: 'https://a.test',
        active: true,
        pinned: true,
        groupId: 5,
      },
      {
        id: 11,
        title: 'B',
        url: 'https://b.test',
        active: false,
        pinned: false,
        groupId: -1,
      },
    ]);
    expect(context.currentWindow.tabs[0]).not.toHaveProperty('favIconUrl');
  });

  it('汇总窗口与分组数量', () => {
    const context = buildLowSensitivityContext(state());

    expect(context.allWindows).toEqual([
      { id: 1, focused: true, tabCount: 2, title: 'Main' },
      { id: 2, focused: false, tabCount: 1 },
    ]);
    expect(context.tabGroups).toEqual([
      { id: 5, title: 'Work', color: 'blue', tabCount: 1 },
      { id: 6, color: 'red', tabCount: 1 },
    ]);
  });

  it('没有活动标签页时仍绑定焦点窗口，但不提供 activeTab', () => {
    const context = buildLowSensitivityContext(
      state({
        tabs: [tab(10, 1, { title: 'A', url: 'https://a.test' })],
      }),
    );

    expect(context.currentWindow.id).toBe(1);
    expect(context.currentWindow.tabs).toHaveLength(1);
    expect(context.activeTab).toBeUndefined();
  });

  it('没有焦点窗口时回退到任意活动标签页', () => {
    const context = buildLowSensitivityContext(
      state({
        windows: [
          { id: 1, focused: false, incognito: false, alwaysOnTop: false },
          { id: 2, focused: false, incognito: false, alwaysOnTop: false },
        ],
      }),
    );

    expect(context.activeTab?.id).toBe(10);
    expect(context.currentWindow.id).toBe(1);
  });

  it('缺少 id/title/url 时安全降级', () => {
    const context = buildLowSensitivityContext({
      windows: [{ focused: true, incognito: false, alwaysOnTop: false }],
      tabs: [
        {
          index: 0,
          windowId: 1,
          groupId: -1,
          active: true,
          pinned: false,
          discarded: false,
          incognito: false,
        },
      ],
      tabGroups: [],
      capturedAt: 0,
    });

    expect(context.activeTab).toEqual({ title: '', url: '', windowId: 1 });
    expect(context.currentWindow.tabs[0]).toEqual({
      title: '',
      url: '',
      active: true,
      pinned: false,
      groupId: -1,
    });
    expect(context.allWindows[0]).toEqual({ focused: true, tabCount: 0 });
  });

  it('空状态返回空快照', () => {
    expect(
      buildLowSensitivityContext({
        windows: [],
        tabs: [],
        tabGroups: [],
        capturedAt: 0,
      }),
    ).toEqual({
      currentWindow: { tabs: [] },
      allWindows: [],
      tabGroups: [],
    });
  });
});

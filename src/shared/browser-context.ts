import type { BrowserState, LowSensitivityContext, Tab } from './types/browser';

function toLowTab(tab: Tab): LowSensitivityContext['currentWindow']['tabs'][number] {
  return {
    ...(tab.id !== undefined ? { id: tab.id } : {}),
    title: tab.title ?? '',
    url: tab.url ?? '',
    active: tab.active,
    pinned: tab.pinned,
    groupId: tab.groupId,
  };
}

/**
 * 把完整 BrowserState 映射为低敏上下文：
 * 只保留标题/URL/窗口/分组等字段，不读取页面正文；运行起点采集一次。
 */
export function buildLowSensitivityContext(state: BrowserState): LowSensitivityContext {
  const focusedWindow = state.windows.find((window) => window.focused);
  const activeTab =
    state.tabs.find(
      (tab) => tab.active && (focusedWindow ? tab.windowId === focusedWindow.id : true),
    ) ?? state.tabs.find((tab) => tab.active);

  const currentWindowId = activeTab?.windowId ?? focusedWindow?.id;
  const currentTabs =
    currentWindowId !== undefined
      ? state.tabs.filter((tab) => tab.windowId === currentWindowId)
      : [];

  return {
    currentWindow: {
      ...(currentWindowId !== undefined ? { id: currentWindowId } : {}),
      tabs: currentTabs.map(toLowTab),
    },
    allWindows: state.windows.map((window) => ({
      ...(window.id !== undefined ? { id: window.id } : {}),
      focused: window.focused,
      tabCount: state.tabs.filter((tab) => tab.windowId === window.id).length,
      ...(window.title ? { title: window.title } : {}),
    })),
    tabGroups: state.tabGroups.map((group) => ({
      id: group.id,
      ...(group.title ? { title: group.title } : {}),
      color: group.color,
      tabCount: state.tabs.filter(
        (tab) => tab.windowId === group.windowId && tab.groupId === group.id,
      ).length,
    })),
    ...(activeTab
      ? {
          activeTab: {
            ...(activeTab.id !== undefined ? { id: activeTab.id } : {}),
            title: activeTab.title ?? '',
            url: activeTab.url ?? '',
            windowId: activeTab.windowId,
          },
        }
      : {}),
  };
}

import { initBackground } from '@/background/index';
import { extensionUrl } from '@/shared/extension-url';

/**
 * 工具栏入口：只打开或复用本窗口的会话/设置标签页，不新建独立窗口。
 * 若本窗口已有主界面标签，激活它而不是叠出第二份可操作端。
 */
async function openOrFocusMainTab(clickedTab?: { windowId?: number }): Promise<void> {
  const windowId = clickedTab?.windowId;
  const chatUrl = extensionUrl('sidepanel.html');
  try {
    const tabs = await browser.tabs.query(
      typeof windowId === 'number' ? { windowId } : { currentWindow: true },
    );
    const existing = tabs.find((tab) => {
      if (typeof tab.id !== 'number' || typeof tab.url !== 'string') return false;
      if (!tab.url.startsWith(chatUrl)) return false;
      // 只复用主界面标签页；嵌入浮窗的 iframe 不是顶层标签，也不会命中这里。
      return !/(?:[?&])embedded=1(?:&|$)/.test(tab.url);
    });
    if (existing?.id !== undefined) {
      await browser.tabs.update(existing.id, { active: true });
      try {
        const windowsApi = browser.windows as unknown as
          | { update?: (id: number, info: { focused: boolean }) => Promise<unknown> }
          | undefined;
        if (typeof windowId === 'number' && typeof windowsApi?.update === 'function') {
          await windowsApi.update(windowId, { focused: true });
        }
      } catch {
        // 窗口聚焦失败不影响标签已激活
      }
      return;
    }
  } catch {
    // 查询失败（旧运行时/测试桩）时退化为打开一个主界面标签页，不弹独立窗口。
  }
  await browser.tabs.create({
    url: chatUrl,
    ...(typeof windowId === 'number' ? { windowId } : {}),
  });
}

/** 每个窗口共享一次进行中的打开/复用任务，连续点击不会创建多个主界面标签 */
const pendingByWindow = new Map<string, Promise<void>>();

function requestMainTab(clickedTab?: { windowId?: number }): Promise<void> {
  const key =
    typeof clickedTab?.windowId === 'number' ? `window:${clickedTab.windowId}` : 'current';
  const existing = pendingByWindow.get(key);
  if (existing) return existing;
  const task = openOrFocusMainTab(clickedTab).finally(() => {
    if (pendingByWindow.get(key) === task) pendingByWindow.delete(key);
  });
  pendingByWindow.set(key, task);
  return task;
}

export default defineBackground(() => {
  initBackground();

  browser.action.onClicked.addListener((tab) => {
    void requestMainTab(tab as { windowId?: number } | undefined);
  });
});

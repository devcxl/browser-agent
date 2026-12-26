import type { CitationSource } from '@/shared/types/citation';
import type { IJsonRpcClient } from '@/shared/types';

type RpcLike = Pick<IJsonRpcClient, 'request'>;

/** 只把明确的 http(s) URL 交给新标签打开；file/chrome/about 等交给 UI 降级提示。 */
const OPENABLE_URL = /^https?:\/\//i;

/**
 * 打开来源：优先切回来源标签页；标签失效或没有 tabId 时用新标签打开 URL。
 * 窗口聚焦失败（例如 Firefox 不提供 windows 权限）不影响标签切换本身。
 */
export async function openCitationSource(rpc: RpcLike, source: CitationSource): Promise<boolean> {
  if (typeof source.tabId === 'number') {
    try {
      await rpc.request('tabs.update', {
        tabId: source.tabId,
        updateProperties: { active: true },
      });
      try {
        const tab = (await rpc.request('tabs.get', { tabId: source.tabId })) as
          { windowId?: number } | undefined;
        if (typeof tab?.windowId === 'number') {
          await rpc.request('windows.update', {
            windowId: tab.windowId,
            updateInfo: { focused: true },
          });
        }
      } catch {
        // 窗口聚焦失败不影响已经完成的标签切换（Firefox 无 windows 时走这里）。
      }
      return true;
    } catch {
      // 标签已关闭或被移除：回退到 URL。
    }
  }

  if (!OPENABLE_URL.test(source.url)) return false;
  try {
    await rpc.request('tabs.create', { createProperties: { url: source.url } });
    return true;
  } catch {
    return false;
  }
}

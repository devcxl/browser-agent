import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import type { Window } from '@/shared/types/browser';
import type {
  PageTargetBinding,
  PageTargetCandidatesResult,
  PageTargetFocusResult,
  PageTargetTabsResult,
  PageTargetVerification,
} from '@/shared/types/page-target';

type RpcLike = Pick<IJsonRpcClient, 'request'>;

/**
 * 网页目标 RPC 的最小封装。
 *
 * 从扩展页先读取自身所在窗口的活动标签，再用该 windowId 向后台要候选；
 * 避免在后台 service worker 里用 lastFocusedWindow 猜窗口。
 */
export class PageTargetController {
  constructor(private readonly rpc: RpcLike) {}

  async listCurrentWindow(): Promise<PageTargetCandidatesResult> {
    // 扩展页的 windows.getCurrent 固定在其自身窗口；不用后台 lastFocusedWindow 猜窗口。
    const currentWindow = (await this.rpc.request('windows.getCurrent')) as Window;
    const windowId = currentWindow?.id;
    if (typeof windowId !== 'number' || !Number.isFinite(windowId)) {
      throw new Error('无法确定当前窗口');
    }
    await this.rpc.request('target.registerWindow', { windowId });

    return (await this.rpc.request('target.listCandidates', {
      windowId,
    })) as PageTargetCandidatesResult;
  }

  async verify(binding: PageTargetBinding): Promise<PageTargetVerification> {
    return (await this.rpc.request('target.verify', { binding })) as PageTargetVerification;
  }

  async focus(binding: PageTargetBinding): Promise<PageTargetFocusResult> {
    return (await this.rpc.request('target.focus', { binding })) as PageTargetFocusResult;
  }

  async verifyTabs(tabIds: number[]): Promise<PageTargetTabsResult> {
    return (await this.rpc.request('target.verifyTabs', { tabIds })) as PageTargetTabsResult;
  }
}

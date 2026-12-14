import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitHandoffClaimResult,
  SplitPendingInput,
  SplitReturnResult,
  SplitViewCapability,
  SplitViewExitResult,
  SplitViewOpenResult,
  SplitViewPair,
  SplitWidgetExpandResult,
} from '@/shared/types/split-view';

type RpcLike = Pick<IJsonRpcClient, 'request'>;

export interface SplitHandoffConfirmResult {
  ok: boolean;
  detail?: string;
}

/** 原生分屏与浮窗交接 RPC 的最小封装；能力判定、创建核验与退出都在后台完成。 */
export class SplitViewController {
  constructor(private readonly rpc: RpcLike) {}

  async capability(): Promise<SplitViewCapability> {
    return (await this.rpc.request('split.capability')) as SplitViewCapability;
  }

  async open(binding: PageTargetBinding): Promise<SplitViewOpenResult> {
    return (await this.rpc.request('split.open', { binding })) as SplitViewOpenResult;
  }

  async exit(pair: SplitViewPair): Promise<SplitViewExitResult> {
    return (await this.rpc.request('split.exit', { pair })) as SplitViewExitResult;
  }

  /** 内嵌浮窗显式展开：由后台按标签令牌核验原网页并创建/复用配对。 */
  async expandWidget(params: {
    token?: string;
    conversationId: string | null;
    pendingInput?: SplitPendingInput;
  }): Promise<SplitWidgetExpandResult> {
    return (await this.rpc.request('split.expandWidget', params)) as SplitWidgetExpandResult;
  }

  /** 分屏主界面认领交接（会话 + 原网页目标 + 配对）；已消费时返回 restored */
  async claimHandoff(handoffId?: string): Promise<SplitHandoffClaimResult> {
    return (await this.rpc.request('split.claimHandoff', {
      ...(handoffId ? { handoffId } : {}),
    })) as SplitHandoffClaimResult;
  }

  /** 主界面就绪/失败后确认交接；由后台原子核验配对并移交控制权 */
  async confirmHandoff(params: {
    handoffId: string;
    ok: boolean;
    conversationId?: string | null;
  }): Promise<SplitHandoffConfirmResult> {
    return (await this.rpc.request(
      'split.confirmHandoff',
      params,
    )) as SplitHandoffConfirmResult;
  }

  /** 主界面会话切换时同步给原网页标签记录（只改展示会话 ID） */
  async syncSelection(params: {
    handoffId?: string;
    conversationId: string | null;
  }): Promise<boolean> {
    return (await this.rpc.request('split.syncSelection', params)) as boolean;
  }

  /** 一次性取走交接临时输入（首页草稿/排队消息） */
  async takePendingInput(handoffId: string): Promise<SplitPendingInput | null> {
    return (await this.rpc.request(
      'split.takePendingInput',
      { handoffId },
    )) as SplitPendingInput | null;
  }

  /** 主动返回悬浮聊天：先核验原网页可展示，再释放配对并展开浮窗 */
  async returnToWidget(params: {
    pair: SplitViewPair;
    conversationId: string | null;
  }): Promise<SplitReturnResult> {
    return (await this.rpc.request('split.returnToWidget', params)) as SplitReturnResult;
  }
}

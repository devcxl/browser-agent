import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitViewCapability,
  SplitViewExitResult,
  SplitViewOpenResult,
  SplitViewPair,
} from '@/shared/types/split-view';

type RpcLike = Pick<IJsonRpcClient, 'request'>;

/** 原生分屏 RPC 的最小封装；能力判定、创建核验与退出都在后台完成。 */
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
}

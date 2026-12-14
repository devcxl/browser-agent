import type { IJsonRpcClient } from '@/shared/types';
import type { JsonRpcRouter } from './jsonrpc-router';
import type { RpcPolicy } from './rpc-policy';
import type { PageTargets } from './page-targets';

/**
 * 后台运行宿主使用的进程内 RPC 通道。
 *
 * 与界面端口走同一 router + rpcPolicy 边界，但目标会话按当前运行起点绑定，
 * 不接受视图另传窗口；运行结束后不再持有授权上下文。
 */
export class LocalRpcClient implements IJsonRpcClient {
  private requestId = 0;

  constructor(
    private readonly router: JsonRpcRouter,
    private readonly rpcPolicy: RpcPolicy,
    private readonly getTargetSession: () => PageTargets | undefined,
  ) {}

  get connected(): boolean {
    return true;
  }

  async request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const decision = await this.rpcPolicy.check(method, params);
    if (!decision.allowed) {
      throw new Error(decision.reason ?? '后台策略拒绝执行');
    }
    const response = await this.router.handle(
      { jsonrpc: '2.0', id: ++this.requestId, method, params },
      { pageTargetSession: this.getTargetSession() },
    );
    if (response.error) {
      throw new Error(response.error.message);
    }
    return response.result;
  }

  notify(): void {
    // 后台本地通道无需通知
  }

  onRequest(): void {
    // 仅实现请求/响应
  }

  onNotification(): void {
    // 仅实现请求/响应
  }

  offRequest(): void {
    // no-op
  }

  offNotification(): void {
    // no-op
  }

  disconnect(): void {
    // lifespan 跟随 service worker
  }
}

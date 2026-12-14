import type { JsonRpcRequest, JsonRpcResponse } from '@/shared/types';
import type { PageTargets } from './page-targets';

/** 端口级请求上下文：目标 RPC 必须使用本连接自己的可信窗口。 */
export interface RpcHandlerContext {
  pageTargetSession?: PageTargets;
  /** 端口发送方最小信息（扩展页/内嵌 iframe 的标签与 URL），由连接创建时记录 */
  sender?: {
    url?: string;
    tab?: { id?: number; windowId?: number };
  };
}

type RouterHandler = (
  params?: Record<string, unknown>,
  context?: RpcHandlerContext,
) => Promise<unknown>;

/**
 * Background 端 JSON-RPC 路由器
 *
 * 接收来自 Chat Page 的请求并路由到对应 handler。
 */
export class JsonRpcRouter {
  private handlers = new Map<string, RouterHandler>();

  register(method: string, handler: RouterHandler): void {
    this.handlers.set(method, handler);
  }

  /** 已注册方法列表（用于策略覆盖测试/诊断）。 */
  listMethods(): string[] {
    return [...this.handlers.keys()];
  }

  async handle(request: JsonRpcRequest, context?: RpcHandlerContext): Promise<JsonRpcResponse> {
    const handler = this.handlers.get(request.method);

    if (!handler) {
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32601, message: `Method not found: ${request.method}` },
      };
    }

    try {
      const result = await handler(request.params, context);
      return { jsonrpc: '2.0', id: request.id, result };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal error',
        },
      };
    }
  }
}

import { JsonRpcClient } from '@/shared/jsonrpc/client';

let shared: JsonRpcClient | null = null;

/**
 * 侧栏/内嵌面板共用的 chat-agent RPC 连接。
 * 同一扩展页生命周期内只建立一条端口，避免目标条、Agent 与重挂载各自新建连接。
 */
export function getSharedRpc(): JsonRpcClient {
  shared ??= new JsonRpcClient({ name: 'chat-agent' });
  return shared;
}

import { useCallback, useRef, useState } from 'react';
import type { IJsonRpcClient } from '@/shared/types';
import type { MentionableTab } from '../types';
import { logger } from '@/shared/logger';

interface RpcTab {
  id?: number;
  windowId?: number;
  title?: string;
  url?: string;
  active?: boolean;
}

/**
 * 输入框 @ 选择器的当前窗口标签页来源。
 *
 * 懒加载：只有用户第一次打开 @ 选择器时才建立 RPC 通道并查询，
 * 之后每次打开都刷新，避免长期持有一份过期的标签快照。
 */
export function useMentionableTabs(): {
  tabs: MentionableTab[];
  refresh: () => Promise<void>;
} {
  const [tabs, setTabs] = useState<MentionableTab[]>([]);
  const rpcRef = useRef<IJsonRpcClient | null>(null);

  const refresh = useCallback(async () => {
    try {
      if (!rpcRef.current) {
        const { JsonRpcClient } = await import('@/shared/jsonrpc/client');
        rpcRef.current = new JsonRpcClient({ name: 'chat-agent' });
      }
      const result = (await rpcRef.current.request('tabs.query', {
        queryInfo: { currentWindow: true },
      })) as RpcTab[];
      setTabs(
        result
          .filter((tab): tab is RpcTab & { id: number } => typeof tab.id === 'number')
          .map((tab) => ({
            id: tab.id,
            ...(typeof tab.windowId === 'number' ? { windowId: tab.windowId } : {}),
            ...(tab.title ? { title: tab.title } : {}),
            ...(tab.url ? { url: tab.url } : {}),
            active: tab.active === true,
          })),
      );
    } catch (err) {
      logger.warn('[MentionTabs] 读取当前窗口标签页失败', err);
      setTabs([]);
    }
  }, []);

  return { tabs, refresh };
}

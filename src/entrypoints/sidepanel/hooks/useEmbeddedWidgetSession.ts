import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadWidgetTabSession, updateWidgetTabSession } from '@/shared/widget-session-client';
import { readWidgetSessionToken, type WidgetTabSessionSnapshot } from '@/shared/widget-session';

export interface EmbeddedWidgetSessionState {
  /** 是否已完成首次读取（恢复动作只在完成后执行一次） */
  loaded: boolean;
  /** 本标签记录的会话；null 表示未选定（不按域名或全局最近会话猜测） */
  conversationId: string | null;
  /** 每次成功同步递增；订阅方据此应用一次恢复，避免重复覆盖用户操作 */
  revision: number;
}

export interface UseEmbeddedWidgetSessionResult extends EmbeddedWidgetSessionState {
  /** 用户在界面里选择/新建/删除会话后上报；失败不影响界面 */
  reportConversation: (conversationId: string | null) => void;
  /**
   * 会话数据代次：仅 bfcache 恢复时递增。
   *
   * 缓存页可能保留了旧消息/旧草稿的内存副本，而同一标签的其他页面可能已写入
   * 更新内容。订阅方（App）据此重建聊天状态，从 IndexedDB 重新载入最新记录，
   * 而不是继续展示冻结前的视图。
   */
  restoreEpoch: number;
}

const EMPTY_STATE: EmbeddedWidgetSessionState = {
  loaded: false,
  conversationId: null,
  revision: 0,
};

/**
 * 内嵌浮窗的标签页会话恢复。
 *
 * - 只在 `embedded=1` 的 iframe 中工作，用于跨站/刷新/前进后退后恢复同一会话；
 * - 令牌从 iframe 地址（`ws`）读取，跨站重建后仍指向同一标签记录；
 * - 读取只含会话 ID 与开合状态，不加载消息、草稿或页面内容；
 * - 回写只发生在用户的会话切换/新建/删除，恢复动作本身不产生新的写入。
 */
export function useEmbeddedWidgetSession(isEmbedded: boolean): UseEmbeddedWidgetSessionResult {
  const [token] = useState<string | undefined>(() =>
    isEmbedded ? readWidgetSessionToken(window.location.search) : undefined,
  );
  const [state, setState] = useState<EmbeddedWidgetSessionState>(EMPTY_STATE);
  /** 已卸载/已换令牌时丢弃在途结果 */
  const aliveRef = useRef(true);

  const applySnapshot = useCallback((session: WidgetTabSessionSnapshot | null) => {
    if (!session) return;
    setState((prev) => ({
      loaded: true,
      conversationId: session.conversationId,
      revision: prev.revision + 1,
    }));
  }, []);

  const [restoreEpoch, setRestoreEpoch] = useState(0);

  const refresh = useCallback(async () => {
    if (!isEmbedded) return;
    const session = await loadWidgetTabSession(token);
    if (!aliveRef.current) return;
    // 读取失败（后台未就绪/令牌失效）保持当前视图，不回退到“无会话”
    applySnapshot(session);
  }, [applySnapshot, isEmbedded, token]);

  useEffect(() => {
    aliveRef.current = true;
    if (!isEmbedded) return;

    void refresh();

    // bfcache 恢复：iframe 可能被冻结过，先重新读取后台记录，再重建聊天状态，
    // 让旧视图不能继续代表（可能已更新的）会话、消息与草稿。
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      void refresh().finally(() => {
        if (aliveRef.current) setRestoreEpoch((value) => value + 1);
      });
    };
    window.addEventListener('pageshow', onPageShow);
    return () => {
      aliveRef.current = false;
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [isEmbedded, refresh]);

  const reportConversation = useCallback(
    (conversationId: string | null) => {
      if (!isEmbedded) return;
      void updateWidgetTabSession({
        ...(token ? { token } : {}),
        conversationId,
      });
    },
    [isEmbedded, token],
  );

  return useMemo(
    () => ({ ...state, reportConversation, restoreEpoch }),
    [state, reportConversation, restoreEpoch],
  );
}

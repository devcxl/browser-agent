import { useState, useCallback, useEffect, useRef } from 'react';
import type { ConversationSummary } from '../types';
import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';
import { ConfigStore } from '@/shared/storage';
import type { ConversationSiteHint } from '@/shared/types';
import { logger } from '@/shared/logger';

const db = Database.getInstance();
const manager = new ConversationManager(db);
const store = ConfigStore.getInstance();

export interface UseConversationsOptions {
  /**
   * 是否在初始化时恢复全局 activeConversationId / 最近会话。
   *
   * 内嵌浮窗按标签记录恢复会话，不能继承其他标签写下的全局选择，
   * 因此传 false，等 WidgetSession 明确给出会话（或无会话）后再决定。
   */
  restoreActive?: boolean;
}

export function useConversations(options: UseConversationsOptions = {}) {
  const restoreActive = options.restoreActive ?? true;
  const [list, setList] = useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const initialRestoredRef = useRef(false);

  const setActiveIdAndPersist = useCallback((id: string | null) => {
    setActiveId(id);
    store.set('activeConversationId', id ?? undefined);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const convs = await manager.list();
      setList(
        convs
          .map((c) => ({
            id: c.id,
            title: c.title,
            updatedAt: c.updatedAt,
            ...(c.siteHints?.length ? { siteHints: c.siteHints } : {}),
          }))
          .sort((a, b) => b.updatedAt - a.updatedAt),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const create = useCallback(async () => {
    const conv = await manager.create();
    setActiveIdAndPersist(conv.id);
    await refresh();
    return conv.id;
  }, [refresh, setActiveIdAndPersist]);

  const select = useCallback(
    (id: string | null) => {
      setActiveIdAndPersist(id);
    },
    [setActiveIdAndPersist],
  );

  /** 会话是否仍存在（记录指向已删除会话时不按域名或最近会话猜测替代目标） */
  const exists = useCallback(async (id: string): Promise<boolean> => {
    try {
      const state = await manager.getChatState(id);
      return state !== undefined;
    } catch {
      return false;
    }
  }, []);

  const rename = useCallback(
    async (id: string, title: string) => {
      await manager.update(id, { title });
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      await manager.delete(id);
      if (activeId === id) setActiveIdAndPersist(null);
      await refresh();
    },
    [refresh, activeId, setActiveIdAndPersist],
  );

  // 初始化：先恢复持久化的 activeId，否则选最近会话
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (initialRestoredRef.current || loading) return;
    initialRestoredRef.current = true;
    // 内嵌浮窗按标签记录决定会话：既不恢复全局选择，也不回退到“最近会话”
    if (!restoreActive) return;
    let cancelled = false;

    (async () => {
      const savedId = await store.get<string | undefined>('activeConversationId');
      if (cancelled) return;
      if (savedId) {
        const conv = await manager.get(savedId);
        if (cancelled) return;
        if (conv) {
          setActiveId(savedId);
          return;
        }
      }
      // 降级：选最近更新的会话
      const convs = await manager.list();
      if (cancelled) return;
      if (convs.length > 0) {
        const sorted = [...convs].sort((a, b) => b.updatedAt - a.updatedAt);
        setActiveId(sorted[0]!.id);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loading, restoreActive]);

  /**
   * 记录当前会话关联的站点线索（仅列表徽标）。
   * 只由显式选页或运行绑定触发；浏览网页本身不会创建会话或写入线索。
   */
  const recordSiteHint = useCallback(
    async (id: string, hint: ConversationSiteHint): Promise<boolean> => {
      try {
        const siteHints = await manager.addSiteHint(id, hint);
        if (!siteHints) return false;
        setList((prev) =>
          prev.map((conversation) =>
            conversation.id === id ? { ...conversation, siteHints } : conversation,
          ),
        );
        return true;
      } catch (error) {
        // 徽标只是识别辅助：失败不打断选页或对话
        logger.warn('[Conversations] 保存站点线索失败', error);
        return false;
      }
    },
    [],
  );

  // 初始化：先恢复持久化的 activeId，否则选最近会话
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (initialRestoredRef.current || loading) return;
    initialRestoredRef.current = true;
    let cancelled = false;

    (async () => {
      const savedId = await store.get<string | undefined>('activeConversationId');
      if (cancelled) return;
      if (savedId) {
        const conv = await manager.get(savedId);
        if (cancelled) return;
        if (conv) {
          setActiveId(savedId);
          return;
        }
      }
      // 降级：选最近更新的会话
      const convs = await manager.list();
      if (cancelled) return;
      if (convs.length > 0) {
        const sorted = [...convs].sort((a, b) => b.updatedAt - a.updatedAt);
        setActiveId(sorted[0]!.id);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loading]);

  return {
    list,
    activeId,
    loading,
    error,
    create,
    select,
    exists,
    rename,
    remove,
    refresh,
    recordSiteHint,
  };
}

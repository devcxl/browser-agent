import { useCallback, useEffect, useRef, useState } from 'react';
import { getChatConversationManager } from './chat-conversation';
import type { ChatReadPosition } from '@/shared/types';
import { ConversationFieldWriter, flushOnPageHide } from './conversation-field-writer';
import { logger } from '@/shared/logger';

/** 去抖：滚动事件密集，只落最后一次位置 */
const READ_POSITION_SAVE_DELAY_MS = 300;

interface PositionState {
  conversationId: string | null;
  position: ChatReadPosition | null;
  ready: boolean;
}

export interface UseConversationReadPositionResult {
  /** 当前会话的阅读位置；null 表示没有记录（界面默认停在底部） */
  position: ChatReadPosition | null;
  /** 当前会话的阅读位置是否已就绪（内存缓存命中或读库完成） */
  ready: boolean;
  /** 上报当前滚动位置；按会话本地保存，不触发重新渲染 */
  save: (position: ChatReadPosition) => void;
}

/**
 * 会话级聊天区阅读位置。
 *
 * - 按会话隔离：往返切换时恢复各自的滚动位置；
 * - 用户滚动先于载入完成时，旧载入结果不覆盖当前位置；
 * - save 不更新状态，避免恢复动作与用户滚动互相打架。
 */
export function useConversationReadPosition(
  conversationId: string | null,
): UseConversationReadPositionResult {
  const [state, setState] = useState<PositionState>({
    conversationId: null,
    position: null,
    ready: false,
  });
  /** 本进程内已确认的位置：切回会话无需读库 */
  const cacheRef = useRef(new Map<string, ChatReadPosition>());
  /** 本地修改版本：载入开始后发生过滚动，就丢弃旧载入结果 */
  const revRef = useRef(new Map<string, number>());
  const [writer] = useState(
    () =>
      new ConversationFieldWriter<ChatReadPosition>(
        (id, position) => getChatConversationManager().saveReadPosition(id, position),
        READ_POSITION_SAVE_DELAY_MS,
      ),
  );

  useEffect(() => {
    // 先落盘上一会话的最后位置
    writer.flush();

    if (!conversationId) {
      setState({ conversationId: null, position: null, ready: true });
      return;
    }

    const cached = cacheRef.current.get(conversationId);
    if (cached !== undefined) {
      setState({ conversationId, position: cached, ready: true });
      return;
    }

    setState({ conversationId, position: null, ready: false });
    const rev = revRef.current.get(conversationId) ?? 0;
    let cancelled = false;

    void getChatConversationManager()
      .getChatState(conversationId)
      .then((saved) => {
        if (cancelled) return;
        const changed = (revRef.current.get(conversationId) ?? 0) !== rev;
        const position = changed
          ? (cacheRef.current.get(conversationId) ?? null)
          : (saved?.readPosition ?? null);
        if (!changed && position) cacheRef.current.set(conversationId, position);
        setState({ conversationId, position, ready: true });
      })
      .catch((error) => {
        if (cancelled) return;
        logger.warn('[ChatReadPosition] 读取阅读位置失败，按默认位置继续', error);
        setState({
          conversationId,
          position: cacheRef.current.get(conversationId) ?? null,
          ready: true,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, writer]);

  useEffect(() => () => writer.dispose(), [writer]);

  // 页面被隐藏/跨站导航时 React 卸载不一定执行：显式 flush 阅读位置
  useEffect(() => flushOnPageHide(writer), [writer]);

  const save = useCallback(
    (position: ChatReadPosition) => {
      if (!conversationId) return;
      revRef.current.set(conversationId, (revRef.current.get(conversationId) ?? 0) + 1);
      cacheRef.current.set(conversationId, position);
      // 有意不更新 state：当前滚动位置由聊天区自己持有，恢复只在切换会话时发生
      writer.schedule(conversationId, position);
    },
    [conversationId, writer],
  );

  const matches = state.conversationId === conversationId;
  const position = matches
    ? state.position
    : conversationId
      ? (cacheRef.current.get(conversationId) ?? null)
      : null;
  const ready = matches
    ? state.ready
    : conversationId
      ? cacheRef.current.has(conversationId)
      : true;

  return { position, ready, save };
}

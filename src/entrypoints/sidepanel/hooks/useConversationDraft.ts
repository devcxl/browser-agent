import { useCallback, useEffect, useRef, useState } from 'react';
import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';
import { ConversationFieldWriter } from './conversation-field-writer';

const db = Database.getInstance();
const manager = new ConversationManager(db);

/** 去抖：连续输入只落最后一次，避免每个按键都写一次 IndexedDB */
const DRAFT_SAVE_DELAY_MS = 400;

interface DraftState {
  conversationId: string | null;
  text: string;
  ready: boolean;
}

export interface UseConversationDraftResult {
  /** 当前会话的未发送草稿（载入完成前为空串） */
  draft: string;
  /** 当前会话的草稿是否已就绪（内存缓存命中或读库完成） */
  ready: boolean;
  /** 更新草稿；草稿永远不进入消息历史或模型请求，只按会话本地保存 */
  setDraft: (text: string) => void;
}

/**
 * 会话级未发送草稿。
 *
 * - 归属只看会话：同一站点的两个会话互不共享草稿；
 * - 载入结果晚于用户输入或发送清空时，用版本号作废旧结果，不回填已清除文本；
 * - 写入去抖且串行，切换会话/卸载时把最后输入落盘。
 */
export function useConversationDraft(conversationId: string | null): UseConversationDraftResult {
  const [state, setState] = useState<DraftState>({
    conversationId: null,
    text: '',
    ready: false,
  });
  /** 本进程内已确认的草稿：切回会话无需读库，也避免异步读覆盖本地输入 */
  const cacheRef = useRef(new Map<string, string>());
  /** 本地修改版本：载入开始后有任何输入/清空，就丢弃旧载入结果 */
  const revRef = useRef(new Map<string, number>());
  const [writer] = useState(
    () =>
      new ConversationFieldWriter<string>(
        (id, text) => manager.saveDraft(id, text),
        DRAFT_SAVE_DELAY_MS,
      ),
  );

  useEffect(() => {
    // 先落盘上一会话的最后输入（切换会话/卸载都不丢草稿）
    writer.flush();

    if (!conversationId) {
      setState({ conversationId: null, text: '', ready: true });
      return;
    }

    const cached = cacheRef.current.get(conversationId);
    if (cached !== undefined) {
      setState({ conversationId, text: cached, ready: true });
      return;
    }

    // 尚未载入：先展示空输入；载入期间的用户输入会提升版本号
    setState({ conversationId, text: '', ready: false });
    const rev = revRef.current.get(conversationId) ?? 0;
    let cancelled = false;

    void manager
      .getChatState(conversationId)
      .then((saved) => {
        if (cancelled) return;
        const changed = (revRef.current.get(conversationId) ?? 0) !== rev;
        // 用户已经开始输入或发送清空：保留本地文本，旧结果作废
        const text = changed ? (cacheRef.current.get(conversationId) ?? '') : (saved?.draft ?? '');
        if (!changed) cacheRef.current.set(conversationId, text);
        setState({ conversationId, text, ready: true });
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn('[ChatDraft] 读取会话草稿失败，按空草稿继续', error);
        setState({
          conversationId,
          text: cacheRef.current.get(conversationId) ?? '',
          ready: true,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, writer]);

  // 卸载时把尚未落盘的输入写入
  useEffect(() => () => writer.dispose(), [writer]);

  const setDraft = useCallback(
    (text: string) => {
      if (!conversationId) {
        // 尚未创建会话：只在内存保留，发送后随会话创建进入消息历史
        setState({ conversationId: null, text, ready: true });
        return;
      }
      revRef.current.set(conversationId, (revRef.current.get(conversationId) ?? 0) + 1);
      cacheRef.current.set(conversationId, text);
      setState({ conversationId, text, ready: true });
      writer.schedule(conversationId, text);
    },
    [conversationId, writer],
  );

  // 切换后的首帧直接读缓存，避免闪一下空输入；缓存未命中时等载入
  const matches = state.conversationId === conversationId;
  const draft = matches
    ? state.text
    : conversationId
      ? (cacheRef.current.get(conversationId) ?? '')
      : '';
  const ready = matches
    ? state.ready
    : conversationId
      ? cacheRef.current.has(conversationId)
      : true;

  return { draft, ready, setDraft };
}

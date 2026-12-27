import { useCallback, useEffect, useRef, useState } from 'react';
import { getChatConversationManager } from './chat-conversation';
import { ConversationFieldWriter, flushOnPageHide } from './conversation-field-writer';
import { logger } from '@/shared/logger';

/** 去抖：连续输入只落最后一次，避免每个按键都写一次 IndexedDB */
const DRAFT_SAVE_DELAY_MS = 400;

interface DraftState {
  conversationId: string | null;
  text: string;
}

const HOME_DRAFT_SCOPE = '__home__';
type DraftTransferListener = (conversationId: string | null, text: string) => void;
/** 交接临时输入邮箱：按会话（无会话用独立首页键）隔离，一次性消费，不落库 */
const draftInbox = new Map<string, string>();
const draftTransferListeners = new Set<DraftTransferListener>();
let activeDraftAccessor: { conversationId: string | null; getText: () => string } | null = null;

function draftScopeKey(conversationId: string | null): string {
  return conversationId ?? HOME_DRAFT_SCOPE;
}

/**
 * 把旧视图尚未落库的首页/会话草稿交给新视图（仅内存交接，按会话隔离）。
 * 目标视图消费一次后即删除；不会写入消息历史或发给模型。
 */
export function transferConversationDraft(
  conversationId: string | null,
  text: string,
): void {
  const key = draftScopeKey(conversationId);
  if (text) draftInbox.set(key, text);
  else draftInbox.delete(key);
  for (const listener of [...draftTransferListeners]) listener(conversationId, text);
}

/** 读取当前挂载输入框的实时草稿（用于分屏交接前打包临时输入） */
export function readActiveConversationDraft(): {
  conversationId: string | null;
  text: string;
} | null {
  const accessor = activeDraftAccessor;
  if (!accessor) return null;
  const text = accessor.getText();
  if (!text) return null;
  return { conversationId: accessor.conversationId, text };
}

export interface UseConversationDraftResult {
  /** 当前会话的未发送草稿（载入完成前为空串） */
  draft: string;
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
  });
  /** 本进程内已确认的草稿：切回会话无需读库，也避免异步读覆盖本地输入 */
  const cacheRef = useRef(new Map<string, string>());
  /** 本地修改版本：载入开始后有任何输入/清空，就丢弃旧载入结果 */
  const revRef = useRef(new Map<string, number>());
  const [writer] = useState(
    () =>
      new ConversationFieldWriter<string>(
        (id, text) => getChatConversationManager().saveDraft(id, text),
        DRAFT_SAVE_DELAY_MS,
      ),
  );
  const latestRef = useRef<DraftState>({ conversationId: null, text: '' });

  useEffect(() => {
    // 先落盘上一会话的最后输入（切换会话/卸载都不丢草稿）
    writer.flush();

    if (!conversationId) {
      setState({ conversationId: null, text: '' });
      return;
    }

    const cached = cacheRef.current.get(conversationId);
    if (cached !== undefined) {
      setState({ conversationId, text: cached });
      return;
    }

    // 尚未载入：先展示空输入；载入期间的用户输入会提升版本号
    setState({ conversationId, text: '' });
    const rev = revRef.current.get(conversationId) ?? 0;
    let cancelled = false;

    void getChatConversationManager()
      .getChatState(conversationId)
      .then((saved) => {
        if (cancelled) return;
        const changed = (revRef.current.get(conversationId) ?? 0) !== rev;
        // 用户已经开始输入或发送清空：保留本地文本，旧结果作废
        const text = changed ? (cacheRef.current.get(conversationId) ?? '') : (saved?.draft ?? '');
        if (!changed) cacheRef.current.set(conversationId, text);
        setState({ conversationId, text });
      })
      .catch((error) => {
        if (cancelled) return;
        logger.warn('[ChatDraft] 读取会话草稿失败，按空草稿继续', error);
        setState({
          conversationId,
          text: cacheRef.current.get(conversationId) ?? '',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, writer]);

  // 接住交接临时草稿（含无会话首页草稿）：一次消费、按会话隔离；
  // 放在载入 effect 之后，确保不会被空会话初始化/旧库结果回填覆盖。
  useEffect(() => {
    const key = draftScopeKey(conversationId);
    const apply = (text: string) => {
      if (conversationId) {
        revRef.current.set(conversationId, (revRef.current.get(conversationId) ?? 0) + 1);
        cacheRef.current.set(conversationId, text);
      }
      latestRef.current = { conversationId, text };
      setState({ conversationId, text });
    };
    const incoming = draftInbox.get(key);
    if (incoming !== undefined) {
      draftInbox.delete(key);
      apply(incoming);
    }
    const listener: DraftTransferListener = (targetConversation, text) => {
      if (draftScopeKey(targetConversation) !== key) return;
      draftInbox.delete(key);
      apply(text);
    };
    draftTransferListeners.add(listener);
    return () => {
      draftTransferListeners.delete(listener);
    };
  }, [conversationId]);

  useEffect(() => {
    const accessor = {
      conversationId,
      getText: () =>
        latestRef.current.conversationId === conversationId ? latestRef.current.text : '',
    };
    activeDraftAccessor = accessor;
    return () => {
      if (activeDraftAccessor === accessor) activeDraftAccessor = null;
    };
  }, [conversationId]);

  // 卸载时把尚未落盘的输入写入
  useEffect(() => () => writer.dispose(), [writer]);

  // 页面被隐藏/跨站导航时 React 卸载不一定执行：显式 flush，避免最后几个字符丢失
  useEffect(() => flushOnPageHide(writer), [writer]);

  const setDraft = useCallback(
    (text: string) => {
      if (!conversationId) {
        // 尚未创建会话：只在内存保留，发送后随会话创建进入消息历史
        latestRef.current = { conversationId: null, text };
        setState({ conversationId: null, text });
        return;
      }
      revRef.current.set(conversationId, (revRef.current.get(conversationId) ?? 0) + 1);
      cacheRef.current.set(conversationId, text);
      latestRef.current = { conversationId, text };
      setState({ conversationId, text });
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
  latestRef.current = { conversationId, text: draft };
  return { draft, setDraft };
}

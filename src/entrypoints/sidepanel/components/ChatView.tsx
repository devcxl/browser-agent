import React, { useRef, useEffect, useLayoutEffect, useState, useCallback } from 'react';
import type { AgentPlan, ChatReadPosition, CitationSource } from '@/shared/types';
import type { UIMessage } from '../types';
import { MessageBubble } from './MessageBubble';
import { useI18n } from '../i18n/useI18n';
import { useChatDetailLevel } from '../hooks/useChatDetailLevel';

interface Props {
  messages: UIMessage[];
  onPlanChange?: (messageId: string, plan: AgentPlan) => void;
  /** 应用整理预览（运行宿主/后台批量分组） */
  onTabClassificationApply?: (messageId: string) => void | Promise<void>;
  /** 取消整理预览（零变更） */
  onTabClassificationDismiss?: (messageId: string) => void | Promise<void>;
  /** 只读模式：整理预览卡片应用按钮禁用并说明 */
  readOnlyMode?: boolean;
  /** 打开来源卡中的来源（切标签或新标签打开 URL） */
  onOpenSource?: (source: CitationSource) => boolean | void | Promise<boolean | void>;
  /** 当前会话；切换时恢复该会话的阅读位置 */
  conversationId?: string | null;
  /** 会话级阅读位置；null/缺省表示没有记录（停在底部） */
  readPosition?: ChatReadPosition | null;
  /** 阅读位置是否已载入；未就绪时先不恢复，避免按空会话滚动 */
  readPositionReady?: boolean;
  /** 历史消息是否仍在载入；载入完成后再恢复位置 */
  messagesLoading?: boolean;
  /** 用户滚动时上报位置（按会话持久化） */
  onReadPositionChange?: (position: ChatReadPosition) => void;
  /** 嵌入浮窗：仅收紧消息外层留白，不改变气泡样式 */
  embedded?: boolean;
}

const OVERSCAN = 10;
const ITEM_HEIGHT = 80;

/** 恢复阅读位置必须瞬时完成：容器带 scroll-smooth 时，程序化赋值也会走平滑动画 */
function scrollInstantly(el: HTMLElement, top: number): void {
  const previous = el.style.scrollBehavior;
  el.style.scrollBehavior = 'auto';
  el.scrollTop = top;
  el.style.scrollBehavior = previous;
}

function ChatViewComponent({
  messages,
  onPlanChange,
  onTabClassificationApply,
  onTabClassificationDismiss,
  readOnlyMode,
  onOpenSource,
  conversationId,
  readPosition,
  readPositionReady = true,
  messagesLoading = false,
  onReadPositionChange,
  embedded = false,
}: Props) {
  const { t } = useI18n();
  const detailLevel = useChatDetailLevel();
  const bottomRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  /**
   * 是否跟随新内容自动滚动。用 ref 而不是 state：
   * 恢复阅读位置的 layout effect 要在同一帧内改掉这个判定，
   * 否则旧的自动滚动回调会在位置恢复后又把视图拽回底部。
   */
  const autoScrollRef = useRef(true);
  /**
   * 恢复阅读位置的程序化落点：紧随其后的 scroll 事件若落在该位置，视为程序化滚动，
   * 不回写阅读位置（避免恢复动作本身被当成用户滚动）。
   */
  const restoreTargetRef = useRef<number | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const el = containerRef.current;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    autoScrollRef.current = atBottom;
    setScrollTop(el.scrollTop);

    // 程序化恢复位置产生的滚动：只更新本地状态，不写库
    const restoreTarget = restoreTargetRef.current;
    if (restoreTarget !== null) {
      restoreTargetRef.current = null;
      if (Math.abs(el.scrollTop - restoreTarget) <= 1) return;
    }

    // 历史仍在载入或阅读位置未就绪：此时的滚动可能来自程序化定位，不上报，
    // 避免以「用户滚动」作废已保存的位置。
    if (conversationId && (messagesLoading || !readPositionReady)) return;
    onReadPositionChange?.({ scrollTop: el.scrollTop, atBottom });
  }, [conversationId, messagesLoading, readPositionReady, onReadPositionChange]);

  const lastMsgContent = messages[messages.length - 1]?.content;

  useEffect(() => {
    if (autoScrollRef.current && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, lastMsgContent]);

  // 会话级阅读位置：切换会话（或历史载入完成）时恢复。
  // 用 layout effect 在绘制前完成滚动，避免先看到上一会话的位置再跳走。
  // 位置已就绪后不再随普通滚动变化重新应用——滚动容器自己持有当前位置。
  useLayoutEffect(() => {
    if (!conversationId) return;
    if (messagesLoading || !readPositionReady) return;
    const el = containerRef.current;
    if (!el) return;

    if (readPosition && !readPosition.atBottom) {
      // 明确停在历史消息处：不启用自动滚动，避免新回复把用户拽回底部
      autoScrollRef.current = false;
      restoreTargetRef.current = readPosition.scrollTop;
      scrollInstantly(el, readPosition.scrollTop);
    } else {
      autoScrollRef.current = true;
      restoreTargetRef.current = el.scrollHeight;
      scrollInstantly(el, el.scrollHeight);
    }
  }, [conversationId, messagesLoading, readPositionReady, readPosition]);

  // Simple virtual scroll for > 100 messages
  const useVirtual = messages.length > 100;
  let visibleMessages = messages;
  let paddingTop = 0;
  let paddingBottom = 0;

  if (useVirtual && containerRef.current) {
    const containerHeight = containerRef.current.clientHeight || 600;
    const totalHeight = messages.length * ITEM_HEIGHT;
    const startIndex = Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - OVERSCAN);
    const endIndex = Math.min(
      messages.length,
      Math.ceil((scrollTop + containerHeight) / ITEM_HEIGHT) + OVERSCAN,
    );
    visibleMessages = messages.slice(startIndex, endIndex);
    paddingTop = startIndex * ITEM_HEIGHT;
    paddingBottom = totalHeight - endIndex * ITEM_HEIGHT;
  }

  return (
    <div
      ref={containerRef}
      data-testid="chat-scroll-container"
      onScroll={handleScroll}
      className={
        embedded
          ? 'flex-1 overflow-y-auto w-full max-w-[720px] mx-auto px-2.5 pt-3 pb-2 scroll-smooth'
          : 'flex-1 overflow-y-auto w-full max-w-[720px] mx-auto px-4 sm:px-7 pt-5 pb-3 scroll-smooth'
      }
    >
      <div className="w-full mx-auto flex flex-col gap-3">
        {useVirtual ? (
          <div className="flex flex-col gap-3" style={{ paddingTop, paddingBottom }}>
            {visibleMessages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                detailLevel={detailLevel}
                onPlanChange={onPlanChange}
                onTabClassificationApply={onTabClassificationApply}
                onTabClassificationDismiss={onTabClassificationDismiss}
                readOnlyMode={readOnlyMode}
                onOpenSource={onOpenSource}
              />
            ))}
          </div>
        ) : (
          <>
            {messages.length === 0 && (
              <div className="flex-1 flex items-center justify-center text-mute text-sm">
                {t('chat.emptyState')}
              </div>
            )}
            {messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                detailLevel={detailLevel}
                onPlanChange={onPlanChange}
                onTabClassificationApply={onTabClassificationApply}
                onTabClassificationDismiss={onTabClassificationDismiss}
                readOnlyMode={readOnlyMode}
                onOpenSource={onOpenSource}
              />
            ))}
          </>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

/**
 * 消息流用 memo 隔离：草稿输入的每次按键只会重渲染输入框所在的 HomeContent，
 * 消息列表的 props（messages、会话、阅读位置、回调）在输入期间保持稳定。
 */
export const ChatView = React.memo(ChatViewComponent);

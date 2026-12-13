import React, { useRef, useEffect, useState, useCallback } from 'react';
import type { AgentPlan, CitationSource } from '@/shared/types';
import type { UIMessage } from '../types';
import { MessageBubble } from './MessageBubble';
import { useI18n } from '../i18n/useI18n';
import { useChatDetailLevel } from '../hooks/useChatDetailLevel';

interface Props {
  messages: UIMessage[];
  onPlanChange?: (messageId: string, plan: AgentPlan) => void;
  /** 打开来源卡中的来源（切标签或新标签打开 URL） */
  onOpenSource?: (source: CitationSource) => boolean | void | Promise<boolean | void>;
}

const OVERSCAN = 10;
const ITEM_HEIGHT = 80;

export function ChatView({ messages, onPlanChange, onOpenSource }: Props) {
  const { t } = useI18n();
  const detailLevel = useChatDetailLevel();
  const bottomRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);

  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const el = containerRef.current;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    setAutoScroll(atBottom);
    setScrollTop(el.scrollTop);
  }, []);

  const lastMsgContent = messages[messages.length - 1]?.content;

  useEffect(() => {
    if (autoScroll && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, lastMsgContent, autoScroll]);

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
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-10 pt-4 pb-2 scroll-smooth"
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

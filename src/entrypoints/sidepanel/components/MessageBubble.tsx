import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { riseIn } from '../motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isTextUIPart, isReasoningUIPart, isToolUIPart } from 'ai';
import type { UIMessage } from '../types';
import type { AgentPlan, ChatDetailLevel, CitationSource } from '@/shared/types';
import { cn, formatTime } from '../utils';
import { useI18n } from '../i18n/useI18n';
import { SDKToolBubble, ToolBubble } from './ToolBubble';
import { PlanCard } from './PlanCard';
import { TabClassificationCard } from './TabClassificationCard';
import { SourceCard } from './SourceCard';
import { RunSummaryCard } from './RunSummaryCard';

interface Props {
  message: UIMessage;
  /** 对话显示详细度；缺省按 standard，兼容独立渲染场景 */
  detailLevel?: ChatDetailLevel;
  /** 计划卡变更（批准/拒绝/删步骤/只读）；缺省时计划卡只读 */
  onPlanChange?: (messageId: string, plan: AgentPlan) => void;
  /** 打开来源卡中的来源；缺省时来源卡只读 */
  onOpenSource?: (source: CitationSource) => boolean | void | Promise<boolean | void>;
  /** 应用整理预览；缺省或历史消息时卡片只读 */
  onTabClassificationApply?: (messageId: string) => void | Promise<void>;
  /** 取消整理预览（零变更） */
  onTabClassificationDismiss?: (messageId: string) => void | Promise<void>;
  /** 只读模式：整理预览卡片应用按钮禁用并说明 */
  readOnlyMode?: boolean;
}

const SAFE_URL_RE = /^(https?:|mailto:|tel:|#|\/)/i;

function isSafeUrl(url: string | undefined): boolean {
  if (!url) return false;
  return SAFE_URL_RE.test(url);
}

const markdownComponents = {
  a: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={isSafeUrl(href) ? href : undefined}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline"
      {...props}
    >
      {children}
    </a>
  ),
  code: ({ className, children, ...props }: React.HTMLAttributes<HTMLElement>) => {
    const isBlock = className?.includes('language-');
    if (isBlock) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code className="px-1 py-0.5 rounded bg-accent-soft text-primary text-[0.85em]" {...props}>
        {children}
      </code>
    );
  },
  pre: ({ children }: React.HTMLAttributes<HTMLElement>) => (
    <pre className="my-2 p-2.5 rounded-md bg-surface-dark text-on-dark text-xs overflow-x-auto">
      {children}
    </pre>
  ),
};

// ─── 辅助函数 ────────────────────────────────────────────

function partsToText(parts: UIMessage['parts']): string {
  if (!parts) return '';
  return parts
    .filter(isTextUIPart)
    .map((p) => p.text)
    .join('');
}

function partsToReasoning(parts: UIMessage['parts']): string {
  if (!parts) return '';
  return parts
    .filter(isReasoningUIPart)
    .map((p) => p.text)
    .join('');
}

function partsIsStreaming(parts: UIMessage['parts']): boolean {
  if (!parts) return false;
  return parts.some(
    (p) =>
      (isTextUIPart(p) && p.state === 'streaming') ||
      (isReasoningUIPart(p) && p.state === 'streaming'),
  );
}

// ─── 主组件 ──────────────────────────────────────────────

export function MessageBubble({
  message,
  detailLevel = 'standard',
  onPlanChange,
  onOpenSource,
  onTabClassificationApply,
  onTabClassificationDismiss,
  readOnlyMode,
}: Props) {
  if (message.plan) {
    return (
      <div className="flex justify-start">
        <PlanCard
          plan={message.plan}
          {...(onPlanChange ? { onChange: (next) => onPlanChange(message.id, next) } : {})}
        />
      </div>
    );
  }

  if (message.tabClassification) {
    // 历史重载后卡片只读展示，不提供可执行按钮
    const canAct =
      message.fromHistory !== true &&
      (onTabClassificationApply !== undefined || onTabClassificationDismiss !== undefined);
    return (
      <div className="flex justify-start">
        <TabClassificationCard
          preview={message.tabClassification}
          readOnlyMode={readOnlyMode}
          {...(canAct && onTabClassificationApply
            ? { onApply: () => onTabClassificationApply(message.id) }
            : {})}
          {...(canAct && onTabClassificationDismiss
            ? { onDismiss: () => onTabClassificationDismiss(message.id) }
            : {})}
        />
      </div>
    );
  }

  // 最简档位只保留对话回复，隐藏工具执行记录
  if (message.role === 'tool') {
    if (detailLevel === 'minimal') return null;
    if (message.toolCallDisplay) return <ToolBubble call={message.toolCallDisplay} />;
    return (
      <div className="flex justify-center my-1">
        <div className="bg-surface-soft border border-hairline rounded-lg px-3 py-1.5 text-xs text-mute max-w-[80%]">
          <span className="font-medium">{message.content}</span>
        </div>
      </div>
    );
  }

  const isSdk = message.parts !== undefined;
  const isUser = message.role === 'user';
  const content = isSdk ? partsToText(message.parts) : (message.content ?? '');
  const reasoningContent = isSdk ? partsToReasoning(message.parts) : message.reasoningContent;
  const isStreaming = isSdk ? partsIsStreaming(message.parts) : message.status === 'streaming';
  const showReasoning = detailLevel !== 'minimal';
  const hasReasoning = message.role === 'assistant' && showReasoning && !!reasoningContent;
  const toolParts = isSdk ? message.parts!.filter(isToolUIPart) : [];

  const hasBubble =
    isUser ||
    isStreaming ||
    Boolean(content) ||
    hasReasoning ||
    Boolean(message.runSummary && message.role === 'assistant');
  const bubble = hasBubble ? (
    <BubbleShell
      role={message.role}
      content={content}
      reasoningContent={reasoningContent}
      hasReasoning={hasReasoning}
      isStreaming={isStreaming}
      detailLevel={detailLevel}
      timestamp={message.timestamp}
      sources={message.sources}
      runStatus={message.runStatus}
      onOpenSource={onOpenSource}
    />
  ) : null;

  const body =
    message.role === 'assistant' && message.runSummary ? (
      <div className="flex flex-col gap-1.5" data-testid="assistant-with-run-summary">
        {bubble}
        <RunSummaryCard summary={message.runSummary} detailLevel={detailLevel} />
      </div>
    ) : (
      bubble
    );

  const toolBubbles =
    isSdk && showReasoning && toolParts.length > 0
      ? toolParts.map((part) => <SDKToolBubble key={part.toolCallId} part={part} />)
      : null;

  return (
    <>
      {toolBubbles}
      {body}
    </>
  );
}

// ─── 共享气泡外壳（legacy 与 AI SDK parts 两条路径共用） ────

function BubbleShell({
  role,
  content,
  reasoningContent,
  hasReasoning,
  isStreaming,
  detailLevel,
  timestamp,
  sources,
  runStatus,
  onOpenSource,
}: {
  role: UIMessage['role'];
  content: string;
  reasoningContent?: string;
  hasReasoning: boolean;
  isStreaming: boolean;
  detailLevel: ChatDetailLevel;
  timestamp?: number;
  sources?: CitationSource[];
  runStatus?: UIMessage['runStatus'];
  onOpenSource?: Props['onOpenSource'];
}) {
  const { t } = useI18n();
  const [showReasoning, setShowReasoning] = useState(detailLevel === 'detailed');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setShowReasoning(detailLevel === 'detailed');
  }, [detailLevel]);

  const isUser = role === 'user';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard API not available
    }
  };

  return (
    <motion.div
      data-testid="message-bubble"
      className={cn('flex', isUser ? 'justify-end' : 'justify-start')}
      variants={riseIn}
      initial="hidden"
      animate="visible"
    >
      <div
        className={cn(
          'px-3.5 py-2.5 relative shadow-sm',
          isUser
            ? 'max-w-[85%] bg-primary text-on-primary rounded-2xl rounded-br'
            : 'max-w-[92%] bg-surface-soft text-ink rounded-2xl rounded-bl',
        )}
      >
        {content && (
          <button
            type="button"
            onClick={handleCopy}
            className={cn(
              'absolute top-1.5 right-1.5 p-1 rounded-md transition-all duration-200',
              'opacity-40 hover:opacity-100',
              isUser
                ? 'text-on-primary hover:bg-white/20'
                : 'text-mute hover:text-ink hover:bg-surface-card',
            )}
            title={t('chat.message.copy')}
          >
            {copied ? (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
        )}
        {hasReasoning && (
          <div className="mb-2">
            <button
              type="button"
              onClick={() => setShowReasoning(!showReasoning)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-mute hover:text-ink transition-colors"
            >
              <span>{showReasoning ? '▾' : '▸'}</span>
              <span>
                {showReasoning ? t('chat.message.hideReasoning') : t('chat.message.showReasoning')}
              </span>
            </button>
            {showReasoning && (
              <div className="mt-1.5 pl-2.5 border-l-2 border-hairline text-xs text-mute italic whitespace-pre-wrap break-words leading-relaxed">
                {reasoningContent}
              </div>
            )}
          </div>
        )}

        <div className="text-[13.5px] leading-relaxed">
          {isUser ? (
            <div className="whitespace-pre-wrap break-words">{content}</div>
          ) : isStreaming && !content ? (
            <div className="flex items-center gap-1.5 text-mute">
              <span
                className="inline-block w-1.5 h-1.5 bg-mute rounded-full animate-bounce"
                style={{ animationDelay: '0ms' }}
              />
              <span
                className="inline-block w-1.5 h-1.5 bg-mute rounded-full animate-bounce"
                style={{ animationDelay: '150ms' }}
              />
              <span
                className="inline-block w-1.5 h-1.5 bg-mute rounded-full animate-bounce"
                style={{ animationDelay: '300ms' }}
              />
              <span className="ml-0.5 text-xs">{t('chat.message.thinking')}</span>
            </div>
          ) : (
            <div className="markdown-body break-words [&_h1]:text-lg [&_h1]:font-semibold [&_h1]:mt-2 [&_h1]:mb-1 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:mt-2 [&_h2]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mt-1.5 [&_h3]:mb-1 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-1 [&_li]:my-0.5 [&_blockquote]:border-l-2 [&_blockquote]:border-hairline-strong [&_blockquote]:pl-2 [&_blockquote]:text-mute [&_table]:my-2 [&_table]:border-collapse [&_th]:border [&_th]:border-hairline-strong [&_th]:px-2 [&_th]:py-1 [&_th]:bg-surface-card [&_td]:border [&_td]:border-hairline-strong [&_td]:px-2 [&_td]:py-1 [&_hr]:my-2 [&_hr]:border-hairline">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {content}
              </ReactMarkdown>
            </div>
          )}
          {isStreaming && content && (
            <span className="block h-0.5 w-2/5 mt-2 bg-primary rounded-full animate-breathe" />
          )}
          {role === 'assistant' &&
          (runStatus === 'interrupted' || runStatus === 'resultUnknown') ? (
            <div
              data-testid="message-interrupted"
              className="mt-1.5 text-[11px] font-medium text-warning"
            >
              {runStatus === 'resultUnknown'
                ? t('chat.message.resultUnknown')
                : t('chat.message.interrupted')}
            </div>
          ) : null}
        </div>
        {role === 'assistant' && !isStreaming && sources?.length ? (
          <SourceCard sources={sources} onOpen={onOpenSource} />
        ) : null}
        <div className={cn('text-[10px] mt-1', isUser ? 'text-on-primary/60' : 'text-mute')}>
          {formatTime(timestamp ?? Date.now())}
        </div>
      </div>
    </motion.div>
  );
}

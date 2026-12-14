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

function partsHasTool(parts: UIMessage['parts']): boolean {
  if (!parts) return false;
  return parts.some(isToolUIPart);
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
}: Props) {
  const { t } = useI18n();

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

  // AI SDK 格式：message.parts 存在时走 SDK 渲染路径
  if (message.parts) {
    return (
      <MessageBubbleSDK
        message={message}
        detailLevel={detailLevel}
        t={t}
        onOpenSource={onOpenSource}
      />
    );
  }

  // 旧格式路径
  return (
    <MessageBubbleLegacy
      message={message}
      detailLevel={detailLevel}
      t={t}
      onOpenSource={onOpenSource}
    />
  );
}

// ─── 旧格式渲染 ──────────────────────────────────────────

function MessageBubbleLegacy({
  message,
  detailLevel,
  t,
  onOpenSource,
}: {
  message: UIMessage;
  detailLevel: ChatDetailLevel;
  t: ReturnType<typeof useI18n>['t'];
  onOpenSource?: Props['onOpenSource'];
}) {
  const [showReasoning, setShowReasoning] = useState(detailLevel === 'detailed');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setShowReasoning(detailLevel === 'detailed');
  }, [detailLevel]);

  const isStreaming = message.status === 'streaming';
  const showTools = detailLevel !== 'minimal';
  const hasReasoning =
    message.role === 'assistant' && detailLevel !== 'minimal' && !!message.reasoningContent;

  // 空占位气泡（如工具调用先于文本时残留的 streaming 占位）不渲染；
  // 带运行摘要时保留，让中止/出错后的摘要仍有落点
  if (
    !isStreaming &&
    !message.content &&
    !hasReasoning &&
    !message.runSummary &&
    message.role === 'assistant'
  ) {
    return null;
  }

  // 最简档位只保留对话回复，隐藏工具执行记录
  if (message.role === 'tool' && !showTools) {
    return null;
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard API not available
    }
  };

  if (message.role === 'tool') {
    if (message.toolCallDisplay) {
      return <ToolBubble call={message.toolCallDisplay} />;
    }
    return (
      <div className="flex justify-center my-1">
        <div className="bg-surface-soft border border-hairline rounded-lg px-3 py-1.5 text-xs text-mute max-w-[80%]">
          <span className="font-medium">{message.content}</span>
        </div>
      </div>
    );
  }

  const isUser = message.role === 'user';

  const bubble = (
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
        {message.content && (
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
                {message.reasoningContent}
              </div>
            )}
          </div>
        )}

        <div className="text-[13.5px] leading-relaxed">
          {isUser ? (
            <div className="whitespace-pre-wrap break-words">{message.content}</div>
          ) : isStreaming && !message.content ? (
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
                {message.content!}
              </ReactMarkdown>
            </div>
          )}
          {isStreaming && message.content && (
            <span className="block h-0.5 w-2/5 mt-2 bg-primary rounded-full animate-breathe" />
          )}
          {message.role === 'assistant' &&
          (message.runStatus === 'interrupted' || message.runStatus === 'resultUnknown') ? (
            <div
              data-testid="message-interrupted"
              className="mt-1.5 text-[11px] font-medium text-orange-600"
            >
              {message.runStatus === 'resultUnknown'
                ? t('chat.message.resultUnknown')
                : t('chat.message.interrupted')}
            </div>
          ) : null}
        </div>
        {message.role === 'assistant' && !isStreaming && message.sources?.length ? (
          <SourceCard sources={message.sources} onOpen={onOpenSource} />
        ) : null}
        <div className={cn('text-[10px] mt-1', isUser ? 'text-on-primary/60' : 'text-mute')}>
          {formatTime(message.timestamp ?? Date.now())}
        </div>
      </div>
    </motion.div>
  );

  // 最终 assistant 消息附运行摘要卡；无摘要的消息保持原有单一气泡结构
  if (message.role === 'assistant' && message.runSummary) {
    return (
      <div className="flex flex-col gap-1.5" data-testid="assistant-with-run-summary">
        {bubble}
        <RunSummaryCard summary={message.runSummary} detailLevel={detailLevel} />
      </div>
    );
  }

  return bubble;
}

// ─── AI SDK parts 渲染 ────────────────────────────────────

function MessageBubbleSDK({
  message,
  detailLevel,
  t,
  onOpenSource,
}: {
  message: UIMessage;
  detailLevel: ChatDetailLevel;
  t: ReturnType<typeof useI18n>['t'];
  onOpenSource?: Props['onOpenSource'];
}) {
  const parts = message.parts!;
  const textContent = partsToText(parts);
  const reasoningContent = partsToReasoning(parts);
  const hasTools = partsHasTool(parts);
  const isStreaming = partsIsStreaming(parts);
  const toolParts = parts.filter(isToolUIPart);

  const [reasoningOpen, setReasoningOpen] = useState(detailLevel === 'detailed');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setReasoningOpen(detailLevel === 'detailed');
  }, [detailLevel]);

  const showTools = detailLevel !== 'minimal';
  const showReasoning = detailLevel !== 'minimal';
  const hasReasoning = message.role === 'assistant' && showReasoning && !!reasoningContent;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(textContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard API not available
    }
  };

  const isUser = message.role === 'user';

  return (
    <>
      {/* 工具调用：每个 tool part 作为独立卡片 */}
      {showTools &&
        hasTools &&
        toolParts.map((part) => <SDKToolBubble key={part.toolCallId} part={part} t={t} />)}

      {/* 文本/推理内容气泡 */}
      {(textContent || (showReasoning && reasoningContent) || isStreaming) && (
        <div
          data-testid="message-bubble"
          className={cn('flex', isUser ? 'justify-end' : 'justify-start')}
        >
          <div
            className={cn(
              'px-3.5 py-2.5 relative shadow-sm',
              isUser
                ? 'max-w-[85%] bg-primary text-on-primary rounded-2xl rounded-br'
                : 'max-w-[92%] bg-surface-soft text-ink rounded-2xl rounded-bl',
            )}
          >
            {textContent && (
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
                  onClick={() => setReasoningOpen(!reasoningOpen)}
                  className="flex items-center gap-1.5 text-[11px] font-medium text-mute hover:text-ink transition-colors"
                >
                  <span>{reasoningOpen ? '▾' : '▸'}</span>
                  <span>
                    {reasoningOpen
                      ? t('chat.message.hideReasoning')
                      : t('chat.message.showReasoning')}
                  </span>
                </button>
                {reasoningOpen && (
                  <div className="mt-1.5 pl-2.5 border-l-2 border-hairline text-xs text-mute italic whitespace-pre-wrap break-words leading-relaxed">
                    {reasoningContent}
                  </div>
                )}
              </div>
            )}

            <div className="text-[13.5px] leading-relaxed">
              {isUser ? (
                <div className="whitespace-pre-wrap break-words">{textContent}</div>
              ) : isStreaming && !textContent ? (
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
                    {textContent}
                  </ReactMarkdown>
                </div>
              )}
              {isStreaming && textContent && (
                <span className="block h-0.5 w-2/5 mt-2 bg-primary rounded-full animate-breathe" />
              )}
            </div>
            {message.role === 'assistant' && !isStreaming && message.sources?.length ? (
              <SourceCard sources={message.sources} onOpen={onOpenSource} />
            ) : null}
            <div className={cn('text-[10px] mt-1', isUser ? 'text-on-primary/60' : 'text-mute')}>
              {formatTime(message.timestamp ?? Date.now())}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

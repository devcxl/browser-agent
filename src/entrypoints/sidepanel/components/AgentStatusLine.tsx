import React from 'react';
import type { AgentStatus } from '../types';
import type { GrokBotState } from '@/content/floating-widget/grokbot';
import { mapAgentStatusToBotState } from '@/content/floating-widget/status-map';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';

/** 非空闲状态行的可执行入口；只负责定位/切换，不结算审批或授权。 */
export type AgentStatusLineAction = 'plan' | 'handover' | 'return';

export interface AgentStatusLineInput {
  status: AgentStatus;
  /** 当前查看的会话不是运行所属会话 */
  isOtherConversationRunning: boolean;
  hasControl: boolean;
  hasConfirmRequest: boolean;
  hasDataGrantRequest: boolean;
  hasHandoverRequest: boolean;
  /** 当前会话存在待审阅（proposed/amended 且未消费）的计划 */
  hasPendingReviewPlan: boolean;
}

export interface AgentStatusLineModel {
  textKey: string;
  botState: GrokBotState;
  action: AgentStatusLineAction | null;
}

/**
 * 计算状态行内容：idle 不占位；其他会话运行只提示返回；
 * 已有对应待办弹窗/接管卡可见时不重复提示；计划拒绝后不保留失效入口。
 */
export function resolveStatusLine(input: AgentStatusLineInput): AgentStatusLineModel | null {
  const { status } = input;
  if (status === 'idle') return null;
  const botState = mapAgentStatusToBotState(status);

  if (input.isOtherConversationRunning) {
    return { textKey: 'statusLine.otherRunning', botState, action: 'return' };
  }

  switch (status) {
    case 'running':
      return { textKey: 'statusLine.running', botState, action: null };
    case 'streaming':
      return { textKey: 'statusLine.streaming', botState, action: null };
    case 'waitingConfirmation': {
      // 对应弹窗已可见时不叠一条相同提示；非操作端看不到弹窗，仍展示当前有效请求。
      if (input.hasControl && (input.hasConfirmRequest || input.hasDataGrantRequest)) return null;
      if (input.hasDataGrantRequest) {
        return { textKey: 'statusLine.confirmDataGrant', botState, action: null };
      }
      if (input.hasConfirmRequest) {
        return { textKey: 'statusLine.confirmAction', botState, action: null };
      }
      return { textKey: 'sidebar.status.waitingConfirmation', botState, action: null };
    }
    case 'planReview':
      if (!input.hasPendingReviewPlan) return null;
      return { textKey: 'statusLine.planReview', botState, action: 'plan' };
    case 'waitingHandover':
      if (input.hasControl && input.hasHandoverRequest) return null;
      return { textKey: 'statusLine.waitingHandover', botState, action: 'handover' };
    default:
      return null;
  }
}

const BOT_STATE_DOT: Partial<Record<GrokBotState, string>> = {
  idle: 'bg-mute',
  working: 'bg-warning animate-dot-pulse',
  thinking: 'bg-success animate-dot-pulse',
  listening: 'bg-primary',
};

export interface AgentStatusLineProps {
  model: AgentStatusLineModel;
  variant?: 'sidebar' | 'embedded';
  onLocatePlan?: () => void;
  onLocateHandover?: () => void;
  onReturnToRunningConversation?: () => void;
}

/** 聊天头部下方的非空闲状态行（侧边栏）或嵌入头部内的紧凑状态文字。 */
export function AgentStatusLine({
  model,
  variant = 'sidebar',
  onLocatePlan,
  onLocateHandover,
  onReturnToRunningConversation,
}: AgentStatusLineProps) {
  const { t } = useI18n();
  const onClick =
    model.action === 'plan'
      ? onLocatePlan
      : model.action === 'handover'
        ? onLocateHandover
        : model.action === 'return'
          ? onReturnToRunningConversation
          : undefined;
  const clickable = model.action !== null && typeof onClick === 'function';
  const text = t(model.textKey);

  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
          BOT_STATE_DOT[model.botState] ?? 'bg-mute',
        )}
      />
      <span className="min-w-0 truncate">{text}</span>
    </>
  );

  if (variant === 'embedded') {
    const embeddedClass =
      'flex min-w-0 max-w-full items-center gap-1 text-left text-[10.5px] leading-none';
    if (clickable) {
      return (
        <button
          type="button"
          data-testid="agent-status-line"
          data-variant="embedded"
          data-bot-state={model.botState}
          title={text}
          onClick={onClick}
          className={cn(embeddedClass, 'text-primary hover:underline')}
        >
          {content}
        </button>
      );
    }
    return (
      <div
        data-testid="agent-status-line"
        data-variant="embedded"
        data-bot-state={model.botState}
        title={text}
        className={cn(embeddedClass, 'text-mute')}
      >
        {content}
      </div>
    );
  }

  const sidebarClass =
    'flex shrink-0 items-center gap-1.5 border-b border-hairline bg-surface-soft px-2.5 py-1 text-[11px] sm:px-3.5';
  if (clickable) {
    return (
      <div data-testid="agent-status-line" data-variant="sidebar" data-bot-state={model.botState}>
        <button
          type="button"
          title={text}
          onClick={onClick}
          className={cn(sidebarClass, 'w-full text-left text-primary hover:underline')}
        >
          {content}
        </button>
      </div>
    );
  }
  return (
    <div
      data-testid="agent-status-line"
      data-variant="sidebar"
      data-bot-state={model.botState}
      role="status"
      className={cn(sidebarClass, 'text-body')}
    >
      {content}
    </div>
  );
}

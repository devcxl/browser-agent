import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../utils';
import type { ProviderConfig, ReasoningEffort } from '@/shared/types';
import type { AsrSettings } from '@/shared/types/asr';
import { DEFAULT_ASR_SETTINGS } from '@/shared/asr-settings';
import { useVoiceInput } from '../hooks/useVoiceInput';
import { openMicPermissionPage } from '@/shared/mic-permission';
import { useI18n } from '../i18n/useI18n';
import { AnimatePresence, motion } from 'motion/react';
import { heightCollapse } from '../motion';
import type { MentionableTab } from '../types';
import { ModelPickerPopover } from './ModelPickerPopover';
import { logger } from '@/shared/logger';

interface Props {
  /**
   * 发送一条消息；返回 `false` 表示本次发送未被接受（例如会话状态已变化），
   * 返回 Promise 表示需要先完成异步准备（如首次发送创建会话），输入框会等到受理成功再清空，
   * 失败时保留草稿与 @ 选择。
   */
  onSend: (text: string, tabs?: MentionableTab[]) => SendResult;
  onAbort: () => void;
  disabled: boolean;
  isRunning: boolean;
  providers: ProviderConfig[];
  selectedProviderId?: string;
  onSelectProvider?: (providerId: string) => void;
  selectedModelId?: string;
  onSelectModel?: (modelId: string) => void;
  /** 原子切换厂商与模型（来自模型选择弹层） */
  onSelectProviderModel?: (providerId: string, modelId: string) => void;
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange?: (effort: ReasoningEffort | undefined) => void;
  /** 打开实时「语音对话」面板；未提供表示当前环境不可用 */
  onOpenVoiceConversation?: () => void;
  /** 开始新的语音输入听写前调用（用于关闭语音对话面板） */
  onVoiceInputStart?: () => void;
  /** home: 居中大输入框；chat: 底部紧凑输入框 */
  variant?: 'home' | 'chat';
  /** 嵌入悬浮浮窗：仅在此形态增高输入区并加大底部工具栏触控空间 */
  embedded?: boolean;
  /** 排队中的消息数（agent 运行期间发送的消息；>0 时显示排队提示） */
  queuedCount?: number;
  /** 当前查看的不是正在运行的会话：输入禁用并提示稍后发送 */
  otherRunning?: boolean;
  /** 当前界面是否为运行操作端；非操作端只能观察，需显式接管后才能发送/停止 */
  canControl?: boolean;
  /** 独立 ASR 设置；缺省为空配置（浏览器识别） */
  asrSettings?: AsrSettings;
  /** 输入框 @ 可选择的当前窗口标签页 */
  availableTabs?: MentionableTab[];
  /** 打开 @ 选择器时刷新标签列表 */
  onMentionOpen?: () => void;
  /** 外层其他弹层打开时递增，关闭 @ 标签、模型与语音菜单 */
  closeSignal?: number;
  /** 任意输入区菜单（@/模型/语音）打开时通知外层（用于与单页选择器互斥） */
  onMenuOpen?: () => void;
  /** @ 最多可选标签数，默认 5 */
  maxMentionTabs?: number;
  /**
   * 受控草稿：由会话级草稿状态提供。缺省时组件自管输入（保留独立使用场景）；
   * 传入时父组件负责按会话恢复/保存，草稿不进入消息历史或模型请求。
   */
  draft?: string;
  /** 草稿变化（编辑、转写追加、发送后清空）；组字期间的中间文本也会上报（与输入框值一致） */
  onDraftChange?: (text: string) => void;
  /**
   * 草稿归属键（会话 ID）。变化时清空随本次输入存在的 @ 标签选择，
   * 避免把上一会话的显式上下文带进新会话。
   */
  draftScope?: string | null;
}

export type MessageInputProps = Props;

/** 发送结果：同步接受/拒绝，或等待异步准备完成后再判定 */
export type SendResult = boolean | void | Promise<boolean | void>;

function isPromiseLike(value: SendResult): value is Promise<boolean | void> {
  return !!value && typeof (value as Promise<boolean | void>).then === 'function';
}

const SpinnerIcon = (
  <svg
    className="animate-spin"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
  >
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" opacity="0.25" />
    <path d="M4 12a8 8 0 0 1 8-8" stroke="currentColor" strokeWidth="2" opacity="0.75" />
  </svg>
);

export function MessageInput({
  onSend,
  onAbort,
  disabled,
  isRunning,
  queuedCount = 0,
  otherRunning = false,
  canControl = true,
  providers,
  selectedProviderId = '',
  onSelectProvider = () => {},
  selectedModelId = '',
  onSelectModel = () => {},
  onSelectProviderModel,
  reasoningEffort,
  onReasoningEffortChange = () => {},
  onOpenVoiceConversation,
  onVoiceInputStart,
  variant = 'chat',
  embedded = false,
  asrSettings = DEFAULT_ASR_SETTINGS,
  availableTabs = [],
  onMentionOpen = () => {},
  closeSignal,
  onMenuOpen,
  maxMentionTabs = 5,
  draft,
  onDraftChange,
  draftScope,
}: Props) {
  const { t } = useI18n();
  const [text, setText] = useState(draft ?? '');
  const isDraftControlled = draft !== undefined;
  const [selectedTabs, setSelectedTabs] = useState<MentionableTab[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 会话级草稿：受控模式下文本以父组件为准。
  // 在渲染期同步（而不是 effect）——切换会话时必须先替换输入框内容再绘制，
  // 否则上一会话的草稿会短暂显示在新会话下，甚至被误发到新会话。
  const [syncedDraft, setSyncedDraft] = useState(draft);
  /** 最新文本：连续事件（如同一 tick 的两次语音转写）不能依赖渲染快照 */
  const textRef = useRef(text);
  if (isDraftControlled && draft !== syncedDraft) {
    setSyncedDraft(draft);
    setText(draft);
  }
  // 不在渲染期写 ref（并发渲染下可能留下被丢弃渲染的值）：
  // 提交后在绘制前同步最新草稿，事件处理器读到的仍是已提交的文本。
  useLayoutEffect(() => {
    textRef.current = text;
  }, [text]);

  // 草稿归属会话变化时，丢弃上一会话的 @ 标签选择（显式上下文随会话隔离）
  const [mentionScope, setMentionScope] = useState(draftScope);
  if (draftScope !== mentionScope) {
    setMentionScope(draftScope);
    setSelectedTabs([]);
    setMentionOpen(false);
  }

  /** 统一的文本更新入口：组件内状态与草稿回调同时更新，保证草稿与输入框一致 */
  const updateDraft = useCallback(
    (next: string) => {
      textRef.current = next;
      setText(next);
      onDraftChange?.(next);
    },
    [onDraftChange],
  );

  const activeProvider =
    providers.find((provider) => provider.id === selectedProviderId) ?? providers[0] ?? null;
  const activeModel = activeProvider?.models?.[selectedModelId] ?? null;

  const handleTranscribed = useCallback(
    (transcribedText: string) => {
      const current = textRef.current;
      const separator = current.trim() ? ' ' : '';
      updateDraft(current + separator + transcribedText);
    },
    [updateDraft],
  );

  const {
    voiceState,
    errorMessage,
    micPermissionRequired,
    voiceAvailable,
    transcriptionProvider,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError,
  } = useVoiceInput({
    asrSettings,
    onTranscribed: handleTranscribed,
    t,
  });

  const [voiceMenuOpen, setVoiceMenuOpen] = useState(false);
  const voiceMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const voiceMenuRef = useRef<HTMLDivElement>(null);
  const [voiceMenuStyle, setVoiceMenuStyle] = useState<React.CSSProperties>({});
  const closeSignalRef = useRef(closeSignal);

  useEffect(() => {
    if (closeSignal === undefined || closeSignal === closeSignalRef.current) return;
    closeSignalRef.current = closeSignal;
    setMentionOpen(false);
    setVoiceMenuOpen(false);
  }, [closeSignal]);

  const toggleVoiceMenu = () => {
    if (!voiceMenuOpen) onMenuOpen?.();
    setVoiceMenuOpen(!voiceMenuOpen);
  };

  const updateVoiceMenuPosition = useCallback(() => {
    if (!voiceMenuTriggerRef.current) return;
    const rect = voiceMenuTriggerRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const width = Math.min(232, Math.max(200, viewportWidth - 24));
    const margin = 12;
    const estimatedHeight = voiceMenuRef.current?.offsetHeight || 72;
    const spaceAbove = rect.top;
    const spaceBelow = viewportHeight - rect.bottom;
    const openAbove = spaceAbove >= estimatedHeight + margin || spaceAbove >= spaceBelow;
    const left = Math.min(
      Math.max(margin, rect.right - width),
      Math.max(margin, viewportWidth - width - margin),
    );
    setVoiceMenuStyle({
      position: 'fixed',
      left,
      width,
      ...(openAbove
        ? { bottom: Math.max(margin, viewportHeight - rect.top + 6) }
        : { top: rect.bottom + 6 }),
    });
  }, []);

  useEffect(() => {
    if (!voiceMenuOpen) return;
    updateVoiceMenuPosition();
    window.addEventListener('resize', updateVoiceMenuPosition);
    return () => window.removeEventListener('resize', updateVoiceMenuPosition);
  }, [voiceMenuOpen, updateVoiceMenuPosition]);

  useEffect(() => {
    if (!voiceMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (voiceMenuRef.current?.contains(target)) return;
      if (voiceMenuTriggerRef.current?.contains(target)) return;
      setVoiceMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setVoiceMenuOpen(false);
      voiceMenuTriggerRef.current?.focus();
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [voiceMenuOpen]);

  const voiceEntryDisabled = disabled || !canControl;

  useEffect(() => {
    if (voiceEntryDisabled) setVoiceMenuOpen(false);
  }, [voiceEntryDisabled]);

  const handleStartDictation = () => {
    if (voiceEntryDisabled) return;
    onVoiceInputStart?.();
    void startRecording();
  };

  const handleOpenVoiceConversation = () => {
    setVoiceMenuOpen(false);
    if (
      voiceState === 'requesting' ||
      voiceState === 'recording' ||
      voiceState === 'transcribing'
    ) {
      cancelRecording();
    }
    onOpenVoiceConversation?.();
  };

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled || !canControl || (activeProvider && !activeModel)) return;
    // 显式选择随本轮发送；发送后清空，不保留隐式上下文。
    const tabs = selectedTabs;
    const result = tabs.length > 0 ? onSend(trimmed, tabs) : onSend(trimmed);
    // 未接受（例如会话状态已变化）：保留草稿与已选标签，避免静默丢输入
    if (result === false) return;
    if (isPromiseLike(result)) {
      // 异步受理（首次发送需先创建会话）：先保留草稿与 @；
      // 受理成功且用户没再改输入才清空，失败或期间有新输入都不覆盖。
      void result
        .then((accepted) => {
          if (accepted === false) return;
          if (textRef.current.trim() !== trimmed) return;
          updateDraft('');
          setSelectedTabs([]);
          setMentionOpen(false);
        })
        .catch((error) => {
          logger.warn('[ChatInput] 发送失败，保留草稿', error);
        });
      return;
    }
    updateDraft('');
    setSelectedTabs([]);
    setMentionOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && mentionOpen) {
      e.preventDefault();
      setMentionOpen(false);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    updateDraft(next);
    if (disabled) return;
    // 仅在本次输入新增结尾 “@” 时打开选择器；继续输入普通文本则收起。
    const openedByAt = next.length > text.length && next.endsWith('@');
    if (openedByAt) {
      onMentionOpen();
      onMenuOpen?.();
      setMentionOpen(true);
    } else if (mentionOpen && !next.endsWith('@')) {
      setMentionOpen(false);
    }
  };

  const handleSelectMention = (tab: MentionableTab) => {
    if (selectedTabs.some((selected) => selected.id === tab.id)) {
      setMentionOpen(false);
      return;
    }
    if (selectedTabs.length >= maxMentionTabs) return;
    setSelectedTabs((prev) => [...prev, tab]);
    // 移除触发选择器的 “@”，避免它被当成消息正文发送。
    const current = textRef.current;
    if (current.endsWith('@')) updateDraft(current.slice(0, -1));
    setMentionOpen(false);
  };

  const handleRemoveMention = (tabId: number) => {
    setSelectedTabs((prev) => prev.filter((tab) => tab.id !== tabId));
  };

  const mentionLabel = (tab: MentionableTab) => tab.title || tab.url || `#${tab.id}`;

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 160) + 'px';
    }
  }, [text]);

  const baseMicClass = embedded
    ? 'shrink-0 w-10 h-10 flex items-center justify-center rounded-xl transition-colors'
    : 'shrink-0 w-7 h-7 flex items-center justify-center rounded-lg transition-colors';

  const voiceProviderLabel = transcriptionProvider
    ? t('chat.input.voiceUsing', {
        provider: transcriptionProvider.name,
        model: transcriptionProvider.model,
      })
    : '';
  const voiceStatusText =
    transcriptionProvider && voiceState === 'requesting'
      ? t('chat.input.voiceRequestingWith', {
          provider: transcriptionProvider.name,
          model: transcriptionProvider.model,
        })
      : transcriptionProvider && voiceState === 'recording'
        ? t('chat.input.voiceRecordingWith', {
            provider: transcriptionProvider.name,
            model: transcriptionProvider.model,
          })
        : transcriptionProvider && voiceState === 'transcribing'
          ? t('chat.input.voiceTranscribingWith', {
              provider: transcriptionProvider.name,
              model: transcriptionProvider.model,
            })
          : null;

  const renderMicButton = () => {
    if (!voiceAvailable) return null;

    switch (voiceState) {
      case 'idle':
        return (
          <button
            type="button"
            data-testid="mic-button"
            onClick={handleStartDictation}
            disabled={voiceEntryDisabled}
            className={cn(
              baseMicClass,
              'text-mute hover:text-ink hover:bg-surface-soft',
              voiceEntryDisabled && 'opacity-40 cursor-not-allowed',
            )}
            title={
              voiceProviderLabel
                ? `${t('chat.input.voiceInput')} · ${voiceProviderLabel}`
                : t('chat.input.voiceInput')
            }
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="23" />
              <line x1="8" y1="23" x2="16" y2="23" />
            </svg>
          </button>
        );
      case 'requesting':
        return (
          <button
            type="button"
            data-testid="mic-button"
            onClick={() => cancelRecording()}
            className={cn(baseMicClass, 'text-mute hover:text-ink hover:bg-surface-soft')}
            title={t('chat.input.voiceCancel')}
            aria-label={t('chat.input.voiceCancel')}
          >
            {SpinnerIcon}
          </button>
        );
      case 'recording':
        return (
          <button
            type="button"
            data-testid="mic-button"
            onClick={() => stopRecording()}
            className={cn(baseMicClass, 'bg-danger/10 hover:bg-danger/20')}
            title={
              voiceProviderLabel
                ? `${t('chat.input.stopRecording')} · ${voiceProviderLabel}`
                : t('chat.input.stopRecording')
            }
          >
            <span className="w-3 h-3 rounded-full bg-danger animate-pulse" />
          </button>
        );
      case 'transcribing':
        return (
          <button
            type="button"
            data-testid="mic-button"
            onClick={() => cancelRecording()}
            className={cn(baseMicClass, 'text-mute hover:text-ink hover:bg-surface-soft')}
            title={t('chat.input.voiceCancel')}
            aria-label={t('chat.input.voiceCancel')}
          >
            {SpinnerIcon}
          </button>
        );
      case 'error':
        return (
          <button
            type="button"
            data-testid="mic-button"
            onClick={() => clearError()}
            className={cn(baseMicClass, 'text-warning hover:bg-surface-soft')}
            title={errorMessage ?? t('chat.input.voiceError')}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </button>
        );
      default:
        return null;
    }
  };

  const canSend = !!text.trim() && !disabled && canControl && (!activeProvider || !!activeModel);
  const isHome = variant === 'home';
  const hasVoiceConversation = !!onOpenVoiceConversation;
  const micButton = renderMicButton();
  const voiceMenuButton = hasVoiceConversation ? (
    <button
      ref={voiceMenuTriggerRef}
      type="button"
      data-testid="voice-menu-button"
      aria-haspopup="menu"
      aria-expanded={voiceMenuOpen}
      aria-label={t('chat.input.voiceOptions')}
      title={t('chat.input.voiceConversation')}
      onClick={toggleVoiceMenu}
      disabled={voiceEntryDisabled}
      className={cn(
        'shrink-0 flex items-center justify-center rounded-lg text-mute transition-colors hover:bg-surface-soft hover:text-ink',
        embedded ? 'w-5 h-10' : 'w-4 h-7',
        voiceEntryDisabled && 'opacity-40 cursor-not-allowed',
      )}
    >
      <svg
        width="10"
        height="10"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  ) : null;
  const renderVoiceControl = () => {
    if (!voiceAvailable && !hasVoiceConversation) return null;
    if (!voiceAvailable) {
      return (
        <button
          ref={voiceMenuTriggerRef}
          type="button"
          data-testid="voice-conversation-trigger"
          aria-haspopup="menu"
          aria-expanded={voiceMenuOpen}
          aria-label={t('chat.input.voiceConversation')}
          title={t('chat.input.voiceConversation')}
          onClick={toggleVoiceMenu}
          disabled={voiceEntryDisabled}
          className={cn(
            'inline-flex shrink-0 items-center justify-center gap-0 rounded-lg text-mute transition-colors hover:bg-surface-soft hover:text-ink',
            embedded ? 'h-10 px-2' : 'h-7 px-1',
            voiceEntryDisabled && 'opacity-40 cursor-not-allowed',
          )}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
            <path d="M19 11a7 7 0 0 1-14 0" />
            <path d="M12 18v3" />
          </svg>
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      );
    }
    return (
      <span className="inline-flex shrink-0 items-center">
        {micButton}
        {voiceMenuButton}
      </span>
    );
  };

  const voiceMenu = voiceMenuOpen
    ? createPortal(
        <div
          ref={voiceMenuRef}
          data-testid="voice-menu"
          role="menu"
          aria-label={t('chat.input.voiceOptions')}
          style={voiceMenuStyle}
          className="z-[80] rounded-xl border border-hairline-strong bg-surface-card p-1.5 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="voice-conversation-option"
            onClick={handleOpenVoiceConversation}
            className="flex w-full items-start gap-2.5 rounded-lg p-2 text-left transition-colors hover:bg-surface-soft"
          >
            <span
              aria-hidden="true"
              className="mt-0.5 inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 1 1 18 0Z" />
                <path d="M8 11h.01M12 11h.01M16 11h.01" />
              </svg>
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[11.5px] font-medium text-ink">
                {t('chat.input.voiceConversation')}
              </span>
              <span className="text-[10.5px] leading-snug text-mute">
                {t('chat.input.voiceConversationDesc')}
              </span>
            </span>
          </button>
        </div>,
        document.body,
      )
    : null;

  return (
    <div className="min-w-0">
      {/* 语音状态：明确展示当前转写服务，并允许在权限等待/识别阶段取消 */}
      {voiceStatusText && (
        <div
          data-testid="voice-status"
          className="mb-1.5 flex items-center gap-1.5 px-1 text-xs text-mute overflow-hidden"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-danger animate-pulse shrink-0" />
          <span className="truncate">{voiceStatusText}</span>
          <button
            type="button"
            onClick={() => cancelRecording()}
            aria-label={t('chat.input.voiceCancel')}
            className="ml-auto shrink-0 rounded px-1 text-mute hover:text-ink"
          >
            ×
          </button>
        </div>
      )}
      {voiceState === 'error' && errorMessage && (
        <div
          role="alert"
          data-testid="voice-error"
          className="mb-1.5 flex items-center gap-1.5 rounded-[10px] border border-danger-line bg-danger-soft px-2.5 py-1.5 text-xs text-body overflow-hidden"
        >
          <span className="truncate">{errorMessage}</span>
          {micPermissionRequired && (
            <button
              type="button"
              data-testid="voice-permission-guide"
              onClick={() => void openMicPermissionPage()}
              className="ml-auto shrink-0 rounded px-1 underline hover:text-ink"
            >
              {t('chat.input.voicePermissionGuide')}
            </button>
          )}
          <button
            type="button"
            onClick={() => clearError()}
            aria-label={t('common.close')}
            className={cn(
              'shrink-0 rounded px-1 hover:text-ink',
              !micPermissionRequired && 'ml-auto',
            )}
          >
            ×
          </button>
        </div>
      )}
      {/* 排队提示：agent 运行期间发送的消息将按序发出 */}
      <AnimatePresence initial={false}>
        {queuedCount > 0 && (
          <motion.div
            key="queued-chip"
            data-testid="queued-messages-chip"
            className="mb-1.5 flex items-center gap-1.5 px-1 text-xs text-mute overflow-hidden"
            variants={heightCollapse}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <svg
              className="w-3.5 h-3.5 shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h10" />
            </svg>
            {t('chat.input.queuedChip', { count: queuedCount })}
          </motion.div>
        )}
      </AnimatePresence>
      {/* Composer：位于贴底 dock 内，不再叠加卡片边框与阴影 */}
      <div className="min-w-0">
        {(selectedTabs.length > 0 || mentionOpen) && (
          <div className="pb-1">
            {selectedTabs.length > 0 && (
              <div data-testid="mention-chips" className="flex flex-wrap gap-1.5 pb-1">
                {selectedTabs.map((tab) => (
                  <span
                    key={tab.id}
                    data-testid="mention-tab-chip"
                    className="flex items-center gap-1 rounded-full border border-hairline bg-surface-soft px-2 py-0.5 text-[11px] text-ink"
                  >
                    <span className="max-w-[150px] truncate">{mentionLabel(tab)}</span>
                    <button
                      type="button"
                      data-testid="mention-tab-remove"
                      aria-label={t('chat.input.mentionRemove', { title: mentionLabel(tab) })}
                      onClick={() => handleRemoveMention(tab.id)}
                      className="rounded px-0.5 text-mute hover:text-danger"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            {mentionOpen && (
              <div
                data-testid="mention-tab-picker"
                role="listbox"
                aria-label={t('chat.input.mentionTabsTitle')}
                className="mb-1 max-h-48 overflow-y-auto rounded-xl border border-hairline bg-surface-card p-1 shadow-sm"
              >
                <p className="px-1.5 py-1 text-[11px] font-medium uppercase tracking-wider text-mute">
                  {t('chat.input.mentionTabsTitle')}
                </p>
                {availableTabs.length === 0 ? (
                  <p data-testid="mention-tabs-empty" className="px-1.5 py-1 text-xs text-mute">
                    {t('chat.input.mentionTabsEmpty')}
                  </p>
                ) : (
                  availableTabs.map((tab) => {
                    const selected = selectedTabs.some((item) => item.id === tab.id);
                    const limitReached = selectedTabs.length >= maxMentionTabs;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-testid="mention-tab-option"
                        disabled={selected || limitReached}
                        onClick={() => handleSelectMention(tab)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs text-ink hover:bg-surface-soft',
                          (selected || limitReached) && 'cursor-not-allowed opacity-40',
                        )}
                      >
                        <span className="max-w-[220px] truncate">{mentionLabel(tab)}</span>
                      </button>
                    );
                  })
                )}
                {selectedTabs.length >= maxMentionTabs && (
                  <p data-testid="mention-limit" className="px-1.5 py-1 text-[11px] text-warning">
                    {t('chat.input.mentionTabsLimit', { max: maxMentionTabs })}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        <textarea
          ref={textareaRef}
          data-testid="message-input"
          value={text}
          onChange={handleTextChange}
          onKeyDown={handleKeyDown}
          disabled={disabled || !canControl}
          placeholder={
            otherRunning
              ? t('chat.input.otherRunningPlaceholder')
              : !canControl
                ? t('chat.input.controlPlaceholder')
                : disabled
                  ? t('chat.input.disabledPlaceholder')
                  : isRunning
                    ? t('chat.input.queuedPlaceholder')
                    : t('chat.input.placeholder')
          }
          rows={embedded ? 2 : isHome ? 2 : 1}
          className={cn(
            'block w-full resize-none bg-transparent text-ink leading-relaxed',
            embedded
              ? 'text-[13.5px] px-2 py-2 min-h-[54px] placeholder:text-mute'
              : 'text-[13px] px-1.5 pt-1 pb-0.5 placeholder:text-mute',
            'focus:outline-none disabled:text-mute',
          )}
        />

        {/* 底部工具行：添加｜模型菜单｜语音分体入口｜发送 */}
        <div className="flex min-w-0 items-center gap-1 px-0 pb-0.5">
          <button
            type="button"
            data-testid="add-context-button"
            aria-pressed={mentionOpen}
            aria-label={t('chat.input.addContext')}
            title={t('chat.input.addContext')}
            onClick={() => {
              if (!canControl) return;
              const next = !mentionOpen;
              if (next) {
                onMentionOpen();
                onMenuOpen?.();
              }
              setMentionOpen(next);
            }}
            disabled={disabled || !canControl}
            className={cn(
              'shrink-0 flex items-center justify-center transition-colors',
              embedded ? 'w-10 h-10 rounded-xl' : 'w-7 h-7 rounded-lg',
              mentionOpen
                ? 'bg-accent-soft text-primary'
                : 'text-mute hover:text-ink hover:bg-surface-soft',
              (disabled || !canControl) && 'opacity-40 cursor-not-allowed',
            )}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>

          <ModelPickerPopover
            providers={providers}
            selectedProviderId={activeProvider?.id ?? ''}
            selectedModelId={selectedModelId}
            reasoningEffort={reasoningEffort}
            onSelectProvider={onSelectProvider}
            onSelectModel={onSelectModel}
            onSelectProviderModel={onSelectProviderModel}
            onReasoningEffortChange={onReasoningEffortChange}
            closeSignal={closeSignal}
            onOpen={() => onMenuOpen?.()}
            embedded={embedded}
          />

          <div className="ml-auto flex shrink-0 items-center gap-1">
            {renderVoiceControl()}
            <AnimatePresence initial={false} mode="popLayout">
              {isRunning ? (
                <motion.button
                  key="abort"
                  type="button"
                  data-testid="abort-button"
                  onClick={onAbort}
                  disabled={!canControl}
                  className={cn(
                    'bg-danger-solid text-on-danger flex items-center justify-center hover:bg-danger-solid-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
                    embedded ? 'w-10 h-10 rounded-xl' : 'w-[30px] h-[30px]',
                  )}
                  title={canControl ? t('chat.input.abort') : t('chat.input.controlPlaceholder')}
                  initial={{ opacity: 0, scale: 0.7, rotate: -90 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  exit={{ opacity: 0, scale: 0.7, rotate: 90 }}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="6" y="6" width="12" height="12" rx="2" />
                  </svg>
                </motion.button>
              ) : (
                <motion.button
                  type="button"
                  data-testid="send-button"
                  onClick={handleSend}
                  initial={{ opacity: 0, scale: 0.7 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.7 }}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                  disabled={!canSend}
                  aria-label={t('chat.input.send')}
                  className={cn(
                    'flex items-center justify-center transition-all',
                    embedded ? 'w-10 h-10 rounded-xl' : 'w-[30px] h-[30px] rounded-[10px]',
                    canSend
                      ? 'bg-primary text-on-primary hover:bg-primary-active active:scale-95'
                      : 'bg-surface-soft text-mute cursor-not-allowed',
                  )}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </motion.button>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
      {voiceMenu}
    </div>
  );
}

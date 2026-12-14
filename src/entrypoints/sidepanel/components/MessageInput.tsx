import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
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
import { ChatSelect } from './ChatSelect';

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
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange?: (effort: ReasoningEffort | undefined) => void;
  /** home: 居中大输入框；chat: 底部紧凑输入框 */
  variant?: 'home' | 'chat';
  /** 排队中的消息数（agent 运行期间发送的消息；>0 时显示排队提示） */
  queuedCount?: number;
  /** 当前查看的不是正在运行的会话：输入禁用并提示稍后发送 */
  otherRunning?: boolean;
  /** 当前界面是否为运行操作端；非操作端只能观察，需显式接管后才能发送/停止 */
  canControl?: boolean;
  /** 独立 ASR 设置；缺省为空配置（浏览器识别） */
  asrSettings?: AsrSettings;
  /** 只读模式偏好；输入框徽标/开关 */
  readOnlyMode?: boolean;
  onToggleReadOnlyMode?: () => void;
  /** 输入框 @ 可选择的当前窗口标签页 */
  availableTabs?: MentionableTab[];
  /** 打开 @ 选择器时刷新标签列表 */
  onMentionOpen?: () => void;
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
  reasoningEffort,
  onReasoningEffortChange = () => {},
  variant = 'chat',
  asrSettings = DEFAULT_ASR_SETTINGS,
  readOnlyMode = false,
  onToggleReadOnlyMode = () => {},
  availableTabs = [],
  onMentionOpen = () => {},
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
  const [readOnlyHint, setReadOnlyHint] = useState(false);
  const prevReadOnlyRef = useRef(readOnlyMode);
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

  useEffect(() => {
    if (isRunning && prevReadOnlyRef.current !== readOnlyMode) {
      setReadOnlyHint(true);
    }
    prevReadOnlyRef.current = readOnlyMode;
  }, [isRunning, readOnlyMode]);

  useEffect(() => {
    if (!isRunning) setReadOnlyHint(false);
  }, [isRunning]);

  const activeProvider =
    providers.find((provider) => provider.id === selectedProviderId) ?? providers[0] ?? null;
  const models = Object.values(activeProvider?.models ?? {});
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
          console.warn('[ChatInput] 发送失败，保留草稿', error);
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

  const baseMicClass =
    'shrink-0 w-7 h-7 flex items-center justify-center rounded-full transition-colors';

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
            onClick={() => startRecording()}
            disabled={disabled}
            className={cn(
              baseMicClass,
              'text-mute hover:text-ink hover:bg-surface-soft',
              disabled && 'opacity-40 cursor-not-allowed',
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
            className={cn(baseMicClass, 'text-warning hover:text-orange-600')}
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
  const hasConfigRow = !!activeProvider;
  const reasoningEfforts = activeModel?.reasoning ? (activeModel.reasoningEfforts ?? []) : [];
  const isHome = variant === 'home';

  const [openSelectId, setOpenSelectId] = useState<string | null>(null);

  const micButton = renderMicButton();

  const providerOptions = providers.map((p) => ({ value: p.id, label: p.name }));
  const modelOptions = models.map((m) => ({ value: m.id, label: m.name || m.id }));
  const reasoningOptions: { value: string; label: string }[] = [
    { value: '', label: t('chat.configuration.reasoningOff') },
    ...reasoningEfforts.map((e) => ({ value: e, label: e })),
  ];

  return (
    <div className={cn(!isHome && 'border-t border-hairline bg-canvas px-3 pt-2 pb-3')}>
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
          className="mb-1.5 flex items-center gap-1.5 rounded-md bg-danger/10 px-2 py-1 text-xs text-danger overflow-hidden"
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
      {/* Composer 容器 */}
      <div
        className={cn(
          'bg-surface-card border border-hairline rounded-2xl shadow-sm',
          'transition-[border-color,box-shadow] duration-150',
          'focus-within:border-primary focus-within:shadow-[0_0_0_3px_var(--accent-soft)]',
        )}
      >
        {(selectedTabs.length > 0 || mentionOpen) && (
          <div className="px-3 pt-2">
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
          rows={isHome ? 3 : 1}
          className={cn(
            'w-full resize-none bg-transparent text-ink text-[13.5px] leading-relaxed',
            'px-4 pt-3.5 pb-2',
            'placeholder:text-mute',
            'focus:outline-none',
            'disabled:text-mute',
          )}
        />

        {/* 底部工具行 */}
        <div className="flex items-center gap-2 px-2.5 pb-2.5">
          <button
            type="button"
            data-testid="add-context-button"
            aria-pressed={mentionOpen}
            aria-label={t('chat.input.addContext')}
            title={t('chat.input.addContext')}
            onClick={() => {
              if (!canControl) return;
              const next = !mentionOpen;
              if (next) onMentionOpen();
              setMentionOpen(next);
            }}
            disabled={disabled || !canControl}
            className={cn(
              'w-7 h-7 shrink-0 flex items-center justify-center rounded-full transition-colors',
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
          <button
            type="button"
            data-testid="read-only-toggle"
            aria-pressed={readOnlyMode}
            aria-label={t('chat.readOnly.toggle')}
            title={t('chat.readOnly.toggle')}
            onClick={onToggleReadOnlyMode}
            className={cn(
              'flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
              readOnlyMode
                ? 'border-primary/30 bg-accent-soft text-primary'
                : 'border-transparent bg-surface-soft text-mute hover:text-ink',
            )}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            <span className="max-[520px]:hidden">
              {readOnlyMode ? t('chat.readOnly.on') : t('chat.readOnly.off')}
            </span>
          </button>
          {isRunning && readOnlyHint && (
            <span data-testid="read-only-next-run" className="text-[11px] text-mute">
              {t('chat.readOnly.nextRun')}
            </span>
          )}

          {hasConfigRow && (
            <>
              <ChatSelect
                id="provider-select"
                label={t('chat.configuration.provider')}
                value={activeProvider?.id ?? ''}
                options={providerOptions}
                onChange={onSelectProvider}
                openSelectId={openSelectId}
                onOpenChange={setOpenSelectId}
              />

              {models.length > 0 ? (
                <ChatSelect
                  id="model-select"
                  label={t('chat.configuration.model')}
                  value={selectedModelId}
                  options={modelOptions}
                  onChange={onSelectModel}
                  disabled={!selectedProviderId}
                  openSelectId={openSelectId}
                  onOpenChange={setOpenSelectId}
                />
              ) : (
                <span className="text-xs text-mute">No models configured</span>
              )}

              {reasoningEfforts.length > 0 ? (
                <ChatSelect
                  id="reasoning-select"
                  label={t('chat.configuration.reasoning')}
                  value={reasoningEffort ?? ''}
                  options={reasoningOptions}
                  onChange={(v) =>
                    onReasoningEffortChange?.(v ? (v as ReasoningEffort) : undefined)
                  }
                  disabled={reasoningEfforts.length === 0}
                  openSelectId={openSelectId}
                  onOpenChange={setOpenSelectId}
                />
              ) : (
                <span
                  data-testid="reasoning-unsupported"
                  className="max-[520px]:hidden px-2.5 py-1 text-xs text-mute rounded-full bg-surface-soft"
                >
                  Think: Unsupported
                </span>
              )}
            </>
          )}

          {micButton}

          <div className="ml-auto flex items-center gap-2">
            <AnimatePresence initial={false} mode="popLayout">
              {isRunning ? (
                <motion.button
                  key="abort"
                  type="button"
                  data-testid="abort-button"
                  onClick={onAbort}
                  disabled={!canControl}
                  className="w-[30px] h-[30px] rounded-full bg-danger text-on-primary flex items-center justify-center hover:bg-danger-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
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
                    'w-[30px] h-[30px] rounded-full flex items-center justify-center transition-all',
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
    </div>
  );
}

import { useCallback, useState, type ComponentProps } from 'react';
import type { AgentPlan, ChatReadPosition, CitationSource, ProviderConfig } from '@/shared/types';
import type { UIMessage } from '../types';
import type { ProviderWizardStep } from '../provider-readiness';
import { useI18n } from '../i18n/useI18n';
import { BrandMark } from './BrandMark';
import { ChatView } from './ChatView';
import { MessageInput, type MessageInputProps } from './MessageInput';
import { PageTargetBar } from './PageTargetBar';
import { PageTargetSelector } from './PageTargetSelector';
import { useConversationDraft } from '../hooks/useConversationDraft';
import { ProviderQuickSetup } from './ProviderQuickSetup';
import { ProviderWizard } from './ProviderWizard';
import { WorkspaceCard } from './WorkspaceCard';
import { findPresetForProvider } from '@/provider/presets';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';

const SUGGESTIONS: Array<{ titleKey: string; descKey: string; promptKey: string }> = [
  { titleKey: 'home.sug1.title', descKey: 'home.sug1.desc', promptKey: 'home.sug1.prompt' },
  { titleKey: 'home.sug2.title', descKey: 'home.sug2.desc', promptKey: 'home.sug2.prompt' },
  { titleKey: 'home.sug3.title', descKey: 'home.sug3.desc', promptKey: 'home.sug3.prompt' },
  { titleKey: 'home.sug4.title', descKey: 'home.sug4.desc', promptKey: 'home.sug4.prompt' },
];

export interface OnboardingRequest {
  provider?: ProviderConfig;
  initialStep?: ProviderWizardStep;
}

interface Props {
  onboardingRequest: OnboardingRequest | null;
  onOnboardingSave: (provider: ProviderConfig) => void;
  onCloseOnboarding: () => void;
  isHome: boolean;
  inputProps: Omit<MessageInputProps, 'draft' | 'onDraftChange' | 'draftScope'>;
  providersLoaded: boolean;
  completeProvidersCount: number;
  onReopenWizard: () => void;
  activeProvider: ProviderConfig | null;
  messagesLoading: boolean;
  messagesError: string | null;
  messages: UIMessage[];
  /** 当前会话；输入草稿与阅读位置按它归属 */
  conversationId: string | null;
  /** 当前会话的阅读位置（null 表示没有记录） */
  readPosition: ChatReadPosition | null;
  /** 阅读位置是否已就绪 */
  readPositionReady: boolean;
  /** 用户滚动时上报阅读位置 */
  onReadPositionChange: (position: ChatReadPosition) => void;
  onPlanChange?: (messageId: string, plan: AgentPlan) => void;
  /** 应用整理预览（运行宿主/后台批量分组） */
  onTabClassificationApply?: (messageId: string) => void | Promise<void>;
  /** 取消整理预览（零变更） */
  onTabClassificationDismiss?: (messageId: string) => void | Promise<void>;
  /** 只读模式：整理预览卡片应用按钮禁用并说明 */
  readOnlyMode?: boolean;
  /** 本会话最近一次运行的 agent 工作区 */
  workspace: AgentWorkspaceRecord | null;
  onCloseWorkspaceTabs: () => boolean | Promise<boolean>;
  onCollapseWorkspaceGroup: () => boolean | Promise<boolean>;
  onOpenSource?: (source: CitationSource) => boolean | void | Promise<boolean | void>;
  /** 网页操作目标条：区分当前展示页、显式目标与本次运行绑定 */
  pageTargetProps: ComponentProps<typeof PageTargetBar>;
  /** 嵌入浮窗单页选择器（传入时替代 PageTargetBar） */
  pageTargetSelectorProps?: ComponentProps<typeof PageTargetSelector>;
  /** 嵌入浮窗形态：仅在此形态增高输入区并收紧消息外层留白 */
  embedded?: boolean;
}

/** 主区域：引导页 / 首页 / 聊天流三选一。 */
export function HomeContent({
  onboardingRequest,
  onOnboardingSave,
  onCloseOnboarding,
  isHome,
  inputProps,
  providersLoaded,
  completeProvidersCount,
  onReopenWizard,
  activeProvider,
  messagesLoading,
  messagesError,
  messages,
  conversationId,
  readPosition,
  readPositionReady,
  onReadPositionChange,
  onPlanChange,
  onTabClassificationApply,
  onTabClassificationDismiss,
  readOnlyMode,
  workspace,
  onCloseWorkspaceTabs,
  onCollapseWorkspaceGroup,
  onOpenSource,
  pageTargetProps,
  pageTargetSelectorProps,
  embedded = false,
}: Props) {
  const { t } = useI18n();
  // 草稿由 HomeContent 统一持有：首页与聊天两种形态是两个不同的输入框位置，
  // 但不能因此各有一份草稿状态（切换形态会重挂载，可能把刚发送的文本读回来）。
  const { draft, setDraft } = useConversationDraft(conversationId);
  const draftProps = { draft, onDraftChange: setDraft, draftScope: conversationId };
  // 单页选择器与 @/模型/语音菜单互斥：一方打开时递增对方 closeSignal
  const [composerCloseSignal, setComposerCloseSignal] = useState(0);
  const [selectorCloseSignal, setSelectorCloseSignal] = useState(0);
  const handleSelectorOpenChange = useCallback((open: boolean) => {
    if (open) setComposerCloseSignal((value) => value + 1);
  }, []);
  const handleComposerMenuOpen = useCallback(() => {
    setSelectorCloseSignal((value) => value + 1);
  }, []);
  const targetControl = pageTargetSelectorProps ? (
    <PageTargetSelector
      {...pageTargetSelectorProps}
      closeSignal={selectorCloseSignal}
      onOpenChange={handleSelectorOpenChange}
    />
  ) : (
    <PageTargetBar {...pageTargetProps} />
  );

  return (
    <>
      {onboardingRequest ? (
        <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
          <div className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6">
            <div className="w-full max-w-[560px]">
              <div className="text-center mb-5">
                <h2 className="text-lg font-semibold text-ink">
                  {t('chat.onboarding.dialogTitle')}
                </h2>
                <p className="text-xs text-mute mt-1">
                  {t('chat.onboarding.noProviderDescription')}
                </p>
              </div>
              {!onboardingRequest.provider || findPresetForProvider(onboardingRequest.provider) ? (
                <ProviderQuickSetup
                  key={onboardingRequest.provider?.id ?? 'new'}
                  provider={onboardingRequest.provider}
                  onSave={onOnboardingSave}
                  onClose={onCloseOnboarding}
                />
              ) : (
                <ProviderWizard
                  provider={onboardingRequest.provider}
                  initialStep={onboardingRequest.initialStep}
                  onSave={onOnboardingSave}
                  onClose={onCloseOnboarding}
                />
              )}
            </div>
          </div>
        </div>
      ) : isHome ? (
        <section className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 overflow-y-auto flex">
            <div className="w-full max-w-[var(--chat-column-width,920px)] mx-auto px-4 sm:px-7 py-5 sm:py-7 flex flex-col gap-4 sm:gap-5">
              <div className="flex items-start gap-3">
                <BrandMark className="w-[34px] h-[34px] rounded-[10px]" iconSize={17} />
                <div className="min-w-0">
                  <h1 className="text-[20px] sm:text-[22px] font-semibold tracking-tight text-ink leading-tight">
                    {t('home.title')}
                  </h1>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-mute">
                    {t('home.subtitle')}
                  </p>
                </div>
              </div>

              <div className="flex flex-col border-t border-hairline">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.titleKey}
                    type="button"
                    data-testid="suggestion-card"
                    onClick={() => {
                      const prompt = t(s.promptKey);
                      // 发送未被接受（例如其他会话正在运行）时把提示词落到草稿，避免点击后毫无反馈
                      const result = inputProps.onSend(prompt);
                      if (result === false) {
                        setDraft(prompt);
                      } else if (
                        result &&
                        typeof (result as Promise<boolean | void>).then === 'function'
                      ) {
                        const promise = result as Promise<boolean | void>;
                        void promise
                          .then((accepted) => {
                            if (accepted === false) setDraft(prompt);
                          })
                          .catch(() => setDraft(prompt));
                      }
                    }}
                    disabled={!activeProvider}
                    className="group flex w-full items-center justify-between gap-3 border-b border-hairline px-0.5 py-2.5 text-left transition-colors disabled:opacity-50 sm:py-3"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[12.5px] font-medium text-ink transition-colors group-hover:text-primary">
                        {t(s.titleKey)}
                      </span>
                      <span className="text-[11px] leading-relaxed text-mute">{t(s.descKey)}</span>
                    </span>
                    <svg
                      className="h-3.5 w-3.5 shrink-0 text-mute transition-all group-hover:translate-x-0.5 group-hover:text-primary"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  </button>
                ))}
              </div>

              {providersLoaded && completeProvidersCount === 0 && (
                <div className="flex flex-col items-center gap-2 pt-2">
                  <p className="text-xs text-mute text-center">
                    {t('chat.onboarding.noProviderDescription')}
                  </p>
                  <button
                    type="button"
                    data-testid="onboarding-cta"
                    onClick={onReopenWizard}
                    className="px-4 py-1.5 text-xs font-medium rounded-lg bg-primary text-on-primary hover:bg-primary-active transition-colors"
                  >
                    {t('chat.onboarding.configureCta')}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div
            data-testid="composer-dock"
            className="shrink-0 border-t border-hairline bg-surface-card px-3 pt-2 pb-3 transition-colors focus-within:border-t-primary sm:px-6"
          >
            <div className="w-full max-w-[var(--chat-column-width,920px)] mx-auto">
              {targetControl}
              <MessageInput
                {...inputProps}
                {...draftProps}
                closeSignal={composerCloseSignal}
                onMenuOpen={handleComposerMenuOpen}
                variant="home"
                embedded={embedded}
              />
            </div>
          </div>
        </section>
      ) : (
        <section className="flex-1 min-h-0 min-w-0 flex flex-col">
          {messagesLoading && (
            <div className="flex items-center justify-center py-2 text-sm text-mute">
              <svg
                className="animate-spin -ml-1 mr-2 h-4 w-4 text-mute"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              {t('app.loadingMessages')}
            </div>
          )}
          {messagesError && (
            <div
              role="alert"
              className="mx-3 mt-2 flex items-start gap-2 rounded-[10px] border border-danger-line bg-danger-soft px-3 py-2 sm:mx-6"
            >
              <svg
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 4 3.5 19a1 1 0 0 0 .87 1.5h15.26a1 1 0 0 0 .87-1.5L12 4Z" />
                <path d="M12 10v4M12 17h.01" />
              </svg>
              <p className="min-w-0 text-xs text-body">
                <span className="font-semibold text-ink">{t('app.loadFailed')}</span>:{' '}
                {messagesError}
              </p>
            </div>
          )}
          <div className="flex-1 min-h-0 min-w-0 flex flex-col">
            <ChatView
              messages={messages}
              conversationId={conversationId}
              readPosition={readPosition}
              readPositionReady={readPositionReady}
              messagesLoading={messagesLoading}
              onReadPositionChange={onReadPositionChange}
              onPlanChange={onPlanChange}
              onTabClassificationApply={onTabClassificationApply}
              onTabClassificationDismiss={onTabClassificationDismiss}
              readOnlyMode={readOnlyMode}
              onOpenSource={onOpenSource}
              embedded={embedded}
            />
            <div className="w-full max-w-[var(--chat-column-width,920px)] mx-auto px-4 sm:px-7">
              <WorkspaceCard
                workspace={workspace}
                conversationId={conversationId}
                onCloseTabs={onCloseWorkspaceTabs}
                onCollapseGroup={onCollapseWorkspaceGroup}
              />
            </div>
          </div>

          <div
            data-testid="composer-dock"
            className="shrink-0 border-t border-hairline bg-surface-card px-3 pt-2 pb-3 transition-colors focus-within:border-t-primary sm:px-6"
          >
            <div className="w-full max-w-[var(--chat-column-width,920px)] mx-auto">
              {targetControl}
              <MessageInput
                {...inputProps}
                {...draftProps}
                closeSignal={composerCloseSignal}
                onMenuOpen={handleComposerMenuOpen}
                variant="chat"
                embedded={embedded}
              />
            </div>
          </div>
        </section>
      )}
    </>
  );
}

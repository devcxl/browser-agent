import type { ComponentProps } from 'react';
import { motion } from 'motion/react';
import type { AgentPlan, ChatReadPosition, CitationSource, ProviderConfig } from '@/shared/types';
import type { UIMessage } from '../types';
import type { ProviderWizardStep } from '../provider-readiness';
import { useI18n } from '../i18n/useI18n';
import { riseIn, staggerContainer } from '../motion';
import { ChatContentContainer } from './ChatContentContainer';
import { ChatView } from './ChatView';
import { MessageInput, type MessageInputProps } from './MessageInput';
import { PageTargetBar } from './PageTargetBar';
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
  /** 本会话最近一次运行的 agent 工作区 */
  workspace: AgentWorkspaceRecord | null;
  onCloseWorkspaceTabs: () => boolean | Promise<boolean>;
  onCollapseWorkspaceGroup: () => boolean | Promise<boolean>;
  onOpenSource?: (source: CitationSource) => boolean | void | Promise<boolean | void>;
  /** 网页操作目标条：区分当前展示页、显式目标与本次运行绑定 */
  pageTargetProps: ComponentProps<typeof PageTargetBar>;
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
  workspace,
  onCloseWorkspaceTabs,
  onCollapseWorkspaceGroup,
  onOpenSource,
  pageTargetProps,
}: Props) {
  const { t } = useI18n();
  // 草稿由 HomeContent 统一持有：首页与聊天两种形态是两个不同的输入框位置，
  // 但不能因此各有一份草稿状态（切换形态会重挂载，可能把刚发送的文本读回来）。
  const { draft, setDraft } = useConversationDraft(conversationId);
  const draftProps = { draft, onDraftChange: setDraft, draftScope: conversationId };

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
        <ChatContentContainer className="flex-1 flex flex-col justify-center pb-16 gap-5 overflow-y-auto">
          <div className="text-center">
            <div className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-primary mb-3">
              <svg
                className="w-6 h-6 text-on-primary"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <rect x="3" y="4" width="18" height="14" rx="2" />
                <path d="M3 8h18M7 6h.01M10 6h.01" />
              </svg>
            </div>
            <h1 className="text-xl font-semibold text-ink tracking-tight">{t('home.title')}</h1>
            <p className="text-xs text-mute mt-1">{t('home.subtitle')}</p>
          </div>

          <PageTargetBar {...pageTargetProps} />

          <MessageInput {...inputProps} {...draftProps} variant="home" />

          <motion.div
            className="grid grid-cols-2 gap-2.5"
            variants={staggerContainer}
            initial="hidden"
            animate="visible"
          >
            {SUGGESTIONS.map((s) => (
              <motion.button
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
                variants={riseIn}
                className="text-left bg-surface-card border border-hairline rounded-xl p-3 shadow-sm hover:-translate-y-0.5 hover:shadow-lg transition-all duration-150 disabled:opacity-50 disabled:hover:translate-y-0"
              >
                <div className="text-[12.5px] font-medium text-ink">{t(s.titleKey)}</div>
                <div className="text-[11px] text-mute mt-0.5 leading-relaxed">{t(s.descKey)}</div>
              </motion.button>
            ))}
          </motion.div>

          {providersLoaded && completeProvidersCount === 0 && (
            <div className="flex flex-col items-center gap-2 pt-2">
              <p className="text-xs text-mute text-center">
                {t('chat.onboarding.noProviderDescription')}
              </p>
              <button
                type="button"
                data-testid="onboarding-cta"
                onClick={onReopenWizard}
                className="px-4 py-1.5 text-xs font-medium rounded-full bg-primary text-on-primary hover:bg-primary/90 transition-colors"
              >
                {t('chat.onboarding.configureCta')}
              </button>
            </div>
          )}
        </ChatContentContainer>
      ) : (
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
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
            <div className="mx-4 mt-2 px-3 py-2 text-sm text-danger bg-danger/10 border border-danger/20 rounded-lg">
              {t('app.loadFailed')}: {messagesError}
            </div>
          )}
          <ChatContentContainer className="flex-1 flex flex-col min-w-0 overflow-hidden">
            <PageTargetBar {...pageTargetProps} />
            <ChatView
              messages={messages}
              conversationId={conversationId}
              readPosition={readPosition}
              readPositionReady={readPositionReady}
              messagesLoading={messagesLoading}
              onReadPositionChange={onReadPositionChange}
              onPlanChange={onPlanChange}
              onOpenSource={onOpenSource}
            />
            <WorkspaceCard
              workspace={workspace}
              onCloseTabs={onCloseWorkspaceTabs}
              onCollapseGroup={onCollapseWorkspaceGroup}
            />
            <MessageInput {...inputProps} {...draftProps} variant="chat" />
          </ChatContentContainer>
        </div>
      )}
    </>
  );
}

import React from 'react';
import type { ComponentProps } from 'react';
import { vi } from 'vitest';
import type { ChatReadPosition, ProviderConfig } from '@/shared/types';
import { HomeContent } from '../../components/HomeContent';
import type { PageTargetSelectorProps } from '../../components/PageTargetSelector';
import type { UIMessage } from '../../types';

interface Props {
  /** 当前会话；输入草稿与阅读位置按它归属 */
  conversationId: string | null;
  /** true 渲染首页大输入框，false 渲染聊天流 + 底部输入框 */
  isHome?: boolean;
  messages?: UIMessage[];
  readPosition?: ChatReadPosition | null;
  readPositionReady?: boolean;
  activeProvider?: ProviderConfig | null;
  inputProps?: Partial<ComponentProps<typeof HomeContent>['inputProps']>;
  pageTargetSelectorProps?: PageTargetSelectorProps;
  embedded?: boolean;
  onReadPositionChange?: (position: ChatReadPosition) => void;
}

/**
 * HomeContent 的最小渲染替身：只填聊天相关属性，
 * 让草稿/阅读位置用例走真实的 HomeContent → MessageInput/ChatView 接线。
 */
export function HomeHarness({
  conversationId,
  isHome = false,
  messages = [],
  readPosition = null,
  readPositionReady = true,
  activeProvider = null,
  inputProps,
  pageTargetSelectorProps,
  embedded = false,
  onReadPositionChange,
}: Props) {
  return (
    <HomeContent
      onboardingRequest={null}
      onOnboardingSave={() => {}}
      onCloseOnboarding={() => {}}
      isHome={isHome}
      inputProps={{
        onSend: vi.fn(),
        onAbort: vi.fn(),
        disabled: false,
        isRunning: false,
        providers: [],
        ...inputProps,
      }}
      providersLoaded
      completeProvidersCount={0}
      onReopenWizard={() => {}}
      activeProvider={activeProvider}
      messagesLoading={false}
      messagesError={null}
      messages={messages}
      conversationId={conversationId}
      readPosition={readPosition}
      readPositionReady={readPositionReady}
      onReadPositionChange={onReadPositionChange ?? (() => {})}
      workspace={null}
      onCloseWorkspaceTabs={() => true}
      onCollapseWorkspaceGroup={() => true}
      pageTargetProps={{
        currentPage: null,
        target: null,
        verification: null,
        runTarget: null,
        isRunning: false,
        candidates: [],
        onSelectTab: () => {},
        onUseCurrentPage: () => {},
        onLocate: () => {},
        onClear: () => {},
      }}
      pageTargetSelectorProps={pageTargetSelectorProps}
      embedded={embedded}
    />
  );
}

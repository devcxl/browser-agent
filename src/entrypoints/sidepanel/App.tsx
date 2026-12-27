import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { ChatProvider, useChat } from './ChatContext';
import { ConversationNav } from './components/ConversationNav';
import { SettingsNav } from './components/SettingsNav';
import { SettingsPanel, type SettingsLeaveBlocked } from './components/SettingsPanel';
import {
  SettingsSaveIndicator,
  createSettingsSaveRegistry,
} from './components/settings/manual-save';
import { DEFAULT_SETTINGS_TAB, type SettingsTabKey } from './components/settings/categories';
import { ConfirmDialog } from './components/ConfirmDialog';
import { DataGrantDialog } from './components/DataGrantDialog';
import { HandoverCard } from './components/HandoverCard';
import { ErrorBoundary } from './ErrorBoundary';
import { VoiceModePanel } from './components/VoiceModePanel';
import { isBrowserSpeechSupported } from '@/asr/adapters/browser-native';
import { uid } from './utils';
import { useI18n } from './i18n/useI18n';
import { useEmbeddedStatusBridge } from './hooks/useEmbeddedStatusBridge';
import { useEmbeddedHostBridge, type EmbeddedHostInfo } from './hooks/useEmbeddedHostBridge';
import { useReadOnlyMode } from './hooks/useReadOnlyMode';
import { usePageTarget } from './hooks/usePageTarget';
import { useSplitView } from './hooks/useSplitView';
import { useWidgetSplitExpand } from './hooks/useWidgetSplitExpand';
import { useSplitHandoff } from './hooks/useSplitHandoff';
import { useRunDispatch } from './hooks/useRunDispatch';
import { useConversationReadPosition } from './hooks/useConversationReadPosition';
import {
  readActiveConversationDraft,
  transferConversationDraft,
} from './hooks/useConversationDraft';
import { useNavMode } from './hooks/useNavMode';
import { siteHintFromUrl } from '@/shared/conversation-site-hints';
import { useEmbeddedWidgetSession } from './hooks/useEmbeddedWidgetSession';
import type { UseEmbeddedWidgetSessionResult } from './hooks/useEmbeddedWidgetSession';
import { ConfigStore } from '@/shared/storage';
import { ProviderCatalog } from '@/provider/provider-catalog';
import { normalizeProviderConfig } from '@/provider/provider-config';
import { pickConnectionTestModelId, testProviderConnection } from '@/provider/connection-test';
import type { ConnectionTestResult } from '@/provider/connection-test';
import { applyTheme } from './theme';
import type { AgentSettings, ExpertModeSettings, MentionableTab, UIMessage } from './types';
import type { SplitPendingInput } from '@/shared/types/split-view';
import { useMentionableTabs } from './hooks/useMentionableTabs';
import type { SensitivityLevel } from '@/shared/types/tool';
import type { AgentPlan, AsrSettings, ProviderConfig, ReasoningEffort } from '@/shared/types';
import {
  DEFAULT_ASR_SETTINGS,
  migrateLegacyAsrSettings,
  normalizeAsrSettings,
  type LegacyChatProvider,
} from '@/shared/asr-settings';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import type { UserPreferences } from '@/shared/types/storage';
import { WIDGET_MESSAGE_SOURCE, type CloseRequestMessage } from '@/shared/widget-protocol';
import { MotionConfig } from 'motion/react';
import { exportConversationMarkdown, exportConversationJson } from '@/shared/data-transfer';

import { AppHeader } from './components/AppHeader';
import { AgentStatusLine, resolveStatusLine } from './components/AgentStatusLine';
import { SplitViewNotice } from './components/SplitViewNotice';
import { PageTaskPauseNotice } from './components/PageTaskPauseNotice';
import { HomeContent } from './components/HomeContent';
import type { OnboardingRequest } from './components/HomeContent';
import { getProviderReadiness } from './provider-readiness';
import { logger } from '@/shared/logger';

const store = ConfigStore.getInstance();

/** 旧的语音字段已迁移到 asrSettings；清理后 LLM Provider 不再承载 STT 配置。 */
function withoutLegacyVoiceFields(provider: ProviderConfig): ProviderConfig {
  const next = { ...provider } as ProviderConfig & Record<string, unknown>;
  delete next.sttModel;
  delete next.audioFormat;
  return next;
}

function messageText(message: UIMessage): string {
  if (message.content) return message.content;
  const parts = (message.parts ?? []) as Array<{ type?: string; text?: string }>;
  return parts
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text!)
    .join('');
}

/**
 * 朗读敏感级：高风险工具产出的回复保守视为 sensitive，不自动外放。
 * 统一策略的敏感级尚未随消息透传时，这是最保守的可用近似。
 */
function lastAssistantSensitivityOf(messages: UIMessage[]): SensitivityLevel | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'assistant' || message.status === 'streaming') continue;
    const risk = message.toolCallDisplay?.riskLevel;
    return risk === 'high' || risk === 'critical' ? 'sensitive' : undefined;
  }
  return undefined;
}

function lastAssistantTextOf(messages: UIMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'assistant' || message.status === 'streaming') continue;
    const text = messageText(message).trim();
    if (text) return text;
  }
  return undefined;
}

function ChatLayout({
  isEmbedded,
  widgetSession,
  handoffId,
  isSplitMain,
  onHandoffToMain,
}: {
  isEmbedded: boolean;
  widgetSession: UseEmbeddedWidgetSessionResult;
  handoffId: string | null;
  isSplitMain: boolean;
  onHandoffToMain: () => void;
}) {
  const { t } = useI18n();
  const handleEmbeddedClose = useCallback(() => {
    const message: CloseRequestMessage = {
      source: WIDGET_MESSAGE_SOURCE,
      type: 'close-request',
    };
    window.parent.postMessage(message, '*');
  }, []);

  const {
    conversations,
    agent,
    messages,
    messagesLoading,
    messagesError,
    tokenUsage,
    confirmRequest,
    resolveConfirm,
    dataGrantRequest,
    resolveDataGrant,
    handoverRequest,
    resolveHandover,
    focusHandoverTab,
    workspace,
    closeWorkspaceTabs,
    collapseWorkspaceGroup,
    openSource,
    conversationStatuses,
    updatePlan,
    markPlanConsumed,
    resolveUsableApprovedPlan,
    applyTabClassification,
    dismissTabClassification,
  } = useChat();

  // 嵌入 iframe 时把 agent 状态同步给外层悬浮球（T3 协议，T4 消费）
  // lastRunOutcome 仅在 idle 时随消息发送，让外层区分完成/出错/中止
  useEmbeddedStatusBridge(isEmbedded, agent.status, agent.lastRunOutcome ?? undefined);
  // 外层同步宿主页面信息；仅用于内嵌标题栏展示，不作为能力/权限依据
  const [embeddedHost, setEmbeddedHost] = useState<EmbeddedHostInfo>({ hostname: '' });
  useEmbeddedHostBridge(isEmbedded, setEmbeddedHost);
  // 标签页级浮窗会话：跨站/刷新/前进后退后恢复同一会话，只读会话 ID，不重放消息
  const reportWidgetConversation = widgetSession.reportConversation;
  // 会话级阅读位置：按会话恢复聊天区滚动位置，不随站点或焦点变化
  const readPosition = useConversationReadPosition(conversations.activeId);
  // 标签页会话恢复：只切到记录里的既有会话；恢复本身不发送、不休改记录
  const appliedWidgetSessionRef = useRef(0);
  const { select: selectConversation, exists: conversationExists } = conversations;
  const activeConversationId = conversations.activeId;
  useEffect(() => {
    if (!isEmbedded || !widgetSession.loaded) return;
    if (appliedWidgetSessionRef.current === widgetSession.revision) return;
    appliedWidgetSessionRef.current = widgetSession.revision;

    const id = widgetSession.conversationId;
    if (id === null) {
      // 本标签没有记录：不继承全局当前会话，避免同站新标签串会话
      if (activeConversationId !== null) selectConversation(null);
      return;
    }
    if (id === activeConversationId) return;

    let cancelled = false;
    void (async () => {
      const exists = await conversationExists(id);
      // 读取期间用户已切换会话（effect 清理）或出现了更新的恢复：不要覆盖
      if (cancelled) return;
      if (exists) {
        selectConversation(id);
        return;
      }
      // 记录指向已删除的会话：清理记录，不按域名或最近会话猜测替代目标
      reportWidgetConversation(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    isEmbedded,
    widgetSession.loaded,
    widgetSession.conversationId,
    widgetSession.revision,
    activeConversationId,
    selectConversation,
    conversationExists,
    reportWidgetConversation,
  ]);
  // 消息队列：agent 运行期间发送的消息按序挂起，回合结束后依次发出
  const [pendingQueue, setPendingQueue] = useState<
    Array<{ id: string; conversationId: string; text: string; tabs?: MentionableTab[] }>
  >([]);
  /** 计划批准时仍有活动运行：等运行结束后自动续跑，避免计划被提前消费或漏跑 */
  const [pendingPlanContinuation, setPendingPlanContinuation] = useState<{
    conversationId: string;
    plan: AgentPlan;
  } | null>(null);
  const mentionTabs = useMentionableTabs();
  const dequeueLockRef = useRef(false);
  const creatingConversationRef = useRef<Promise<string> | null>(null);
  /** 首次发送的同一文本在创建会话期间只受理一次，避免双击重复发送。 */
  const firstSendRef = useRef<{ key: string; promise: Promise<boolean> } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { mode: measuredNavMode } = useNavMode();
  // 嵌入浮窗显式锁定抽屉导航：不依赖视口宽度阈值（jsdom 1024px / 浮窗拉宽也保持抽屉）
  const navMode = isEmbedded ? 'drawer' : measuredNavMode;
  const [showSettings, setShowSettings] = useState(false);
  /** 设置分类与聊天会话相互独立：切换分类不改变当前会话 */
  const [settingsTab, setSettingsTab] = useState<SettingsTabKey>(DEFAULT_SETTINGS_TAB);
  const [settingsLeaveBlocked, setSettingsLeaveBlocked] = useState<SettingsLeaveBlocked>(null);
  const [settingsProviderDraft, setSettingsProviderDraft] = useState(false);
  /** 设置内容区的保存协调器：导航切换/返回会话统一走这里校验 */
  const [settingsRegistry] = useState(() => createSettingsSaveRegistry());
  const settingsLeaveBusyRef = useRef(false);
  const [showVoiceMode, setShowVoiceMode] = useState(false);
  const voiceConversationAvailable = useMemo(() => isBrowserSpeechSupported(), []);
  const handleOpenVoiceConversation = useCallback(() => setShowVoiceMode(true), []);
  const handleVoiceInputStart = useCallback(() => setShowVoiceMode(false), []);
  const [takeControlPending, setTakeControlPending] = useState(false);
  const hasControl = agent.hasControl !== false;
  const hasControlRef = useRef(hasControl);
  hasControlRef.current = hasControl;
  const handleTakeControl = useCallback(() => {
    // 必须由用户显式点击触发；焦点/视图切换不会调用这里
    if (hasControl || takeControlPending) return;
    setTakeControlPending(true);
    void agent
      .takeControl()
      .catch((error) => {
        logger.warn('[Control] 接管操作端失败', error);
      })
      .finally(() => setTakeControlPending(false));
  }, [agent, hasControl, takeControlPending]);
  const [readOnlyMode, setReadOnlyMode] = useReadOnlyMode();
  const pageTarget = usePageTarget(conversations.activeId);
  const pageTargetVerifyingRef = useRef(false);
  pageTargetVerifyingRef.current = pageTarget.verifying === true;
  // 原生分屏入口：只在主界面（非内嵌）展示，创建/复用与退出都由后台核验。
  const splitView = useSplitView(
    pageTarget.target,
    pageTarget.verification,
    undefined,
    conversations.activeId,
  );
  // 内嵌浮窗展开：能力来自后台，用户显式点击后等待主界面完成会话/目标/控制权交接。
  const widgetExpand = useWidgetSplitExpand(isEmbedded);
  const adoptTarget = pageTarget.adoptTarget;
  const adoptPageTarget = useCallback(
    async (conversationId: string, binding: Parameters<typeof adoptTarget>[1]) => {
      if (typeof adoptTarget !== 'function') return true;
      return adoptTarget(conversationId, binding);
    },
    [adoptTarget],
  );
  // 分屏主界面认领交接并显式返回悬浮聊天；失败时保留原入口与提示。
  const splitHandoff = useSplitHandoff({
    isEmbedded,
    isSplitMain,
    handoffId,
    activeConversationId: conversations.activeId,
    existsConversation: conversationExists,
    selectConversation,
    adoptPageTarget,
    agent: {
      status: agent.status,
      runningConversationId: agent.runningConversationId,
      hasControl,
      takeControl: agent.takeControl,
      attachedConversationId: agent.attachedConversationId,
    },
  });
  // 交接临时输入（首页草稿/排队消息）一次性恢复到主界面，按会话隔离并按消息 ID 去重。
  const appliedPendingInputRef = useRef<SplitPendingInput | null>(null);
  useEffect(() => {
    const input = splitHandoff.pendingInput;
    if (!input || appliedPendingInputRef.current === input) return;
    appliedPendingInputRef.current = input;
    if (input.homeDraft) {
      transferConversationDraft(input.homeDraft.conversationId, input.homeDraft.text);
    }
    if (input.queue && input.queue.length > 0) {
      setPendingQueue((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = input
          .queue!.filter((item) => !seen.has(item.id))
          .map((item) => ({
            id: item.id,
            conversationId: item.conversationId,
            text: item.text,
            ...(item.tabs ? { tabs: item.tabs as MentionableTab[] } : {}),
          }));
        return appended.length > 0 ? [...prev, ...appended] : prev;
      });
    }
  }, [splitHandoff.pendingInput]);
  const splitNoticeKey = isEmbedded
    ? widgetExpand.noticeKey
    : (splitHandoff.noticeKey ?? splitView.returnNoticeKey ?? splitView.noticeKey);
  const dismissSplitNotice = useCallback(() => {
    if (isEmbedded) {
      widgetExpand.dismiss();
      return;
    }
    splitHandoff.dismiss();
    splitView.dismiss();
  }, [isEmbedded, splitHandoff, splitView, widgetExpand]);
  /** 常驻导航变宽后关闭残留抽屉；只改布局，不移动焦点 */
  useEffect(() => {
    if (navMode === 'persistent') setDrawerOpen(false);
  }, [navMode]);
  /** Esc 只关闭当前导航抽屉，不关闭整个悬浮聊天窗口 */
  useEffect(() => {
    if (!drawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setDrawerOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [drawerOpen]);
  /** 上次已记录的站点线索键，避免重复写入同一会话/站点 */
  const recordedSiteHintRef = useRef<string | null>(null);
  const conversationList = conversations.list;
  const recordSiteHint = conversations.recordSiteHint;
  // 站点线索只来自显式选页或运行绑定；浏览网页本身不创建会话、不按域名合并会话。
  useEffect(() => {
    const conversationId = activeConversationId;
    if (!conversationId) return;
    const binding =
      pageTarget.target ??
      (agent.runningConversationId === conversationId ? agent.runPageTarget : null);
    if (!binding) return;
    const hint = siteHintFromUrl(binding.url, binding.title);
    if (!hint) return;
    const key = `${conversationId}:${hint.host}`;
    if (recordedSiteHintRef.current === key) return;
    const known = conversationList
      .find((conversation) => conversation.id === conversationId)
      ?.siteHints?.some((existing) => existing.host === hint.host);
    recordedSiteHintRef.current = key;
    if (known) return;
    const pending = recordSiteHint?.(conversationId, hint);
    void Promise.resolve(pending).then((saved) => {
      if (saved === false && recordedSiteHintRef.current === key) {
        recordedSiteHintRef.current = null;
      }
    });
  }, [
    activeConversationId,
    conversationList,
    recordSiteHint,
    pageTarget.target,
    agent.runningConversationId,
    agent.runPageTarget,
  ]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [autoWizardAttempted, setAutoWizardAttempted] = useState(false);
  const [onboardingRequest, setOnboardingRequest] = useState<OnboardingRequest | null>(null);

  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [asrSettings, setAsrSettings] = useState<AsrSettings>(DEFAULT_ASR_SETTINGS);
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | undefined>(undefined);
  const [agentSettings, setAgentSettings] = useState<AgentSettings>({
    maxToolRounds: 99,
    contextWindowTokens: 128000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    yoloMode: false,
  });
  const [expertMode, setExpertMode] = useState<ExpertModeSettings>({
    enabled: false,
    switches: {},
  });
  const providersRef = useRef<ProviderConfig[]>([]);
  const providerWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  /** 最后一次成功落盘的 Provider 列表，用于写入失败时回滚内存状态 */
  const lastPersistedProvidersRef = useRef<ProviderConfig[]>([]);
  const providerSaveSeqRef = useRef(0);

  const replaceProviders = useCallback((next: ProviderConfig[]) => {
    providersRef.current = next;
    setProviders(next);
  }, []);

  const queueProviderWrite = useCallback((resolve: () => ProviderConfig[]) => {
    const write = providerWriteQueueRef.current.then(async () => {
      // 在队列执行时读取最新列表，避免早先排队的旧快照覆盖后来新增的 Provider
      const next = resolve();
      await store.set('providers', next);
      lastPersistedProvidersRef.current = next;
    });
    // 队列本身继续可写；失败通过返回的 Promise 交给调用方决定如何提示
    providerWriteQueueRef.current = write.then(
      () => undefined,
      () => undefined,
    );
    return write;
  }, []);

  const persistProviderSelection = useCallback(
    (update: (current: ProviderConfig[]) => ProviderConfig[]) => {
      const next = update(providersRef.current);
      replaceProviders(next);
      providerSaveSeqRef.current += 1;
      void queueProviderWrite(() => providersRef.current).catch((error) => {
        logger.warn('[ChatLayout] 保存 Provider 配置失败', error);
      });
    },
    [queueProviderWrite, replaceProviders],
  );

  useEffect(() => {
    (async () => {
      try {
        // 旧字段只存在于未升级的数据里；类型上显式声明，避免依赖归一化函数的展开行为。
        const savedProviders =
          await store.get<Array<ProviderConfig & LegacyChatProvider>>('providers');
        const migratedProviders = await Promise.all(
          savedProviders.map(async (provider) =>
            normalizeProviderConfig(
              await ProviderCatalog.getInstance().migrateProviderConfig(provider),
            ),
          ),
        );
        const savedAsrSettings = await store.get<AsrSettings>('asrSettings');
        const migratedAsrSettings = migrateLegacyAsrSettings(migratedProviders, savedAsrSettings);
        const cleanedProviders = migratedProviders.map(withoutLegacyVoiceFields);
        replaceProviders(cleanedProviders);
        lastPersistedProvidersRef.current = cleanedProviders;
        setAsrSettings(normalizeAsrSettings(migratedAsrSettings));

        // 先落 asrSettings（迁移结果 + legacyMigrated），成功后再清理 Provider 旧字段：
        // 任一次写入失败都保留迁移输入，下次启动可重试，不会静默丢配置。
        // 写入完成前不置 providersLoaded，避免用户保存与初始化写回互相覆盖。
        if (JSON.stringify(savedAsrSettings) !== JSON.stringify(migratedAsrSettings)) {
          await store.set('asrSettings', migratedAsrSettings);
        }
        if (JSON.stringify(savedProviders) !== JSON.stringify(cleanedProviders)) {
          await store.set('providers', cleanedProviders);
        }
        setProvidersLoaded(true);

        const complete = cleanedProviders.filter((p) => getProviderReadiness(p).isComplete);
        const firstComplete = complete.find((provider) => provider.isDefault) ?? complete[0];
        const firstModelId =
          firstComplete?.defaultModelId ?? Object.values(firstComplete?.models ?? {})[0]?.id ?? '';
        setSelectedProviderId(firstComplete?.id ?? '');
        setSelectedModelId(firstModelId);
        setReasoningEffort(firstComplete?.models?.[firstModelId]?.defaultReasoningEffort);
        const saved = await store.get<AgentSettings>('agentSettings');
        setAgentSettings({
          maxToolRounds: saved.maxToolRounds,
          contextWindowTokens: saved.contextWindowTokens ?? 128000,
          systemPrompt: saved.systemPrompt || DEFAULT_SYSTEM_PROMPT,
          yoloMode: saved.yoloMode === true,
        });
        setExpertMode(await store.get<ExpertModeSettings>('expertModeSettings'));
        const prefs = await store.get<UserPreferences>('preferences');
        applyTheme(prefs.theme ?? 'system', prefs.accentColor, prefs.chatColumnWidth);
      } catch (error) {
        logger.warn('[ChatLayout] 初始化配置失败', error);
        setProvidersLoaded(true);
      }
    })();
  }, [replaceProviders]);

  // 设置页直接写 ConfigStore；让输入框的语音听写实时使用最新 ASR 配置，
  // 外观偏好变更时同步更新主题与聊天列宽变量。
  useEffect(() => {
    return store.onChange((changes) => {
      if (changes.asrSettings) {
        setAsrSettings(normalizeAsrSettings(changes.asrSettings));
      }
      if (changes.preferences) {
        const prefs = changes.preferences;
        applyTheme(prefs.theme ?? 'system', prefs.accentColor, prefs.chatColumnWidth);
      }
    });
  }, []);

  const completeProviders = providers.filter((p) => getProviderReadiness(p).isComplete);

  const activeProvider =
    completeProviders.find((provider) => provider.id === selectedProviderId) ??
    completeProviders[0] ??
    null;

  const handleSaveProviders = useCallback(
    async (p: ProviderConfig[]) => {
      const seq = (providerSaveSeqRef.current += 1);
      // 内存即时更新：保存期间设置页仍能基于最新列表继续操作；失败再回滚
      replaceProviders(p);
      const nextProvider =
        p.find((provider) => provider.id === selectedProviderId) ??
        p.find((provider) => provider.isDefault) ??
        p[0];
      const nextModelId =
        nextProvider?.defaultModelId ?? Object.values(nextProvider?.models ?? {})[0]?.id ?? '';
      setSelectedProviderId(nextProvider?.id ?? '');
      setSelectedModelId(nextModelId);
      setReasoningEffort(nextProvider?.models?.[nextModelId]?.defaultReasoningEffort);

      try {
        await queueProviderWrite(() => providersRef.current);
      } catch (error) {
        // 只有本次仍是最新保存尝试时才回滚，避免把随后排队的更新一起抹掉
        if (seq === providerSaveSeqRef.current) {
          replaceProviders(lastPersistedProvidersRef.current);
        }
        throw error;
      }
    },
    [queueProviderWrite, replaceProviders, selectedProviderId],
  );

  const handleSelectProviderModel = useCallback(
    (providerId: string, modelId: string) => {
      const provider = completeProviders.find((item) => item.id === providerId);
      const model = provider?.models?.[modelId];
      if (!provider || !model) return;
      setSelectedProviderId(providerId);
      setSelectedModelId(modelId);
      setReasoningEffort(model.defaultReasoningEffort);
      persistProviderSelection((current) =>
        current.map((item) => ({
          ...item,
          isDefault: item.id === providerId,
          ...(item.id === providerId ? { defaultModelId: modelId } : {}),
        })),
      );
    },
    [completeProviders, persistProviderSelection],
  );
  const handleSaveAgentSettings = useCallback(async (s: AgentSettings) => {
    await store.set('agentSettings', {
      maxToolRounds: s.maxToolRounds,
      contextWindowTokens: s.contextWindowTokens,
      systemPrompt: s.systemPrompt,
      yoloMode: s.yoloMode === true,
    });
    setAgentSettings({ ...s, yoloMode: s.yoloMode === true });
  }, []);
  const handleSaveExpertMode = useCallback(async (e: ExpertModeSettings) => {
    await store.set('expertModeSettings', e);
    setExpertMode(e);
  }, []);

  const activeModel = activeProvider?.models?.[selectedModelId] ?? null;

  // 自动引导：每次挂载无完整 Provider 时弹一次
  useEffect(() => {
    if (!providersLoaded) return;
    if (completeProviders.length > 0) return;
    if (autoWizardAttempted) return;

    setAutoWizardAttempted(true);

    const firstIncomplete = providers[0];
    const readiness = firstIncomplete ? getProviderReadiness(firstIncomplete) : null;
    const initialStep = readiness?.initialStep ?? undefined;

    setOnboardingRequest({
      provider: firstIncomplete,
      initialStep,
    });
  }, [providersLoaded, completeProviders.length, autoWizardAttempted, providers]);

  const handleReasoningEffortChange = useCallback(
    (effort: ReasoningEffort | undefined) => {
      if (!activeProvider || !activeModel) return;
      setReasoningEffort(effort);
      persistProviderSelection((current) =>
        current.map((provider) => {
          if (provider.id !== activeProvider.id) return provider;
          const model = provider.models?.[activeModel.id];
          if (!model) return provider;
          const nextModel = { ...model, defaultReasoningEffort: effort };
          return {
            ...provider,
            models: { ...provider.models, [activeModel.id]: nextModel },
          };
        }),
      );
    },
    [activeProvider, activeModel, persistProviderSelection],
  );

  const resolvePageTargetForRun = pageTarget.resolveForRun;
  const { dispatching, isDispatching, dispatch } = useRunDispatch({
    resolvePageTarget: resolvePageTargetForRun,
    onTargetTimeout: () => pageTarget.reportError('pageTarget.error.verifyTimeout'),
  });

  const resolvePlanForRun = useCallback(
    async (conversationId: string) => {
      if (typeof resolveUsableApprovedPlan === 'function') {
        return resolveUsableApprovedPlan(conversationId);
      }
      if (conversationId !== conversations.activeId) return undefined;
      const latestPlan = [...messages].reverse().find((message) => message.plan)?.plan;
      return latestPlan?.status === 'approved' && !latestPlan.consumedAt ? latestPlan : undefined;
    },
    [conversations.activeId, messages, resolveUsableApprovedPlan],
  );

  const runMessage = useCallback(
    (conversationId: string, text: string, tabs?: MentionableTab[]): boolean => {
      if (!activeProvider || !activeModel) return false;
      if (!hasControlRef.current) return false;
      // 目标核验中不启动新运行，避免短暂回落到旧目标
      if (pageTargetVerifyingRef.current) return false;
      // 分屏交接尚未完成（会话/页面目标/操作端未就绪）时不启动新运行。
      if (splitHandoff.pending) return false;

      void dispatch(conversationId, async (_conversationId, pageTargetBinding) => {
        // 目标核验是异步的：完成后再读最新控制权与权威计划消费状态，失权/已消费不再派发旧授权
        if (!hasControlRef.current) return;
        const approvedPlan = await resolvePlanForRun(conversationId);
        if (!hasControlRef.current) return;
        await agent.run(
          conversationId,
          text,
          activeProvider,
          activeModel.id,
          reasoningEffort,
          activeModel,
          approvedPlan,
          approvedPlan ? () => markPlanConsumed(approvedPlan.id) : undefined,
          tabs,
          pageTargetBinding ?? undefined,
        );
      });
      return true;
    },
    [
      agent,
      activeProvider,
      activeModel,
      reasoningEffort,
      markPlanConsumed,
      dispatch,
      splitHandoff.pending,
      resolvePlanForRun,
    ],
  );

  /** 计划批准后的自动续跑：不重发用户消息，以已批准计划作为本轮授权继续执行。 */
  const runPlanContinuation = useCallback(
    (conversationId: string, plan: AgentPlan): boolean => {
      if (!activeProvider || !activeModel) return false;
      if (!hasControlRef.current) return false;
      if (pageTargetVerifyingRef.current) return false;
      if (splitHandoff.pending) return false;

      void dispatch(conversationId, async (_conversationId, pageTargetBinding) => {
        if (!hasControlRef.current) return;
        await agent.run(
          conversationId,
          '',
          activeProvider,
          activeModel.id,
          reasoningEffort,
          activeModel,
          plan,
          () => markPlanConsumed(plan.id),
          undefined,
          pageTargetBinding ?? undefined,
          { previous: { completedToolCalls: 0 }, approvedPlan: plan },
        );
      });
      return true;
    },
    [
      activeProvider,
      activeModel,
      reasoningEffort,
      agent,
      markPlanConsumed,
      dispatch,
      splitHandoff.pending,
    ],
  );

  const handlePlanChange = useCallback(
    (messageId: string, plan: AgentPlan) => {
      const isApproval = plan.status === 'approved' && !plan.consumedAt;
      const runningAtClick = agent.runningConversationId;
      void updatePlan(messageId, plan).then((owner) => {
        if (!isApproval || !owner) return;
        // 活动运行中的计划先由 setApprovedPlan 同步；运行结束（含模型恰好结束回合
        // 没有真正使用计划）后仍需自动续跑，不能提前把计划标成已消费。
        if (owner === runningAtClick || agent.status !== 'idle') {
          setPendingPlanContinuation({ conversationId: owner, plan });
          return;
        }
        if (!hasControlRef.current) return;
        runPlanContinuation(owner, plan);
      });
    },
    [updatePlan, agent.runningConversationId, agent.status, runPlanContinuation],
  );

  // 活动运行结束后补发计划续跑：等运行真正收尾、派发锁释放后再启动。
  useEffect(() => {
    const pending = pendingPlanContinuation;
    if (!pending) return;
    if (agent.status !== 'idle') return;
    if (!hasControlRef.current) return;
    if (pageTarget.verifying === true) return;
    if (splitHandoff.pending) return;
    if (dispatching || isDispatching()) return;
    setPendingPlanContinuation(null);
    runPlanContinuation(pending.conversationId, pending.plan);
  }, [
    pendingPlanContinuation,
    agent.status,
    pageTarget.verifying,
    splitHandoff.pending,
    dispatching,
    isDispatching,
    runPlanContinuation,
  ]);

  const promoteDraftTarget = pageTarget.promoteDraftTarget;
  const ensureConversation = useCallback((): Promise<string> => {
    if (conversations.activeId) return Promise.resolve(conversations.activeId);
    if (!creatingConversationRef.current) {
      creatingConversationRef.current = conversations
        .create()
        .then((id) => {
          // 首次发送会新建会话：这是用户操作，可更新本标签记录；
          // 首页暂存目标显式迁移到该新会话，避免被其他已有会话继承。
          reportWidgetConversation(id);
          promoteDraftTarget?.(id);
          return id;
        })
        .finally(() => {
          creatingConversationRef.current = null;
        });
    }
    return creatingConversationRef.current;
  }, [conversations, reportWidgetConversation, promoteDraftTarget]);

  const handleSend = useCallback(
    (text: string, tabs?: MentionableTab[]): boolean | Promise<boolean> => {
      if (!activeProvider || !activeModel) return false;
      if (!hasControlRef.current) return false;
      if (pageTarget.verifying === true) return false;
      if (splitHandoff.pending) return false;

      // 首次发送：先创建会话再派发。返回 Promise 让输入框等到受理成功才清空草稿，
      // 创建失败时保留草稿与 @ 选择；派发只使用创建出的会话 id，不读“当前目标”。
      if (!conversations.activeId) {
        if (agent.status !== 'idle') return false;
        const key = `${text}\u0000${(tabs ?? []).map((tab) => tab.id).join(',')}`;
        const inflight = firstSendRef.current;
        if (inflight?.key === key) return inflight.promise;

        const promise = ensureConversation()
          .then((id) => {
            // 创建会话期间可能已失权：保留草稿，不入队也不派发
            if (!hasControlRef.current) return false;
            if (isDispatching() || agent.status !== 'idle') {
              setPendingQueue((prev) => [...prev, { id: uid(), conversationId: id, text, tabs }]);
              return true;
            }
            return runMessage(id, text, tabs);
          })
          .catch((error) => {
            logger.warn('[Chat] 创建会话失败，保留草稿', error);
            return false;
          });
        firstSendRef.current = { key, promise };
        void promise.finally(() => {
          if (firstSendRef.current?.promise === promise) firstSendRef.current = null;
        });
        return promise;
      }

      // 回复进行中或运行前派发锁存：仅当查看的会话正是运行中的会话时入队；
      // 其他会话在执行期间不接收发送（避免消息跨会话）。
      if (agent.status !== 'idle' || dispatching || isDispatching()) {
        if (agent.status !== 'idle' && conversations.activeId !== agent.runningConversationId) {
          return false;
        }
        setPendingQueue((prev) => [
          ...prev,
          { id: uid(), conversationId: conversations.activeId!, text, tabs },
        ]);
        return true;
      }

      return runMessage(conversations.activeId, text, tabs);
    },
    [
      conversations,
      agent,
      activeProvider,
      activeModel,
      runMessage,
      dispatching,
      isDispatching,
      ensureConversation,
      splitHandoff.pending,
      pageTarget.verifying,
    ],
  );

  // 队列调度：队列严格归属其会话——只有用户回到目标会话且历史装载
  // 完成后才出队发送，绝不把排队消息发进其他会话；失权期间暂停保留队列。
  useEffect(() => {
    if (agent.status !== 'idle') {
      dequeueLockRef.current = false;
      return;
    }
    if (!hasControlRef.current) return;
    if (dispatching || isDispatching()) return;
    if (pageTargetVerifyingRef.current) return;
    if (pendingQueue.length === 0 || dequeueLockRef.current) return;

    const next = pendingQueue[0]!;
    if (next.conversationId !== conversations.activeId || messagesLoading) return;

    dequeueLockRef.current = true;
    setPendingQueue((prev) => prev.slice(1));
    runMessage(next.conversationId, next.text, next.tabs);
  }, [
    agent.status,
    hasControl,
    pendingQueue,
    conversations.activeId,
    messagesLoading,
    runMessage,
    dispatching,
    isDispatching,
    pageTarget.verifying,
  ]);

  const handleTestConnection = useCallback(
    (provider: ProviderConfig): Promise<ConnectionTestResult> =>
      testProviderConnection(
        provider,
        pickConnectionTestModelId(provider, activeProvider?.id, selectedModelId),
        { sessionId: conversations.activeId ?? undefined },
      ),
    [activeProvider?.id, selectedModelId, conversations.activeId],
  );

  const handleCloseOnboarding = useCallback(() => {
    setOnboardingRequest(null);
  }, []);

  const handleReopenWizard = useCallback(() => {
    const firstIncomplete = providers[0];
    const readiness = firstIncomplete ? getProviderReadiness(firstIncomplete) : null;
    const initialStep = readiness?.initialStep ?? undefined;

    setOnboardingRequest({
      provider: firstIncomplete,
      initialStep,
    });
  }, [providers]);

  const handleOnboardingSave = useCallback(
    async (p: ProviderConfig) => {
      const current = providersRef.current;
      const idx = current.findIndex((item) => item.id === p.id);
      const next = idx >= 0 ? current.map((item, i) => (i === idx ? p : item)) : [...current, p];
      try {
        await handleSaveProviders(next);
        setOnboardingRequest(null);
      } catch (error) {
        // 引导流程没有独立错误位：保持向导打开，让用户重试，不吞掉控制台诊断
        logger.warn('[ChatLayout] 保存 Provider 配置失败', error);
      }
    },
    [handleSaveProviders],
  );

  const handleNewConversation = useCallback(async () => {
    const id = await conversations.create();
    reportWidgetConversation(id);
    setDrawerOpen(false);
  }, [conversations, reportWidgetConversation]);

  const handleSelectConversation = useCallback(
    (id: string) => {
      conversations.select(id);
      reportWidgetConversation(id);
      setDrawerOpen(false);
    },
    [conversations, reportWidgetConversation],
  );

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      const wasActive = conversations.activeId === id;
      await conversations.remove(id);
      // 删除当前会话后本标签没有可恢复的会话，不按域名或最近会话猜一个
      if (wasActive) reportWidgetConversation(null);
    },
    [conversations, reportWidgetConversation],
  );

  /** 离开设置（切分类或返回会话）前统一处理待保存输入；失败则留在原处 */
  const canLeaveSettings = useCallback(async (): Promise<boolean> => {
    if (settingsLeaveBusyRef.current) return false;
    if (settingsProviderDraft) {
      setSettingsLeaveBlocked('providerDraft');
      return false;
    }
    settingsLeaveBusyRef.current = true;
    try {
      const ok = await settingsRegistry.flushAll();
      setSettingsLeaveBlocked(ok ? null : 'save');
      return ok;
    } finally {
      settingsLeaveBusyRef.current = false;
    }
  }, [settingsProviderDraft, settingsRegistry]);

  const handleOpenSettings = useCallback(() => {
    // 设置只替换左侧导航与中栏内容：不清空引导/聊天，不取消运行或审批。
    // 抽屉模式下保留当前抽屉，直接展示设置分类。
    setShowSettings(true);
    setSettingsTab(DEFAULT_SETTINGS_TAB);
    setSettingsLeaveBlocked(null);
  }, []);

  const handleSelectSettingsTab = useCallback(
    (nextTab: SettingsTabKey) => {
      if (nextTab === settingsTab) {
        if (navMode === 'drawer') setDrawerOpen(false);
        return;
      }
      void canLeaveSettings().then((ok) => {
        if (!ok) return;
        setSettingsTab(nextTab);
        if (navMode === 'drawer') setDrawerOpen(false);
      });
    },
    [canLeaveSettings, navMode, settingsTab],
  );

  const handleReturnToChat = useCallback(() => {
    void canLeaveSettings().then((ok) => {
      if (!ok) return;
      setShowSettings(false);
      setDrawerOpen(false);
      setSettingsLeaveBlocked(null);
    });
  }, [canLeaveSettings]);

  const expandWidget = widgetExpand.expand;
  const handleEmbeddedExpand = useCallback(async () => {
    // 设置页展开前复用 #445 离开校验：未保存/保存失败不静默丢弃。
    if (showSettings) {
      const canLeave = await canLeaveSettings();
      if (!canLeave) return;
    }
    const pendingInput: SplitPendingInput = {};
    const draft = readActiveConversationDraft();
    if (draft && draft.conversationId === conversations.activeId && draft.text) {
      pendingInput.homeDraft = { conversationId: draft.conversationId, text: draft.text };
    }
    if (pendingQueue.length > 0) {
      pendingInput.queue = pendingQueue.map((item) => ({
        id: item.id,
        conversationId: item.conversationId,
        text: item.text,
        ...(item.tabs ? { tabs: item.tabs } : {}),
      }));
    }
    const ok = await expandWidget(
      conversations.activeId,
      pendingInput.homeDraft || pendingInput.queue ? pendingInput : undefined,
    );
    // 只有分屏创建与会话/控制权交接都成功后才收起原浮窗视图。
    if (ok) onHandoffToMain();
  }, [
    canLeaveSettings,
    conversations.activeId,
    onHandoffToMain,
    pendingQueue,
    showSettings,
    expandWidget,
  ]);

  const handleReturnToWidget = useCallback(async () => {
    if (isEmbedded) return;
    if (showSettings) {
      const canLeave = await canLeaveSettings();
      if (!canLeave) return;
    }
    if (splitHandoff.canReturn) {
      await splitHandoff.returnToWidget();
      return;
    }
    if (splitView.canReturnToWidget) await splitView.returnToWidget();
  }, [canLeaveSettings, isEmbedded, showSettings, splitHandoff, splitView]);

  const handleSettingsProviderDraftChange = useCallback((hasDraft: boolean) => {
    setSettingsProviderDraft(hasDraft);
    if (!hasDraft) {
      setSettingsLeaveBlocked((current) => (current === 'providerDraft' ? null : current));
    }
  }, []);

  // 保存成功或放弃后清掉「未保存/写入失败阻止离开」提示；仍有未保存改动时保持提示
  useEffect(() => {
    return settingsRegistry.subscribe(() => {
      const snapshot = settingsRegistry.snapshot();
      if (!snapshot.dirty && snapshot.state !== 'error') {
        setSettingsLeaveBlocked((current) => (current === 'save' ? null : current));
      }
    });
  }, [settingsRegistry]);

  const isHome = messages.length === 0 && !messagesLoading && agent.status === 'idle';
  const lastAssistantText = lastAssistantTextOf(messages);
  const lastAssistantSensitivity = lastAssistantSensitivityOf(messages);
  const activeTitle = conversations.list.find((c) => c.id === conversations.activeId)?.title;
  const settingsCategoryTitle = t(`settings.tabs.${settingsTab}`);

  // ── 会话导出：顶栏菜单（Markdown / JSON）
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const handleExport = useCallback(
    async (format: 'markdown' | 'json') => {
      setExportMenuOpen(false);
      if (!conversations.activeId || !activeTitle) return;
      try {
        if (format === 'markdown') {
          await exportConversationMarkdown(conversations.activeId, activeTitle);
        } else {
          await exportConversationJson(conversations.activeId, activeTitle);
        }
      } catch (err) {
        logger.warn('[App] 会话导出失败', err);
      }
    },
    [conversations.activeId, activeTitle],
  );

  const contextLimit = activeModel?.limit?.context ?? agentSettings.contextWindowTokens ?? 128000;

  // 查看的会话不是正在运行的会话时，禁止发送（防止消息跨会话/并发运行）
  const isOtherConversationRunning =
    agent.status !== 'idle' && conversations.activeId !== agent.runningConversationId;

  // 当前会话最新的计划：只有待审阅（proposed/amended 且未消费）才提供定位入口
  const pendingReviewPlan = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const plan = messages[index]?.plan;
      if (!plan) continue;
      return (plan.status === 'proposed' || plan.status === 'amended') && !plan.consumedAt
        ? plan
        : null;
    }
    return null;
  }, [messages]);

  const statusLineModel = useMemo(() => {
    if (showSettings) return null;
    return resolveStatusLine({
      status: agent.status,
      isOtherConversationRunning,
      hasControl,
      hasConfirmRequest: confirmRequest !== null,
      hasDataGrantRequest: dataGrantRequest !== null,
      hasHandoverRequest: handoverRequest !== null,
      hasPendingReviewPlan: pendingReviewPlan !== null,
    });
  }, [
    showSettings,
    agent.status,
    isOtherConversationRunning,
    hasControl,
    confirmRequest,
    dataGrantRequest,
    handoverRequest,
    pendingReviewPlan,
  ]);

  const handleLocatePendingPlan = useCallback(() => {
    const planId = pendingReviewPlan?.id;
    const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-plan-id]'));
    const target = planId
      ? cards.find((card) => card.getAttribute('data-plan-id') === planId)
      : cards[cards.length - 1];
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [pendingReviewPlan]);

  const handleLocateHandover = useCallback(() => {
    const card = document.querySelector<HTMLElement>('[data-testid="handover-card"]');
    if (card) {
      card.scrollIntoView({ block: 'nearest' });
      return;
    }
    // 非操作端看不到接管卡：点击状态行显式接管，成功后卡片出现
    if (!hasControl) handleTakeControl();
  }, [hasControl, handleTakeControl]);

  const handleReturnToRunningConversation = useCallback(() => {
    const runningId = agent.runningConversationId;
    if (!runningId) return;
    handleSelectConversation(runningId);
  }, [agent.runningConversationId, handleSelectConversation]);

  const statusLine = statusLineModel ? (
    <AgentStatusLine
      model={statusLineModel}
      variant={isEmbedded ? 'embedded' : 'sidebar'}
      onLocatePlan={handleLocatePendingPlan}
      onLocateHandover={handleLocateHandover}
      onReturnToRunningConversation={handleReturnToRunningConversation}
    />
  ) : null;

  const inputProps = {
    onSend: handleSend,
    onAbort: agent.abort,
    disabled:
      !activeProvider ||
      isOtherConversationRunning ||
      splitHandoff.pending ||
      pageTarget.verifying === true,
    otherRunning: isOtherConversationRunning,
    canControl: hasControl,
    queuedCount: pendingQueue.filter((item) => item.conversationId === conversations.activeId)
      .length,
    isRunning: agent.status !== 'idle',
    providers: completeProviders,
    selectedProviderId: activeProvider?.id ?? '',
    selectedModelId,
    onSelectProviderModel: handleSelectProviderModel,
    reasoningEffort,
    onReasoningEffortChange: handleReasoningEffortChange,
    onOpenVoiceConversation: voiceConversationAvailable ? handleOpenVoiceConversation : undefined,
    onVoiceInputStart: handleVoiceInputStart,
    tokenUsage,
    contextWindowTokens: agentSettings.contextWindowTokens,
    asrSettings,
    availableTabs: mentionTabs.tabs,
    onMentionOpen: () => {
      void mentionTabs.refresh();
    },
  };

  const pageTargetBarProps = {
    currentPage: pageTarget.currentPage,
    target: pageTarget.target,
    verification: pageTarget.verification,
    runTarget: agent.runningConversationId === conversations.activeId ? agent.runPageTarget : null,
    isRunning: agent.status !== 'idle' && agent.runningConversationId === conversations.activeId,
    candidates: pageTarget.candidates,
    loading: pageTarget.loading,
    errorKey: pageTarget.errorKey,
    onRefresh: pageTarget.refresh,
    onSelectTab: (tabId: number) => {
      void pageTarget.selectTab(tabId);
    },
    onUseCurrentPage: () => {
      void pageTarget.useCurrentPage();
    },
    onLocate: () => {
      void pageTarget.locate();
    },
    onClear: pageTarget.clearTarget,
    // 当前展示页与定位入口统一放在聊天头部；内嵌形态沿用目标条自带上下文。
    showCurrentPage: isEmbedded,
    showLocate: isEmbedded,
  };

  const pageTargetSelectorProps = isEmbedded
    ? {
        currentPage: pageTarget.currentPage,
        target: pageTarget.target,
        verification: pageTarget.verification,
        verifying: pageTarget.verifying,
        runTarget:
          agent.runningConversationId === conversations.activeId ? agent.runPageTarget : null,
        isRunning:
          agent.status !== 'idle' && agent.runningConversationId === conversations.activeId,
        candidates: pageTarget.candidates,
        loading: pageTarget.loading,
        errorKey: pageTarget.errorKey,
        onRefresh: () => {
          void pageTarget.refresh();
        },
        onSelectTab: (tabId: number) => pageTarget.selectTab(tabId),
        onUseCurrentPage: () => pageTarget.useCurrentPage(),
        onLocate: () => pageTarget.locate(),
        onClear: pageTarget.clearTarget,
      }
    : undefined;

  const dialogHandoffBase = isEmbedded
    ? widgetExpand.canExpand
      ? {
          label: t('widget.expand'),
          hint: t('splitView.openHint'),
          busy: widgetExpand.busy,
          onClick: () => {
            void handleEmbeddedExpand();
          },
        }
      : undefined
    : splitHandoff.canReturn || splitView.canReturnToWidget
      ? {
          label: t('splitView.returnWidget'),
          hint: t('splitView.returnWidgetHint'),
          busy: splitHandoff.busy || splitView.returnBusy,
          onClick: () => {
            void handleReturnToWidget();
          },
        }
      : undefined;

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-full flex flex-col bg-canvas relative overflow-hidden">
        <div className="flex-1 min-h-0 flex relative">
          {showSettings ? (
            <SettingsNav
              mode={navMode}
              open={navMode === 'persistent' || drawerOpen}
              onClose={() => setDrawerOpen(false)}
              activeTab={settingsTab}
              onSelectTab={handleSelectSettingsTab}
              onReturn={handleReturnToChat}
            />
          ) : (
            <ConversationNav
              conversations={conversations.list.map((conversation) => ({
                ...conversation,
                status: conversationStatuses[conversation.id],
              }))}
              activeId={conversations.activeId}
              loading={conversations.loading}
              error={conversations.error}
              mode={navMode}
              open={drawerOpen}
              onClose={() => setDrawerOpen(false)}
              onSelect={handleSelectConversation}
              onNew={handleNewConversation}
              onRename={conversations.rename}
              onDelete={handleDeleteConversation}
              onOpenSettings={handleOpenSettings}
            />
          )}

          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            {/* 主界面展开能力当前固定禁用（#440）；后续由可信扩展通信提供，
                不从宿主页面可写的 host-info 消息推导。 */}
            <AppHeader
              isEmbedded={isEmbedded}
              onEmbeddedClose={handleEmbeddedClose}
              mode={showSettings ? 'settings' : 'chat'}
              readOnlyMode={readOnlyMode}
              yoloMode={agentSettings.yoloMode === true}
              settingsTitle={showSettings ? settingsCategoryTitle : null}
              settingsActions={
                showSettings ? (
                  <div className="flex min-w-0 max-w-[72%] justify-end">
                    <SettingsSaveIndicator registry={settingsRegistry} />
                  </div>
                ) : undefined
              }
              embeddedTitle={activeTitle ?? null}
              embeddedHostname={embeddedHost.hostname || null}
              embeddedCanExpand={widgetExpand.canExpand}
              onEmbeddedExpand={() => {
                void handleEmbeddedExpand();
              }}
              isHome={isHome}
              activeTitle={activeTitle ?? null}
              hasActiveConversation={!!conversations.activeId}
              loading={agent.status !== 'idle'}
              navMode={navMode}
              onOpenDrawer={() => setDrawerOpen(true)}
              exportMenuOpen={exportMenuOpen}
              setExportMenuOpen={setExportMenuOpen}
              onExport={handleExport}
              pageTargetProps={pageTargetBarProps}
              controlProps={{
                canTakeControl:
                  !hasControl &&
                  !splitHandoff.handoff &&
                  agent.status !== 'idle' &&
                  agent.runningConversationId === conversations.activeId,
                pending: takeControlPending,
                onTakeControl: handleTakeControl,
              }}
              splitViewProps={{
                capability: splitView.capability,
                // 已交接/交接中主界面不再允许创建第二个分屏配对
                canOpen:
                  splitView.canOpen &&
                  !splitHandoff.pending &&
                  !splitHandoff.handoff &&
                  !splitView.pair,
                canExit: splitView.canExit,
                busy: splitView.busy || splitHandoff.pending,
                onOpen: () => {
                  void splitView.open();
                },
                onExit: () => {
                  void splitView.exit();
                },
                canReturnToWidget:
                  !isEmbedded && (splitHandoff.canReturn || splitView.canReturnToWidget),
                returnBusy: splitHandoff.busy || splitView.returnBusy,
                onReturnToWidget: () => {
                  void handleReturnToWidget();
                },
              }}
              usage={{ used: tokenUsage.prompt, limit: contextLimit }}
              statusLine={statusLine}
            />

            {/*
              聊天区保持挂载：进入设置只叠加内容，不卸载消息流、输入框与滚动容器，
              因此草稿、阅读位置和正在运行的任务都不受切换影响。
            */}
            <div className="flex-1 min-h-0 relative flex flex-col">
              {splitNoticeKey && (
                <SplitViewNotice messageKey={splitNoticeKey} onDismiss={dismissSplitNotice} />
              )}

              <PageTaskPauseNotice pause={agent.pause} onContinue={() => agent.resumeTask()} />

              <div
                className="absolute inset-0 flex flex-col"
                inert={showSettings ? true : undefined}
                aria-hidden={showSettings ? true : undefined}
              >
                <HomeContent
                  onboardingRequest={onboardingRequest}
                  onOnboardingSave={handleOnboardingSave}
                  onCloseOnboarding={handleCloseOnboarding}
                  isHome={isHome}
                  inputProps={inputProps}
                  providersLoaded={providersLoaded}
                  completeProvidersCount={completeProviders.length}
                  onReopenWizard={handleReopenWizard}
                  activeProvider={activeProvider}
                  messagesLoading={messagesLoading}
                  messagesError={messagesError}
                  messages={messages}
                  conversationId={conversations.activeId}
                  readPosition={readPosition.position}
                  readPositionReady={readPosition.ready}
                  onReadPositionChange={readPosition.save}
                  onPlanChange={hasControl ? handlePlanChange : undefined}
                  onTabClassificationApply={hasControl ? applyTabClassification : undefined}
                  onTabClassificationDismiss={hasControl ? dismissTabClassification : undefined}
                  readOnlyMode={readOnlyMode}
                  workspace={workspace}
                  onCloseWorkspaceTabs={closeWorkspaceTabs}
                  onCollapseWorkspaceGroup={collapseWorkspaceGroup}
                  onOpenSource={openSource}
                  pageTargetProps={pageTargetBarProps}
                  pageTargetSelectorProps={pageTargetSelectorProps}
                  embedded={isEmbedded}
                />
                {/* 接管卡作为布局尾部区域预留空间，不遮挡输入区与中止按钮 */}
                {hasControl && handoverRequest && (
                  <div data-testid="handover-dock" className="shrink-0 px-3 pb-3 pt-1">
                    <HandoverCard
                      request={handoverRequest}
                      onComplete={() => resolveHandover('completed')}
                      onCancel={() => resolveHandover('cancelled')}
                      onFocusTab={(request) => {
                        void focusHandoverTab(request);
                      }}
                      handoffAction={
                        dialogHandoffBase
                          ? { ...dialogHandoffBase, testId: 'handover-handoff-action' }
                          : undefined
                      }
                    />
                  </div>
                )}
              </div>

              {showSettings && (
                <div className="absolute inset-0 z-10 flex flex-col bg-canvas">
                  <SettingsPanel
                    activeTab={settingsTab}
                    providers={providers}
                    agentSettings={agentSettings}
                    expertMode={expertMode}
                    onSaveProviders={handleSaveProviders}
                    onSaveAgentSettings={handleSaveAgentSettings}
                    onSaveExpertMode={handleSaveExpertMode}
                    onTestConnection={handleTestConnection}
                    registry={settingsRegistry}
                    leaveBlocked={settingsLeaveBlocked}
                    onProviderDraftChange={handleSettingsProviderDraftChange}
                    readOnlyMode={readOnlyMode}
                    onSaveReadOnlyMode={(next) => setReadOnlyMode(next)}
                    onNavigateSettingsTab={handleSelectSettingsTab}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        <VoiceModePanel
          open={showVoiceMode}
          onClose={() => setShowVoiceMode(false)}
          onTranscript={handleSend}
          assistantText={lastAssistantText}
          assistantSensitivity={lastAssistantSensitivity}
          agentStatus={agent.status}
        />

        {/* 待确认请求只对当前操作端展示可操作入口；非操作端显式接管后再结算 */}
        <ConfirmDialog
          request={hasControl ? confirmRequest : null}
          onConfirm={() => resolveConfirm('approve')}
          onCancel={() => resolveConfirm('deny')}
          onSiteDecision={(decision) => resolveConfirm(decision)}
          handoffAction={
            dialogHandoffBase
              ? { ...dialogHandoffBase, testId: 'confirm-handoff-action' }
              : undefined
          }
        />

        <DataGrantDialog
          request={hasControl ? dataGrantRequest : null}
          onConfirm={(scope) => resolveDataGrant(scope)}
          onCancel={() => resolveDataGrant('deny')}
          handoffAction={
            dialogHandoffBase
              ? { ...dialogHandoffBase, testId: 'data-grant-handoff-action' }
              : undefined
          }
        />
      </div>
    </MotionConfig>
  );
}

export default function App() {
  // 内嵌浮窗按标签记录恢复会话；嵌入模式由查询参数切换，不重建页面
  const params = new URLSearchParams(location.search);
  const isEmbedded = params.get('embedded') === '1';
  // 分屏主界面由交接参数认领会话；没有交接时仍沿用原生分屏入口的全局恢复。
  const isSplitMain = !isEmbedded && params.get('split') === '1';
  const handoffId = isSplitMain ? params.get('handoff') : null;
  const widgetSession = useEmbeddedWidgetSession(isEmbedded);
  // 展开交接成功后暂停旧浮窗视图：卸载聊天状态与运行连接，避免同时存在两个操作端。
  const [handedOffToMain, setHandedOffToMain] = useState(false);
  const handleHandedOffToMain = useCallback(() => setHandedOffToMain(true), []);
  if (handedOffToMain) {
    return <div data-testid="widget-handed-off-to-main" className="h-full" />;
  }
  return (
    <ErrorBoundary>
      <ChatProvider
        // bfcache 恢复后重建聊天状态，避免冻结前的消息/草稿覆盖较新记录
        key={widgetSession.restoreEpoch}
        restoreActiveConversation={!isEmbedded && handoffId === null}
      >
        <ChatLayout
          isEmbedded={isEmbedded}
          widgetSession={widgetSession}
          handoffId={handoffId}
          isSplitMain={isSplitMain}
          onHandoffToMain={handleHandedOffToMain}
        />
      </ChatProvider>
    </ErrorBoundary>
  );
}

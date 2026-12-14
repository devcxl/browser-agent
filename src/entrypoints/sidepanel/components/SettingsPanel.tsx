import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Contrast,
  Cpu,
  Database,
  GitBranch,
  Layers,
  Mic,
  Plus,
  Shield,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { ProviderConfig } from '@/shared/types';
import type { AgentSettings, ExpertModeSettings } from '../types';
import type { ConnectionTestFailureReason, ConnectionTestResult } from '@/provider/connection-test';
import { AnimatePresence, motion } from 'motion/react';
import { overlayBackdrop, overlayCard } from '../motion';
import { cn } from '../utils';
import { useI18n } from '../i18n/useI18n';
import { ProviderQuickSetup } from './ProviderQuickSetup';
import { FloatingButtonSection } from './FloatingButtonSection';
import { AppearanceSettingsSection } from './settings/AppearanceSettingsSection';
import { AgentSettingsSection } from './settings/AgentSettingsSection';
import { ExpertSettingsSection } from './settings/ExpertSettingsSection';
import { JevSettingsSection } from './settings/JevSettingsSection';
import { SkillsSettingsSection } from './settings/SkillsSettingsSection';
import { DataSettingsSection } from './settings/DataSettingsSection';
import { AsrSettingsSection } from './settings/AsrSettingsSection';
import { createSettingsSaveRegistry, SettingsSaveProvider } from './settings/auto-save';

type SettingsTabKey =
  | 'appearance'
  | 'floatingButton'
  | 'provider'
  | 'asr'
  | 'jev'
  | 'skills'
  | 'agent'
  | 'expert'
  | 'data';

const SETTINGS_GROUPS: ReadonlyArray<{
  groupKey: string;
  items: ReadonlyArray<{
    key: SettingsTabKey;
    Icon: React.ComponentType<{
      className?: string;
      strokeWidth?: number;
      'aria-hidden'?: boolean;
    }>;
  }>;
}> = [
  {
    groupKey: 'settings.groups.interface',
    items: [
      { key: 'appearance', Icon: Contrast },
      { key: 'floatingButton', Icon: CircleDot },
    ],
  },
  {
    groupKey: 'settings.groups.models',
    items: [
      { key: 'provider', Icon: Cpu },
      { key: 'asr', Icon: Mic },
      { key: 'jev', Icon: GitBranch },
      { key: 'skills', Icon: Layers },
    ],
  },
  {
    groupKey: 'settings.groups.agentSecurity',
    items: [
      { key: 'agent', Icon: SlidersHorizontal },
      { key: 'expert', Icon: Shield },
    ],
  },
  {
    groupKey: 'settings.groups.dataPrivacy',
    items: [{ key: 'data', Icon: Database }],
  },
];

/** 监听是否处于宽屏双栏断点（≥640px）；受限环境（如无 matchMedia 的 jsdom）回退宽屏双栏 */
function useIsWideSettings(): boolean {
  const [isWide, setIsWide] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(min-width: 640px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 640px)');
    setIsWide(mq.matches);
    const handler = (event: MediaQueryListEvent) => setIsWide(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    return undefined;
  }, []);

  return isWide;
}

/** 把失败原因转换为简明排查提示（不泄露上游报文、headers 或密钥） */
function getConnectionTestReasonMessage(
  reason: ConnectionTestFailureReason,
  t: (key: string) => string,
): string {
  switch (reason) {
    case 'missing-model':
      return t('settings.provider.testReasonMissingModel');
    case 'auth':
      return t('settings.provider.testReasonAuth');
    case 'timeout':
      return t('settings.provider.testReasonTimeout');
    case 'empty-response':
      return t('settings.provider.testReasonEmptyResponse');
    case 'request-failed':
      return t('settings.provider.testReasonRequestFailed');
    default:
      return t('settings.provider.testReasonRequestFailed');
  }
}

/** 判定 Provider 连接与模型关键配置（endpoint/api/apiKey/defaultModelId/models）是否发生变更 */
function hasProviderConnectionConfigChanged(a: ProviderConfig, b: ProviderConfig): boolean {
  if (a.endpoint !== b.endpoint || a.api !== b.api || a.apiKey !== b.apiKey) {
    return true;
  }
  if (a.defaultModelId !== b.defaultModelId) {
    return true;
  }
  const aKeys = Object.keys(a.models ?? {});
  const bKeys = Object.keys(b.models ?? {});
  if (aKeys.length !== bKeys.length) {
    return true;
  }
  return aKeys.some((k) => !(k in (b.models ?? {})));
}

interface Props {
  /** 面板开合由父级控制；卸载动画在内部 AnimatePresence 中完成 */
  open: boolean;
  providers: ProviderConfig[];
  agentSettings: AgentSettings;
  expertMode: ExpertModeSettings;
  onSaveProviders: (providers: ProviderConfig[]) => Promise<void> | void;
  onSaveAgentSettings: (s: AgentSettings) => Promise<void> | void;
  onSaveExpertMode: (e: ExpertModeSettings) => Promise<void> | void;
  onTestConnection: (provider: ProviderConfig) => Promise<ConnectionTestResult>;
  onClose: () => void;
  readOnlyMode?: boolean;
  onSaveReadOnlyMode?: (next: boolean) => Promise<void> | void;
}

/**
 * 响应式设置中心（4 组 9 项）：
 * - 窄屏（<640px，侧边栏 / 浮窗）：分组列表 + Push 二级详情页，避免横向 Tab 溢出。
 * - 宽屏（≥640px）：左侧 216px 分组导航 + 右侧配置详情双栏布局。
 */
export function SettingsPanel({
  open,
  providers,
  agentSettings,
  expertMode,
  onSaveProviders,
  onSaveAgentSettings,
  onSaveExpertMode,
  onTestConnection,
  onClose,
  readOnlyMode = false,
  onSaveReadOnlyMode = () => {},
}: Props) {
  const { t } = useI18n();
  const isWide = useIsWideSettings();
  const [tab, setTab] = useState<SettingsTabKey>('appearance');
  /** 窄屏模式是否处于二级详情页 */
  const [narrowInDetail, setNarrowInDetail] = useState(false);
  const [openSession, setOpenSession] = useState(0);
  const wasOpenRef = useRef(open);
  /** 离开分类前的待保存协调器；写入失败则停留在当前分类 */
  const [saveRegistry] = useState(() => createSettingsSaveRegistry());
  const [leaveBlocked, setLeaveBlocked] = useState<'save' | 'providerDraft' | null>(null);
  const providersRef = useRef(providers);
  providersRef.current = providers;

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setOpenSession((session) => session + 1);
      setNarrowInDetail(false);
      setLeaveBlocked(null);
    }
    wasOpenRef.current = open;
  }, [open]);

  // Provider
  const [editingProvider, setEditingProvider] = useState<ProviderConfig | null | undefined>(
    undefined,
  );

  const canLeave = async (): Promise<boolean> => {
    // 新建 Provider 向导仍是显式创建流程：先保存或关闭，避免静默丢失表单
    if (tab === 'provider' && editingProvider === null) {
      setLeaveBlocked('providerDraft');
      return false;
    }
    const ok = await saveRegistry.flushAll();
    setLeaveBlocked(ok ? null : 'save');
    return ok;
  };
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ConnectionTestResult>>({});
  const activeTestVersionsRef = useRef<Record<string, number>>({});
  const prevProvidersRef = useRef<ProviderConfig[]>(providers);

  useEffect(() => {
    const prevMap = new Map(prevProvidersRef.current.map((p) => [p.id, p]));
    prevProvidersRef.current = providers;

    setTestResults((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of Object.keys(next)) {
        const current = providers.find((p) => p.id === id);
        const previous = prevMap.get(id);
        if (!current) {
          delete next[id];
          changed = true;
        } else if (previous && hasProviderConnectionConfigChanged(previous, current)) {
          activeTestVersionsRef.current[id] = (activeTestVersionsRef.current[id] ?? 0) + 1;
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [providers]);

  const [providerSaveError, setProviderSaveError] = useState<string | null>(null);
  const [savingProvider, setSavingProvider] = useState(false);
  const [deletingProviderId, setDeletingProviderId] = useState<string | null>(null);

  const handleSaveProvider = async (provider: ProviderConfig) => {
    if (savingProvider) return;
    const current = providersRef.current;
    const exists = current.some((item) => item.id === provider.id);
    const nextProviders = exists
      ? current.map((item) => (item.id === provider.id ? provider : item))
      : [...current, provider];

    setProviderSaveError(null);
    setSavingProvider(true);
    try {
      await onSaveProviders(nextProviders);
      // 写入成功后才清掉本 provider 的旧测试结果并离开编辑态
      activeTestVersionsRef.current[provider.id] =
        (activeTestVersionsRef.current[provider.id] ?? 0) + 1;
      setTestResults((prev) => {
        if (!(provider.id in prev)) return prev;
        const next = { ...prev };
        delete next[provider.id];
        return next;
      });
      if (testingProviderId === provider.id) {
        setTestingProviderId(null);
      }
      setEditingProvider(undefined);
      setLeaveBlocked(null);
    } catch {
      setProviderSaveError(t('settings.save.failed'));
    } finally {
      setSavingProvider(false);
    }
  };

  /** 已有 Provider 的普通配置自动保存：只更新同一 id，不关闭编辑态 */
  const handleAutoSaveProvider = async (provider: ProviderConfig) => {
    const current = providersRef.current;
    if (!current.some((item) => item.id === provider.id)) {
      throw new Error('provider no longer exists');
    }
    const next = current.map((item) => (item.id === provider.id ? provider : item));
    // 先更新本地基准，连续自动保存都以最新列表组装，避免旧快照覆盖
    providersRef.current = next;
    await onSaveProviders(next);
  };

  const handleDeleteProvider = async (id: string) => {
    if (deletingProviderId) return;
    setProviderSaveError(null);
    setDeletingProviderId(id);
    try {
      await onSaveProviders(providersRef.current.filter((p) => p.id !== id));
      // 只有删除真正落盘后才清理该 provider 的连接测试状态
      activeTestVersionsRef.current[id] = (activeTestVersionsRef.current[id] ?? 0) + 1;
      setTestResults((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (testingProviderId === id) {
        setTestingProviderId(null);
      }
    } catch {
      setProviderSaveError(t('settings.save.failed'));
    } finally {
      setDeletingProviderId(null);
    }
  };

  const handleTestConnection = async (provider: ProviderConfig) => {
    const providerId = provider.id;
    const version = (activeTestVersionsRef.current[providerId] ?? 0) + 1;
    activeTestVersionsRef.current[providerId] = version;
    setTestingProviderId(providerId);

    try {
      const result = await onTestConnection(provider);
      if (activeTestVersionsRef.current[providerId] !== version) {
        return;
      }
      const current = prevProvidersRef.current.find((p) => p.id === providerId);
      if (!current || hasProviderConnectionConfigChanged(current, provider)) {
        return;
      }

      setTestResults((prev) => ({ ...prev, [providerId]: result }));
    } catch {
      if (activeTestVersionsRef.current[providerId] !== version) {
        return;
      }
      setTestResults((prev) => ({
        ...prev,
        [providerId]: { ok: false, reason: 'request-failed' },
      }));
    } finally {
      if (activeTestVersionsRef.current[providerId] === version) {
        setTestingProviderId(null);
      }
    }
  };

  const handleSelectTab = async (nextTab: SettingsTabKey) => {
    if (nextTab === tab && (isWide || narrowInDetail)) return;
    if (!(await canLeave())) return;
    setTab(nextTab);
    if (!isWide) {
      setNarrowInDetail(true);
    }
  };

  const handleBackToNav = async () => {
    if (!(await canLeave())) return;
    setNarrowInDetail(false);
  };

  const handleClose = async () => {
    if (!(await canLeave())) return;
    onClose();
  };

  const showNav = isWide || !narrowInDetail;
  const showDetail = isWide || narrowInDetail;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="settings-backdrop"
          data-testid="settings-panel"
          className="fixed inset-0 z-50 flex items-center justify-center sm:bg-black/45 sm:backdrop-blur-[2px]"
          variants={overlayBackdrop}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <motion.div
            key="settings-card"
            className="bg-canvas w-full h-full sm:w-[92vw] sm:max-w-[780px] sm:h-[86vh] sm:rounded-2xl sm:border sm:border-hairline-strong sm:shadow-2xl flex flex-col overflow-hidden"
            variants={overlayCard}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            {/* 顶栏 */}
            <div className="h-11 flex items-center justify-between px-3 sm:px-4 border-b border-hairline shrink-0">
              <div className="flex items-center gap-1 min-w-0">
                {!isWide && narrowInDetail && (
                  <button
                    type="button"
                    data-testid="settings-back-button"
                    onClick={() => void handleBackToNav()}
                    aria-label={t('settings.back')}
                    className="w-7 h-7 -ml-1 inline-flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors shrink-0"
                  >
                    <ChevronLeft className="w-4 h-4" strokeWidth={1.8} aria-hidden="true" />
                  </button>
                )}
                <h2 className="text-[13.5px] font-semibold text-ink tracking-[-0.01em] truncate">
                  {!isWide && narrowInDetail ? t(`settings.tabs.${tab}`) : t('settings.title')}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => void handleClose()}
                aria-label={t('common.close')}
                className="w-7 h-7 inline-flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors shrink-0"
              >
                <X className="w-4 h-4" strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>

            {/* 待保存失败时的离开提示 */}
            {leaveBlocked && (
              <p
                role="alert"
                data-testid="settings-leave-blocked"
                className="px-4 py-1.5 text-xs text-danger border-b border-hairline shrink-0"
              >
                {t(
                  leaveBlocked === 'providerDraft'
                    ? 'settings.provider.draftUnsaved'
                    : 'settings.save.leaveBlocked',
                )}
              </p>
            )}

            {/* 主体：窄屏 Push / 宽屏左右双栏 */}
            <SettingsSaveProvider registry={saveRegistry}>
              <div className="flex-1 flex min-h-0 overflow-hidden">
                {showNav && (
                  <nav
                    aria-label={t('settings.title')}
                    data-testid="settings-nav"
                    className={cn(
                      'overflow-y-auto p-3 space-y-4 shrink-0',
                      isWide ? 'w-[216px] border-r border-hairline bg-surface-card/40' : 'w-full',
                    )}
                  >
                    {SETTINGS_GROUPS.map((group) => (
                      <div key={group.groupKey}>
                        <div className="px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-mute">
                          {t(group.groupKey)}
                        </div>
                        <div
                          className={cn(
                            isWide
                              ? 'space-y-0.5'
                              : 'rounded-xl border border-hairline bg-surface-card divide-y divide-hairline overflow-hidden',
                          )}
                        >
                          {group.items.map(({ key, Icon }) => {
                            const isActive = isWide && tab === key;
                            return (
                              <button
                                key={key}
                                type="button"
                                data-testid={`settings-${key}-tab`}
                                aria-current={isActive ? 'page' : undefined}
                                onClick={() => void handleSelectTab(key)}
                                className={cn(
                                  'w-full flex items-center justify-between gap-2 text-left transition-colors',
                                  isWide
                                    ? 'px-2.5 py-1.5 rounded-lg text-xs font-medium'
                                    : 'px-3 py-2.5 text-[13px] font-medium',
                                  isActive
                                    ? 'bg-accent-soft text-ink'
                                    : 'text-body hover:bg-surface-soft hover:text-ink',
                                )}
                              >
                                <span className="flex items-center gap-2.5 min-w-0">
                                  <span
                                    className={cn(
                                      'inline-flex items-center justify-center rounded-md shrink-0',
                                      isWide
                                        ? 'w-5 h-5 text-mute'
                                        : 'w-6 h-6 bg-surface-soft text-body',
                                      isActive && 'text-primary',
                                    )}
                                    aria-hidden="true"
                                  >
                                    <Icon className="w-3.5 h-3.5" strokeWidth={1.75} aria-hidden />
                                  </span>
                                  <span className="truncate">{t(`settings.tabs.${key}`)}</span>
                                </span>
                                {!isWide && (
                                  <ChevronRight
                                    className="w-3.5 h-3.5 text-mute shrink-0"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </nav>
                )}

                {showDetail && (
                  <div
                    data-testid="settings-detail"
                    className="flex-1 overflow-y-auto px-4 py-4 min-w-0"
                  >
                    {tab === 'provider' &&
                      (editingProvider !== undefined ? (
                        <div className="space-y-2">
                          <ProviderQuickSetup
                            key={editingProvider?.id ?? 'new'}
                            provider={editingProvider ?? undefined}
                            onSave={(provider) => void handleSaveProvider(provider)}
                            onAutoSave={editingProvider ? handleAutoSaveProvider : undefined}
                            onClose={() => {
                              setEditingProvider(undefined);
                              setLeaveBlocked(null);
                            }}
                          />
                          {savingProvider && (
                            <p role="status" className="text-xs text-mute">
                              {t('settings.save.saving')}
                            </p>
                          )}
                          {providerSaveError && (
                            <p
                              role="alert"
                              data-testid="provider-save-status"
                              className="text-xs text-danger"
                            >
                              {providerSaveError}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {providerSaveError && (
                            <p
                              role="alert"
                              data-testid="provider-save-status"
                              className="text-xs text-danger"
                            >
                              {providerSaveError}
                            </p>
                          )}
                          {providers.map((provider) => {
                            const models = Object.values(provider.models ?? {});
                            const defaultModel = provider.models?.[provider.defaultModelId ?? ''];
                            const isTesting = testingProviderId === provider.id;
                            const result = testResults[provider.id];
                            return (
                              <div
                                key={provider.id}
                                className="bg-surface-card border border-hairline rounded-xl p-3 space-y-2"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold text-ink">
                                      {provider.name}
                                    </div>
                                    <div className="font-mono text-[11px] text-mute truncate mt-0.5">
                                      {provider.api ?? provider.endpoint}
                                    </div>
                                    <div className="text-[11px] text-mute mt-1">
                                      {t('settings.provider.defaultSummary', {
                                        model:
                                          defaultModel?.name ??
                                          t('settings.provider.notConfigured'),
                                        count: models.length,
                                      })}
                                    </div>
                                  </div>
                                  <div className="flex gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setEditingProvider(provider)}
                                      className="px-2.5 py-1 text-xs font-medium rounded-lg border border-hairline bg-surface-soft text-ink hover:border-hairline-strong transition-colors"
                                    >
                                      {t('settings.provider.manage')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleTestConnection(provider)}
                                      disabled={isTesting}
                                      aria-busy={isTesting ? 'true' : 'false'}
                                      data-testid={`test-provider-button-${provider.id}`}
                                      className="px-2.5 py-1 text-xs font-medium rounded-lg border border-hairline bg-surface-soft text-ink hover:border-hairline-strong transition-colors disabled:opacity-50"
                                    >
                                      {isTesting
                                        ? t('settings.provider.testing')
                                        : t('settings.provider.test')}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteProvider(provider.id)}
                                      disabled={deletingProviderId === provider.id}
                                      className="px-2.5 py-1 text-xs font-medium rounded-lg bg-danger/10 text-danger hover:bg-danger/20 transition-colors disabled:opacity-50"
                                    >
                                      {t('settings.provider.delete')}
                                    </button>
                                  </div>
                                </div>
                                {result && (
                                  <div
                                    data-testid={`connection-test-result-${provider.id}`}
                                    role={result.ok ? 'status' : 'alert'}
                                    aria-live={result.ok ? 'polite' : 'assertive'}
                                    className={
                                      result.ok ? 'text-xs text-success' : 'text-xs text-danger'
                                    }
                                  >
                                    {result.ok
                                      ? t('settings.provider.testSuccess')
                                      : `${t('settings.provider.testFailed')}: ${getConnectionTestReasonMessage(result.reason, t)}`}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          {providers.length === 0 && (
                            <p className="text-xs text-mute text-center py-4">
                              {t('settings.provider.noProviders')}
                            </p>
                          )}
                          <button
                            type="button"
                            data-testid="add-provider-button"
                            onClick={() => setEditingProvider(null)}
                            className="w-full py-2 text-xs rounded-xl border border-dashed border-primary/50 text-primary hover:border-primary hover:bg-accent-soft font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <Plus className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                            {t('settings.provider.add')}
                          </button>
                        </div>
                      ))}

                    {tab === 'agent' && (
                      <AgentSettingsSection
                        resetToken={openSession}
                        agentSettings={agentSettings}
                        onSaveAgentSettings={onSaveAgentSettings}
                        readOnlyMode={readOnlyMode}
                        onSaveReadOnlyMode={onSaveReadOnlyMode}
                      />
                    )}

                    {tab === 'expert' && (
                      <ExpertSettingsSection
                        expertMode={expertMode}
                        onSaveExpertMode={onSaveExpertMode}
                      />
                    )}

                    {tab === 'jev' && <JevSettingsSection />}

                    {tab === 'skills' && <SkillsSettingsSection />}

                    {tab === 'floatingButton' && <FloatingButtonSection />}

                    {tab === 'asr' && <AsrSettingsSection />}
                    {tab === 'data' && <DataSettingsSection />}

                    {tab === 'appearance' && <AppearanceSettingsSection />}
                  </div>
                )}
              </div>
            </SettingsSaveProvider>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

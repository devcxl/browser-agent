import React, { useEffect, useRef, useState } from 'react';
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
  onSaveProviders: (providers: ProviderConfig[]) => void;
  onSaveAgentSettings: (s: AgentSettings) => void;
  onSaveExpertMode: (e: ExpertModeSettings) => void;
  onTestConnection: (provider: ProviderConfig) => Promise<ConnectionTestResult>;
  onClose: () => void;
  readOnlyMode?: boolean;
  onSaveReadOnlyMode?: (next: boolean) => void;
}

/**
 * 设置面板外壳：负责 tab 切换、Provider 列表与连接测试。
 *
 * 各 tab 的状态与 IO 已拆到 `settings/` 子组件，避免单文件继续膨胀；
 * 外观、Agent、Expert、Jev、技能、数据各自独立挂载。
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
  const [tab, setTab] = useState<
    | 'appearance'
    | 'provider'
    | 'agent'
    | 'expert'
    | 'jev'
    | 'skills'
    | 'floatingButton'
    | 'asr'
    | 'data'
  >('appearance');
  const [openSession, setOpenSession] = useState(0);
  const wasOpenRef = useRef(open);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setOpenSession((session) => session + 1);
    }
    wasOpenRef.current = open;
  }, [open]);

  // Provider
  const [editingProvider, setEditingProvider] = useState<ProviderConfig | null | undefined>(
    undefined,
  );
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

  const handleSaveProvider = (provider: ProviderConfig) => {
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
    const exists = providers.some((item) => item.id === provider.id);
    onSaveProviders(
      exists
        ? providers.map((item) => (item.id === provider.id ? provider : item))
        : [...providers, provider],
    );
    setEditingProvider(undefined);
  };

  const handleDeleteProvider = (id: string) => {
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
    onSaveProviders(providers.filter((p) => p.id !== id));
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

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="settings-backdrop"
          data-testid="settings-panel"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          variants={overlayBackdrop}
          initial="hidden"
          animate="visible"
          exit="exit"
        >
          <motion.div
            key="settings-card"
            className="bg-canvas rounded-xl shadow-xl w-[90vw] max-w-[750px] h-[85vh] flex flex-col"
            variants={overlayCard}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-hairline shrink-0">
              <h2 className="text-base font-semibold text-ink">{t('settings.title')}</h2>
              <button
                type="button"
                onClick={onClose}
                className="text-mute hover:text-ink text-lg leading-none"
              >
                ✕
              </button>
            </div>

            <div className="flex border-b border-hairline px-5 shrink-0">
              {(
                [
                  'appearance',
                  'provider',
                  'agent',
                  'expert',
                  'jev',
                  'skills',
                  'floatingButton',
                  'asr',
                  'data',
                ] as const
              ).map((tabKey) => (
                <button
                  key={tabKey}
                  type="button"
                  data-testid={
                    tabKey === 'appearance'
                      ? 'settings-appearance-tab'
                      : tabKey === 'provider'
                        ? 'settings-provider-tab'
                        : undefined
                  }
                  onClick={() => setTab(tabKey)}
                  className={cn(
                    'px-3 py-2 text-sm font-medium border-b-2 transition-colors',
                    tab === tabKey
                      ? 'border-primary text-ink'
                      : 'border-transparent text-mute hover:text-ink',
                  )}
                >
                  {t(`settings.tabs.${tabKey}`)}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {tab === 'provider' &&
                (editingProvider !== undefined ? (
                  <ProviderQuickSetup
                    key={editingProvider?.id ?? 'new'}
                    provider={editingProvider ?? undefined}
                    onSave={handleSaveProvider}
                    onClose={() => setEditingProvider(undefined)}
                  />
                ) : (
                  <div className="space-y-3">
                    {providers.map((provider) => {
                      const models = Object.values(provider.models ?? {});
                      const defaultModel = provider.models?.[provider.defaultModelId ?? ''];
                      const isTesting = testingProviderId === provider.id;
                      const result = testResults[provider.id];
                      return (
                        <div
                          key={provider.id}
                          className="border border-hairline rounded-xl p-3 space-y-2"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-ink">{provider.name}</div>
                              <div className="text-xs text-mute truncate">
                                {provider.api ?? provider.endpoint}
                              </div>
                              <div className="text-xs text-mute mt-1">
                                Default: {defaultModel?.name ?? 'Not configured'} · {models.length}{' '}
                                model(s)
                              </div>
                            </div>
                            <div className="flex gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => setEditingProvider(provider)}
                                className="px-2 py-1 text-xs rounded-full border border-hairline text-mute hover:bg-surface-soft"
                              >
                                Manage
                              </button>
                              <button
                                type="button"
                                onClick={() => handleTestConnection(provider)}
                                disabled={isTesting}
                                aria-busy={isTesting ? 'true' : 'false'}
                                data-testid={`test-provider-button-${provider.id}`}
                                className="px-2 py-1 text-xs rounded-full border border-hairline text-mute hover:bg-surface-soft disabled:opacity-50"
                              >
                                {isTesting
                                  ? t('settings.provider.testing')
                                  : t('settings.provider.test')}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteProvider(provider.id)}
                                className="px-2 py-1 text-xs rounded-full border border-danger/30 text-danger hover:bg-red-50"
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
                              className={result.ok ? 'text-xs text-success' : 'text-xs text-danger'}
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
                      <p className="text-sm text-mute text-center py-4">
                        {t('settings.provider.noProviders')}
                      </p>
                    )}
                    <button
                      type="button"
                      data-testid="add-provider-button"
                      onClick={() => setEditingProvider(null)}
                      className="w-full py-2.5 text-sm rounded-xl border-2 border-dashed border-primary/40 text-primary hover:border-primary hover:bg-primary/5 font-medium"
                    >
                      + {t('settings.provider.add')}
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
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { ProviderConfig } from '@/shared/types';
import type { AgentSettings, ExpertModeSettings } from '../types';
import type { ConnectionTestFailureReason, ConnectionTestResult } from '@/provider/connection-test';
import { useI18n } from '../i18n/useI18n';
import { ProviderQuickSetup } from './ProviderQuickSetup';
import { FloatingButtonSection } from './FloatingButtonSection';
import { AppearanceSettingsSection } from './settings/AppearanceSettingsSection';
import { AgentSettingsSection } from './settings/AgentSettingsSection';
import { ExpertSettingsSection } from './settings/ExpertSettingsSection';
import { JevSettingsSection } from './settings/JevSettingsSection';
import { TabClassificationSettingsSection } from './settings/TabClassificationSettingsSection';
import { SkillsSettingsSection } from './settings/SkillsSettingsSection';
import { DataSettingsSection } from './settings/DataSettingsSection';
import { AsrSettingsSection } from './settings/AsrSettingsSection';
import { SettingsSaveProvider, type SettingsSaveRegistry } from './settings/manual-save';
import { getSettingsGroupForTab, type SettingsTabKey } from './settings/categories';

/** 离开设置被阻止的原因：普通写入失败 / 未完成的 Provider 新建表单 */
export type SettingsLeaveBlocked = 'save' | 'providerDraft' | null;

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
  /** 当前分类由上层导航控制；切换前已完成保存与校验 */
  activeTab: SettingsTabKey;
  providers: ProviderConfig[];
  agentSettings: AgentSettings;
  expertMode: ExpertModeSettings;
  onSaveProviders: (providers: ProviderConfig[]) => Promise<void> | void;
  onSaveAgentSettings: (s: AgentSettings) => Promise<void> | void;
  onSaveExpertMode: (e: ExpertModeSettings) => Promise<void> | void;
  onTestConnection: (provider: ProviderConfig) => Promise<ConnectionTestResult>;
  /** 当前分类的保存协调器：切分类或返回会话前由上层 flushAll */
  registry: SettingsSaveRegistry;
  leaveBlocked: SettingsLeaveBlocked;
  /** 未完成的新建 Provider 表单会阻止离开；状态交给上层统一处理 */
  onProviderDraftChange: (hasDraft: boolean) => void;
  readOnlyMode?: boolean;
  onSaveReadOnlyMode?: (next: boolean) => Promise<void> | void;
  /** 在设置分类之间跳转（例如从标签页分类前往 Jev 设置）；由上层统一执行离开校验 */
  onNavigateSettingsTab?: (tab: SettingsTabKey) => void;
}

/**
 * 设置内容区（4 组 9 项共用的中栏）：
 * - 分类标题、当前网页与定位入口由外层头部固定展示；
 * - 只渲染当前分类，内容独立滚动；
 * - 普通配置由分类 header 的保存按钮统一手动保存，未保存的改动会阻止离开当前分类。
 */
export function SettingsPanel({
  activeTab,
  providers,
  agentSettings,
  expertMode,
  onSaveProviders,
  onSaveAgentSettings,
  onSaveExpertMode,
  onTestConnection,
  registry,
  leaveBlocked,
  onProviderDraftChange,
  readOnlyMode = false,
  onSaveReadOnlyMode = () => {},
  onNavigateSettingsTab,
}: Props) {
  const { t } = useI18n();
  const activeGroup = getSettingsGroupForTab(activeTab);
  const providersRef = useRef(providers);
  providersRef.current = providers;

  // Provider
  const [editingProvider, setEditingProvider] = useState<ProviderConfig | null | undefined>(
    undefined,
  );
  /** 新建或编辑 Provider 的未保存表单不允许静默离开 */
  const [providerEditDirty, setProviderEditDirty] = useState(false);
  const hasProviderDraft =
    activeTab === 'provider' && (editingProvider === null || providerEditDirty);
  useEffect(() => {
    onProviderDraftChange(hasProviderDraft);
  }, [hasProviderDraft, onProviderDraftChange]);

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
      setProviderEditDirty(false);
      setEditingProvider(undefined);
    } catch {
      setProviderSaveError(t('settings.save.failed'));
    } finally {
      setSavingProvider(false);
    }
  };

  const handleCloseProviderEditor = () => {
    setProviderEditDirty(false);
    setEditingProvider(undefined);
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

  return (
    <div data-testid="settings-panel" className="flex-1 min-h-0 flex flex-col bg-canvas">
      {/* 待保存失败 / 未完成表单时的离开提示；固定在中栏顶部，不随内容滚动 */}
      {leaveBlocked && (
        <p
          role="alert"
          data-testid="settings-leave-blocked"
          className="shrink-0 px-4 py-1.5 text-xs text-danger border-b border-hairline"
        >
          {t(
            leaveBlocked === 'providerDraft'
              ? 'settings.provider.draftUnsaved'
              : 'settings.save.leaveBlocked',
          )}
        </p>
      )}

      <SettingsSaveProvider registry={registry}>
        <div data-testid="settings-detail" className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
          {/* 分组生效范围与手动保存说明（#577）：只补文案，不改变保存与运行逻辑 */}
          {activeGroup && (
            <div
              data-testid="settings-scope-hint"
              className="mb-3 space-y-1 rounded-lg border border-hairline bg-surface-soft px-3 py-2 text-xs leading-relaxed text-mute"
            >
              <p data-testid="settings-group-scope">{t(activeGroup.scopeKey)}</p>
              <p data-testid="settings-manual-save-hint">{t('settings.scope.manualSave')}</p>
            </div>
          )}
          {activeTab === 'provider' &&
            (editingProvider !== undefined ? (
              <div className="space-y-2">
                <ProviderQuickSetup
                  key={editingProvider?.id ?? 'new'}
                  provider={editingProvider ?? undefined}
                  onSave={(provider) => void handleSaveProvider(provider)}
                  onDirtyChange={setProviderEditDirty}
                  onClose={handleCloseProviderEditor}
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
                          <div className="text-xs font-semibold text-ink">{provider.name}</div>
                          <div className="font-mono text-[11px] text-mute truncate mt-0.5">
                            {provider.api ?? provider.endpoint}
                          </div>
                          <div className="text-[11px] text-mute mt-1">
                            {t('settings.provider.defaultSummary', {
                              model: defaultModel?.name ?? t('settings.provider.notConfigured'),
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

          {activeTab === 'agent' && (
            <AgentSettingsSection
              resetToken={0}
              agentSettings={agentSettings}
              onSaveAgentSettings={onSaveAgentSettings}
              readOnlyMode={readOnlyMode}
              onSaveReadOnlyMode={onSaveReadOnlyMode}
            />
          )}

          {activeTab === 'expert' && (
            <ExpertSettingsSection expertMode={expertMode} onSaveExpertMode={onSaveExpertMode} />
          )}

          {activeTab === 'jev' && <JevSettingsSection />}

          {activeTab === 'tabClassification' && (
            <TabClassificationSettingsSection
              onOpenJevSettings={() => onNavigateSettingsTab?.('jev')}
            />
          )}

          {activeTab === 'skills' && <SkillsSettingsSection />}

          {activeTab === 'floatingButton' && <FloatingButtonSection />}

          {activeTab === 'asr' && <AsrSettingsSection />}
          {activeTab === 'data' && <DataSettingsSection />}

          {activeTab === 'appearance' && <AppearanceSettingsSection />}
        </div>
      </SettingsSaveProvider>
    </div>
  );
}

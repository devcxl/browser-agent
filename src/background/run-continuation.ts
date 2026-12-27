/**
 * 后台续跑核验适配器（#449）。
 *
 * 每次核验都重新读取实时标签与当前权限配置（站点策略、只读模式、Expert、
 * Provider endpoint/模型有效性、浏览器已授予权限），不信任界面快照，也不复用
 * 旧页面快照；Provider 凭据只从本地配置读取，绝不写入运行记录。
 */

import type { IBrowserAdapter } from '@/adapters/types';
import {
  buildPermissionFingerprint,
  createPageTaskPauseInfo,
  evaluateRunContinuation,
  isProviderModelValid,
  type ContinuationDecision,
  type ContinuationLiveTab,
  type PageTaskPauseInfo,
  type RunContinuityCheckpoint,
} from '@/shared/run-continuity';
import type { AgentRunContinuationCandidate, AgentRunContinuationHooks } from './agent-run-host';
import { ConfigStore } from '@/shared/storage/config-store';
import { normalizeSitePolicy, evaluateSitePolicy } from '@/shared/site-policy';
import { resolveSiteFromUrl } from '@/shared/site';
import { isOperablePageUrl } from '@/shared/page-target';
import { getGrantedPermissions } from '@/shared/permissions';
import type {
  AgentSettings,
  ExpertModeSettings,
  ProviderConfig,
  SitePolicy,
  UserPreferences,
} from '@/shared/types';
import { logger } from '@/shared/logger';

export interface BackgroundContinuationDeps {
  adapter: { tabs: Pick<IBrowserAdapter['tabs'], 'get'> };
  getStore?: () => ConfigStore;
  getGrantedPermissions?: () => Promise<string[]>;
}

function asReasoningEffort(
  value: string | undefined,
): AgentRunContinuationCandidate['reasoningEffort'] {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'max'
    ? value
    : undefined;
}

function pauseFor(
  reason: PageTaskPauseInfo['reason'],
  checkpoint: RunContinuityCheckpoint | undefined,
  canResume: boolean,
): ContinuationDecision {
  return {
    action: 'pause',
    pause: createPageTaskPauseInfo(reason, checkpoint, canResume),
  };
}

export function createBackgroundContinuationHooks(
  deps: BackgroundContinuationDeps,
): AgentRunContinuationHooks {
  const store = () => (deps.getStore ?? ConfigStore.getInstance)();
  const readPermissions = deps.getGrantedPermissions ?? getGrantedPermissions;
  /**
   * 核验时读取的 Provider 配置版本缓存：resolveProvider 优先复用同一版本，
   * 避免两次读取之间配置变化导致核验与解析使用不同配置。
   */
  const verifiedProviders = new Map<
    string,
    { providers: ProviderConfig[] | null; providerId: string }
  >();
  const cacheKey = (conversationId: string, runId: string) => `${conversationId}:${runId}`;

  const verify: AgentRunContinuationHooks['verify'] = async ({ record, mode }) => {
    const checkpoint = record.continuity;
    if (record.pause && record.pause.canResume === false) {
      // 已持久化的不可恢复暂停原因（result-unknown/handover-pending 等）直接拒绝继续。
      return { action: 'pause', pause: record.pause };
    }
    if (record.status === 'waitingHandover') {
      return pauseFor('handover-pending', checkpoint, false);
    }
    if (record.status === 'waitingConfirmation') {
      // 原页面待确认操作已失效：不自动沿用旧确认，也不在缺少当前页/权限核验时直接恢复。
      return pauseFor('permission-required', checkpoint, false);
    }
    if (record.status === 'planReview') {
      // 计划审阅未完成时丢失：不能跳过计划审批直接恢复。
      return pauseFor('progress-unknown', checkpoint, false);
    }
    if (record.status === 'resultUnknown') {
      return pauseFor('result-unknown', checkpoint, false);
    }
    if (record.pendingSideEffect === 'write' || record.pendingSideEffect === 'destructive') {
      return pauseFor('result-unknown', checkpoint, false);
    }
    if (record.pendingSideEffect === 'navigation') {
      // 导航动作执行中丢失：自动核验不得重放导航；仅在手动继续时重新核验实时目标。
      if (mode === 'auto') {
        return pauseFor('progress-unknown', checkpoint, true);
      }
    }

    const origin = checkpoint?.originTab;
    let liveTab: ContinuationLiveTab;
    if (!origin) {
      liveTab = {
        exists: false,
        tabId: -1,
        status: 'missing',
      };
    } else {
      try {
        const tab = await deps.adapter.tabs.get(origin.tabId);
        if (typeof tab.id !== 'number' || tab.id !== origin.tabId) {
          liveTab = { exists: false, tabId: origin.tabId, status: 'missing' };
        } else if (tab.windowId !== origin.windowId) {
          liveTab = {
            exists: true,
            tabId: origin.tabId,
            windowId: tab.windowId,
            ...(tab.url ? { url: tab.url } : {}),
            status: 'moved',
          };
        } else if (!isOperablePageUrl(tab.url)) {
          liveTab = {
            exists: true,
            tabId: origin.tabId,
            windowId: tab.windowId,
            ...(tab.url ? { url: tab.url } : {}),
            ...(tab.title ? { title: tab.title } : {}),
            status: 'restricted',
          };
        } else {
          liveTab = {
            exists: true,
            tabId: origin.tabId,
            windowId: tab.windowId,
            url: tab.url!,
            ...(tab.title ? { title: tab.title } : {}),
            status: 'valid',
          };
        }
      } catch {
        liveTab = { exists: false, tabId: origin.tabId, status: 'missing' };
      }
    }

    const configStore = store();
    let preferences: UserPreferences | undefined;
    let rawSitePolicy: SitePolicy | undefined;
    let expertModeSettings: ExpertModeSettings | undefined;
    let agentSettings: AgentSettings | undefined;
    let providers: ProviderConfig[] | undefined;
    let grantedPermissions: string[];
    try {
      [
        preferences,
        rawSitePolicy,
        expertModeSettings,
        agentSettings,
        providers,
        grantedPermissions,
      ] = await Promise.all([
        configStore.get<UserPreferences>('preferences'),
        configStore.get<SitePolicy>('sitePolicy'),
        configStore.get<ExpertModeSettings>('expertModeSettings'),
        configStore.get<AgentSettings>('agentSettings'),
        configStore.get<ProviderConfig[]>('providers'),
        readPermissions(),
      ]);
    } catch (err) {
      // 权限/站点策略/配置读取失败时无法确认当前边界，必须保守暂停。
      logger.warn('[RunContinuation] 读取当前权限配置失败，保持暂停', err);
      return pauseFor('permission-required', checkpoint, false);
    }
    const sitePolicy = normalizeSitePolicy(rawSitePolicy);
    const provider = Array.isArray(providers)
      ? providers.find((item) => item.id === checkpoint?.providerId)
      : undefined;
    const modelAvailable = isProviderModelValid(provider, checkpoint?.model);
    verifiedProviders.set(cacheKey(record.conversationId, record.runId), {
      providers: Array.isArray(providers) ? providers : null,
      providerId: checkpoint?.providerId ?? '',
    });
    const yoloMode = agentSettings?.yoloMode === true;
    const fingerprintNow = buildPermissionFingerprint({
      readOnlyMode: preferences?.readOnlyMode === true,
      yoloMode,
      sitePolicy,
      expertModeEnabled: expertModeSettings?.enabled === true,
      expertSwitches: expertModeSettings?.switches ?? {},
      providerId: provider?.id ?? checkpoint?.providerId ?? '',
      providerIsLocal: provider?.isLocal === true,
      providerEndpoint: provider?.endpoint,
      modelAvailable,
      grantedPermissions,
      model: checkpoint?.model ?? '',
    });
    const site = liveTab.url ? resolveSiteFromUrl(liveTab.url) : undefined;
    const sitePolicyDecision = yoloMode
      ? 'allow'
      : liveTab.status === 'valid' && site
        ? evaluateSitePolicy({ policy: sitePolicy, site, sideEffect: 'none' }).decision
        : 'unknown';

    const decision = evaluateRunContinuation(
      {
        task: { conversationId: record.conversationId, runId: record.runId },
        record: {
          conversationId: record.conversationId,
          runId: record.runId,
          // 执行者丢失后处于中断态；原状态由上面的保守检查处理。
          status: 'interrupted',
          continuity: checkpoint,
        },
        activeExecutor: null,
        liveTab,
        nextStep: null,
        modelDrivenReadOnlyPolicy: true,
        readOnlyMode: preferences?.readOnlyMode === true,
        sitePolicyDecision,
        permissionFingerprintNow: fingerprintNow,
        handoverPending: false,
      },
      { mode },
    );

    if (
      decision.action === 'pause' &&
      record.pendingSideEffect === 'navigation' &&
      mode === 'manual'
    ) {
      // 手动继续也未能确认实时标签已到达预期目标：不能再给出可反复点击的继续入口。
      return {
        action: 'pause',
        pause: { ...decision.pause, canResume: false },
      };
    }
    return decision;
  };

  const resolveProvider: AgentRunContinuationHooks['resolveProvider'] = async ({
    record,
    target,
  }) => {
    const continuity = record.continuity;
    if (!continuity?.providerId || !continuity.model) return null;
    const key = cacheKey(record.conversationId, record.runId);
    const cached = verifiedProviders.get(key);
    verifiedProviders.delete(key);
    let providers: ProviderConfig[] | null;
    if (cached) {
      providers = cached.providers;
    } else {
      try {
        const result = await store().get<ProviderConfig[]>('providers');
        providers = Array.isArray(result) ? result : null;
      } catch {
        return null;
      }
    }
    if (!providers) return null;
    const provider = providers.find((item) => item.id === continuity.providerId);
    if (!provider) return null;
    if (!isProviderModelValid(provider, continuity.model)) return null;
    const modelConfig = provider.models![continuity.model]!;
    return {
      providerConfig: provider,
      model: continuity.model,
      reasoningEffort: asReasoningEffort(continuity.reasoningEffort),
      modelConfig,
      pageTarget: {
        windowId: target.windowId,
        tabId: target.tabId,
        url: target.url ?? target.displayUrl,
        ...(target.title ? { title: target.title } : {}),
        boundAt: Date.now(),
      },
    };
  };

  return { verify, resolveProvider };
}

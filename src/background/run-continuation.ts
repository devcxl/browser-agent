/**
 * 后台续跑核验适配器（#449）。
 *
 * 每次核验都重新读取实时标签与当前权限配置（站点策略、只读模式、Expert、
 * Provider 模型），不信任界面快照，也不复用旧页面快照；Provider 凭据只从
 * 本地配置读取，绝不写入运行记录。
 */

import type { IBrowserAdapter } from '@/adapters/types';
import {
  buildPermissionFingerprint,
  createPageTaskPauseInfo,
  evaluateRunContinuation,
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
import type {
  ExpertModeSettings,
  ProviderConfig,
  SitePolicy,
  UserPreferences,
} from '@/shared/types';

export interface BackgroundContinuationDeps {
  adapter: { tabs: Pick<IBrowserAdapter['tabs'], 'get'> };
  getStore?: () => ConfigStore;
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

  const verify: AgentRunContinuationHooks['verify'] = async ({ record, mode }) => {
    const checkpoint = record.continuity;
    if (record.status === 'waitingHandover') {
      return pauseFor('handover-pending', checkpoint, false);
    }
    if (record.status === 'waitingConfirmation' && mode === 'auto') {
      // 原页面待确认操作已失效，不能沿用旧确认自动续跑；手动继续时重新核验。
      return pauseFor('permission-required', checkpoint, true);
    }
    if (record.pendingSideEffect === 'navigation') {
      // 导航动作执行中丢失：结果未知，不得自动重放导航。
      return pauseFor('progress-unknown', checkpoint, true);
    }
    if (record.pendingSideEffect === 'write' || record.pendingSideEffect === 'destructive') {
      return pauseFor('result-unknown', checkpoint, false);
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
    const [preferences, rawSitePolicy, expertModeSettings, providers] = await Promise.all([
      configStore.get<UserPreferences>('preferences'),
      configStore.get<SitePolicy>('sitePolicy'),
      configStore.get<ExpertModeSettings>('expertModeSettings'),
      configStore.get<ProviderConfig[]>('providers'),
    ]);
    const sitePolicy = normalizeSitePolicy(rawSitePolicy);
    const provider = Array.isArray(providers)
      ? providers.find((item) => item.id === checkpoint?.providerId)
      : undefined;
    const fingerprintNow = buildPermissionFingerprint({
      readOnlyMode: preferences?.readOnlyMode === true,
      sitePolicy,
      expertModeEnabled: expertModeSettings?.enabled === true,
      expertSwitches: expertModeSettings?.switches ?? {},
      providerId: provider?.id ?? checkpoint?.providerId ?? '',
      providerIsLocal: provider?.isLocal === true,
      model: checkpoint?.model ?? '',
    });
    const site = liveTab.url ? resolveSiteFromUrl(liveTab.url) : undefined;
    const sitePolicyDecision =
      liveTab.status === 'valid' && site
        ? evaluateSitePolicy({ policy: sitePolicy, site, sideEffect: 'none' }).decision
        : 'unknown';

    const completed = checkpoint?.completedToolCalls ?? 0;
    const nextStep = {
      index: completed + 1,
      toolName: 'continuation_read_step',
      sideEffect: 'none' as const,
      usesSnapshotRef: false,
    };

    return evaluateRunContinuation(
      {
        task: { conversationId: record.conversationId, runId: record.runId },
        record: {
          conversationId: record.conversationId,
          runId: record.runId,
          // 执行者丢失后记录处于中断/未知态；原状态由上面的 handover/pending 检查处理。
          status: record.status === 'resultUnknown' ? 'resultUnknown' : 'interrupted',
          continuity: checkpoint,
        },
        activeExecutor: null,
        liveTab,
        nextStep,
        readOnlyMode: preferences?.readOnlyMode === true,
        sitePolicyDecision,
        permissionFingerprintNow: fingerprintNow,
        handoverPending: false,
      },
      { mode },
    );
  };

  const resolveProvider: AgentRunContinuationHooks['resolveProvider'] = async ({
    record,
    target,
  }) => {
    const continuity = record.continuity;
    if (!continuity?.providerId || !continuity.model) return null;
    const configStore = store();
    const providers = await configStore.get<ProviderConfig[]>('providers');
    if (!Array.isArray(providers)) return null;
    const provider = providers.find((item) => item.id === continuity.providerId);
    if (!provider) return null;
    const modelConfig = provider.models?.[continuity.model];
    return {
      providerConfig: provider,
      model: continuity.model,
      reasoningEffort: asReasoningEffort(continuity.reasoningEffort),
      ...(modelConfig ? { modelConfig } : {}),
      pageTarget: {
        windowId: target.windowId,
        tabId: target.tabId,
        url: target.url,
        ...(target.title ? { title: target.title } : {}),
        boundAt: Date.now(),
      },
    };
  };

  return { verify, resolveProvider };
}

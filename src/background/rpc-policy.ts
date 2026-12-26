import type { IBrowserAdapter } from '@/adapters/types';
import { ConfigStore } from '@/shared/storage';
import { getGrantedPermissions } from '@/shared/permissions';
import { resolveCookieSiteFromParams } from '@/shared/site';
import type { RiskLevel } from '@/shared/types/tool';
import type { ExpertModeSettings } from '@/shared/types/storage';

/** 站点绑定方式：审批票据必须与本次 RPC 实际目标站点一致。 */
export type RpcSiteTarget = 'cookie';

export interface RpcMethodPolicy {
  riskLevel: RiskLevel;
  /** 需要 Expert Mode */
  expertOnly?: boolean;
  /** 需要已授予的扩展权限 */
  permissions?: string[];
  /** 需要校验的目标参数 */
  target?: 'tab' | 'tabs' | 'window';
  /** siteScoped 高风险方法的站点绑定；后台只校验一致性，不实现站点策略规则 */
  siteTarget?: RpcSiteTarget;
}

/**
 * 后台方法风险表。
 *
 * 以「使用该方法的工具的最高风险」为准，避免后台拒绝正常的中低风险工具；
 * 未登记的方法默认拒绝（fail closed）。测试会校验所有注册方法都有条目。
 */
export const RPC_METHOD_POLICIES: Record<string, RpcMethodPolicy> = {
  // Tabs
  'tabs.query': { riskLevel: 'low' },
  'tabs.get': { riskLevel: 'low', target: 'tab' },
  'tabs.create': { riskLevel: 'low' },
  'tabs.update': { riskLevel: 'medium', target: 'tab' },
  'tabs.reload': { riskLevel: 'low', target: 'tab' },
  'tabs.remove': { riskLevel: 'high', target: 'tabs' },
  'tabs.move': { riskLevel: 'medium', target: 'tabs' },
  'tabs.group': { riskLevel: 'medium', target: 'tabs' },
  'tabs.ungroup': { riskLevel: 'medium', target: 'tabs' },

  // Windows
  'windows.getAll': { riskLevel: 'low' },
  'windows.get': { riskLevel: 'low', target: 'window' },
  'windows.getCurrent': { riskLevel: 'low' },
  'windows.getLastFocused': { riskLevel: 'low' },
  'windows.create': { riskLevel: 'high' },
  'windows.update': { riskLevel: 'low', target: 'window' },
  'windows.remove': { riskLevel: 'high', target: 'window' },

  // Tab groups
  'tabGroups.query': { riskLevel: 'low' },
  'tabGroups.update': { riskLevel: 'medium' },

  // History
  'history.search': { riskLevel: 'low' },
  'history.delete': { riskLevel: 'high' },
  'history.deleteAll': { riskLevel: 'critical', expertOnly: true },

  // Bookmarks
  'bookmarks.search': { riskLevel: 'low' },
  'bookmarks.create': { riskLevel: 'low' },
  'bookmarks.update': { riskLevel: 'medium' },
  'bookmarks.get': { riskLevel: 'low' },
  'bookmarks.move': { riskLevel: 'medium' },
  'bookmarks.delete': { riskLevel: 'high' },
  'bookmarks.getTree': { riskLevel: 'low' },

  // Downloads
  'downloads.search': { riskLevel: 'low' },
  'downloads.download': { riskLevel: 'high' },
  'downloads.erase': { riskLevel: 'high' },
  'downloads.open': { riskLevel: 'low' },
  'downloads.cancel': { riskLevel: 'low' },
  'downloads.pause': { riskLevel: 'low' },
  'downloads.resume': { riskLevel: 'low' },

  // Cookies
  'cookies.get': { riskLevel: 'critical', expertOnly: true, siteTarget: 'cookie' },
  'cookies.getAll': { riskLevel: 'critical', expertOnly: true, siteTarget: 'cookie' },
  'cookies.set': { riskLevel: 'critical', expertOnly: true, siteTarget: 'cookie' },
  'cookies.remove': { riskLevel: 'critical', expertOnly: true, siteTarget: 'cookie' },
  'cookies.getAllCookieStores': { riskLevel: 'critical', expertOnly: true },

  // Sessions
  'sessions.restore': { riskLevel: 'medium' },
  'sessions.list': { riskLevel: 'low' },

  // Storage
  'storage.local.get': { riskLevel: 'high' },
  'storage.local.set': { riskLevel: 'high' },
  'storage.local.remove': { riskLevel: 'high' },

  // 网页操作目标
  'target.registerWindow': { riskLevel: 'low' },
  'target.listCandidates': { riskLevel: 'low' },
  'target.verify': { riskLevel: 'low' },
  'target.verifyTabs': { riskLevel: 'low' },
  'target.focus': { riskLevel: 'low' },

  // 原生分屏：只改变窗口布局，目标由本连接的后台核验，不放宽任何页面权限。
  'split.capability': { riskLevel: 'low' },
  'split.open': { riskLevel: 'medium' },
  'split.exit': { riskLevel: 'medium' },
  'split.expandWidget': { riskLevel: 'medium' },
  'split.claimHandoff': { riskLevel: 'low' },
  'split.confirmHandoff': { riskLevel: 'low' },
  'split.syncSelection': { riskLevel: 'low' },
  'split.takePendingInput': { riskLevel: 'low' },
  'split.returnToWidget': { riskLevel: 'medium' },

  // Browser snapshot / Misc
  'browser.getState': { riskLevel: 'low' },
  'notifications.create': { riskLevel: 'low' },
  'capability.detect': { riskLevel: 'low' },
  'content.execute': { riskLevel: 'medium' },
  'asr.openaiClientSecret': { riskLevel: 'medium' },
  'tabs.captureScreenshot': { riskLevel: 'high' },
  'page.viewMarkdown': { riskLevel: 'low' },

  // Expert: management
  'management.getAll': {
    riskLevel: 'low',
    expertOnly: true,
    permissions: ['management'],
  },
  'management.get': {
    riskLevel: 'low',
    expertOnly: true,
    permissions: ['management'],
  },
  'management.setEnabled': {
    riskLevel: 'critical',
    expertOnly: true,
    permissions: ['management'],
  },

  // Expert: privacy
  'privacy.getNetworkSettings': { riskLevel: 'low', expertOnly: true },
  'privacy.setNetworkSetting': { riskLevel: 'high', expertOnly: true },

  // Expert: proxy
  'proxy.getSettings': { riskLevel: 'low', expertOnly: true },
  'proxy.setSettings': { riskLevel: 'critical', expertOnly: true },
  'proxy.clear': { riskLevel: 'high', expertOnly: true },

  // Expert: debugger
  'debugger.getTargets': {
    riskLevel: 'low',
    expertOnly: true,
    permissions: ['debugger'],
  },
  'debugger.attach': {
    riskLevel: 'critical',
    expertOnly: true,
    permissions: ['debugger'],
    target: 'tab',
  },
  'debugger.detach': { riskLevel: 'medium', expertOnly: true, permissions: ['debugger'] },

  // Expert: declarativeNetRequest
  'dnr.getDynamicRules': { riskLevel: 'low', expertOnly: true },
  'dnr.addDynamicRules': { riskLevel: 'critical', expertOnly: true },
  'dnr.removeDynamicRules': { riskLevel: 'high', expertOnly: true },

  // 审批票据本身：低风险，但仍受发送方校验
  'policy.approve': { riskLevel: 'low' },
};

const RISK_RANK: Record<RiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

const GRANT_TTL_MS = 60_000;
const MAX_SITE_KEY_LENGTH = 512;

interface ApprovalGrant {
  riskLevel: RiskLevel;
  targetIds: number[];
  /** 站点绑定键（eTLD+1 或精确 origin）；非 siteScoped 动作缺省 */
  siteKey?: string;
  expiresAt: number;
}

export interface RpcPolicyDecision {
  allowed: boolean;
  reason?: string;
}

function normalizeIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is number => typeof id === 'number' && Number.isFinite(id));
}

/** 站点键来自 sidepanel；无效值按未绑定处理，siteTarget 方法会因此 fail closed。 */
function normalizeSiteKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SITE_KEY_LENGTH) return undefined;
  return trimmed;
}

function targetsFromParams(
  target: RpcMethodPolicy['target'],
  params: Record<string, unknown> | undefined,
): number[] {
  if (!target || !params) return [];
  if (target === 'tab') {
    return typeof params.tabId === 'number' && Number.isFinite(params.tabId) ? [params.tabId] : [];
  }
  if (target === 'tabs') {
    return normalizeIds(params.tabIds);
  }
  return typeof params.windowId === 'number' && Number.isFinite(params.windowId)
    ? [params.windowId]
    : [];
}

function grantCoversTargets(grant: ApprovalGrant, targetIds: number[]): boolean {
  if (targetIds.length === 0) return true;
  if (grant.targetIds.length === 0) return false;
  return targetIds.every((id) => grant.targetIds.includes(id));
}

/** 后台 RPC 策略：发送方校验由端口处理器负责，这里负责方法授权、目标与审批票据。 */
export class RpcPolicy {
  private grants: ApprovalGrant[] = [];

  constructor(
    private readonly adapter: IBrowserAdapter,
    private readonly now: () => number = Date.now,
  ) {}

  listPolicies(): string[] {
    return Object.keys(RPC_METHOD_POLICIES);
  }

  missingMethods(methods: string[]): string[] {
    return methods.filter((method) => !(method in RPC_METHOD_POLICIES));
  }

  /** 用户确认后签发短期票据；票据绑定风险等级、目标 ID 与（可选）站点键。 */
  approve(params?: Record<string, unknown>): { success: true; expiresAt: number } {
    const riskLevel = params?.riskLevel;
    if (riskLevel !== 'high' && riskLevel !== 'critical') {
      throw new Error('审批票据风险等级无效');
    }
    const siteKey = normalizeSiteKey(params?.siteKey);
    const expiresAt = this.now() + GRANT_TTL_MS;
    this.grants = this.grants.filter((grant) => grant.expiresAt > this.now()).slice(-9);
    this.grants.push({
      riskLevel,
      targetIds: normalizeIds(params?.targetIds),
      ...(siteKey ? { siteKey } : {}),
      expiresAt,
    });
    return { success: true, expiresAt };
  }

  clear(): void {
    this.grants = [];
  }

  async check(method: string, params?: Record<string, unknown>): Promise<RpcPolicyDecision> {
    const policy = RPC_METHOD_POLICIES[method];
    if (!policy) {
      return { allowed: false, reason: `未登记的后台方法: ${method}` };
    }

    if (policy.expertOnly) {
      const settings =
        await ConfigStore.getInstance().get<ExpertModeSettings>('expertModeSettings');
      if (!settings?.enabled) {
        return { allowed: false, reason: `${method} 需要 Expert Mode` };
      }
    }

    if (policy.permissions?.length) {
      const granted = await getGrantedPermissions();
      const missing = policy.permissions.filter((permission) => !granted.includes(permission));
      if (missing.length > 0) {
        return { allowed: false, reason: `${method} 缺少权限: ${missing.join(', ')}` };
      }
    }

    if (policy.riskLevel === 'low' || policy.riskLevel === 'medium') {
      return { allowed: true };
    }

    const targetIds = targetsFromParams(policy.target, params);
    if (policy.target && targetIds.length === 0) {
      return { allowed: false, reason: `${method} 缺少目标` };
    }
    if (targetIds.length > 0 && !(await this.targetsExist(policy.target!, targetIds))) {
      return { allowed: false, reason: `${method} 目标不存在` };
    }

    const targetSiteKey =
      policy.siteTarget !== undefined
        ? await this.resolveTargetSiteKey(policy.siteTarget, params)
        : undefined;
    if (policy.siteTarget !== undefined && !targetSiteKey) {
      return { allowed: false, reason: `${method} 无法解析目标站点，审批票据无法校验` };
    }

    const grant = this.grants.find(
      (item) =>
        item.expiresAt > this.now() &&
        RISK_RANK[item.riskLevel] >= RISK_RANK[policy.riskLevel] &&
        grantCoversTargets(item, targetIds) &&
        (policy.siteTarget === undefined || item.siteKey === targetSiteKey),
    );
    if (!grant) {
      return {
        allowed: false,
        reason: targetSiteKey
          ? `${method} 需要与站点 ${targetSiteKey} 匹配的近期用户审批`
          : `${method} 需要近期用户审批`,
      };
    }

    return { allowed: true };
  }

  /** 解析本次 RPC 的实际目标站点；失败返回 undefined，由调用方 fail closed。 */
  private async resolveTargetSiteKey(
    target: RpcSiteTarget,
    params?: Record<string, unknown>,
  ): Promise<string | undefined> {
    switch (target) {
      case 'cookie':
        // 只接受参数里的 url/domain；无目标时 fail closed，绝不回退到活动标签页，
        // 否则一张绑定站点 A 的票据会放行全浏览器 Cookie 读取。
        return resolveCookieSiteFromParams(params)?.key;
      default:
        return undefined;
    }
  }

  private async targetsExist(
    target: NonNullable<RpcMethodPolicy['target']>,
    ids: number[],
  ): Promise<boolean> {
    try {
      if (target === 'window') {
        for (const id of ids) {
          if (!(await this.adapter.windows.get(id))) return false;
        }
        return true;
      }
      for (const id of ids) {
        if (!(await this.adapter.tabs.get(id))) return false;
      }
      return true;
    } catch {
      return false;
    }
  }
}

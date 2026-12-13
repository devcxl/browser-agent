import type {
  SitePolicy,
  SitePolicyAxis,
  SitePolicyDecision,
  SitePolicyEntry,
  SitePolicyVerdict,
} from './types/site-policy';
import { SITE_POLICY_DECISIONS } from './types/site-policy';
import { matchSensitiveHost, SENSITIVE_HOSTS_VERSION } from './sensitive-hosts';
import type { SiteContext } from './site';
import type { ToolSideEffect } from './types/tool';

/** 缺省站点策略：未知 http(s) 站点首次 ask；非 http(s) 站点 fail closed 为 block。 */
export const DEFAULT_SITE_POLICY: SitePolicy = { version: 1, sites: {} };

/** 防止异常存储把站点策略表膨胀成无界对象。 */
const MAX_SITES = 500;
const MAX_KEY_LENGTH = 512;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeDecision(value: unknown): SitePolicyDecision {
  return SITE_POLICY_DECISIONS.includes(value as SitePolicyDecision)
    ? (value as SitePolicyDecision)
    : 'ask';
}

/** 淘汰优先级：优先丢弃没有 block 的条目，block 记录尽量保留。 */
function evictionRank(entry: SitePolicyEntry): number {
  return (entry.read === 'block' ? 1 : 0) + (entry.act === 'block' ? 1 : 0);
}

function isSafeKey(key: string): boolean {
  return key.length > 0 && key.length <= MAX_KEY_LENGTH && !UNSAFE_KEYS.has(key);
}

/**
 * 归一化站点策略存储：丢弃非法条目，缺省两轴都按 ask。
 * 未识别字段与版本号不参与匹配（版本固定为 1）。
 */
export function normalizeSitePolicy(value: unknown): SitePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { version: 1, sites: {} };
  }

  const raw = value as Record<string, unknown>;
  const rawSites = raw.sites;
  if (!rawSites || typeof rawSites !== 'object' || Array.isArray(rawSites)) {
    return { version: 1, sites: {} };
  }

  const sites: Record<string, SitePolicyEntry> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(rawSites as Record<string, unknown>)) {
    if (!isSafeKey(key)) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const candidate = entry as Record<string, unknown>;
    sites[key] = {
      read: normalizeDecision(candidate.read),
      act: normalizeDecision(candidate.act),
      updatedAt:
        typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
          ? candidate.updatedAt
          : 0,
    };
    count++;
    if (count >= MAX_SITES) break;
  }
  return { version: 1, sites };
}

/** 读取单站点策略；没有显式保存时返回 undefined（由调用方套用默认值）。 */
export function getSitePolicyEntry(
  policy: SitePolicy | undefined,
  key: string | null | undefined,
): SitePolicyEntry | undefined {
  if (!policy || !key) return undefined;
  return policy.sites[key];
}

/**
 * 合并一条用户决定：只改指定轴，另一轴与旧记录保持不变。
 * 确认弹窗的「本站点始终允许 / 阻止」都写入同一条记录。
 */
export function setSitePolicyDecision(
  policy: SitePolicy,
  key: string,
  axis: SitePolicyAxis,
  decision: SitePolicyDecision,
  now = Date.now(),
): SitePolicy {
  if (!isSafeKey(key)) {
    throw new Error('站点策略键无效，无法保存');
  }
  const existing = policy.sites[key];
  const next: SitePolicyEntry = {
    read: existing?.read ?? 'ask',
    act: existing?.act ?? 'ask',
    updatedAt: now,
  };
  next[axis] = normalizeDecision(decision);

  const sites: Record<string, SitePolicyEntry> = { ...policy.sites, [key]: next };
  // 达到上限时淘汰最久未更新、且不含 block 的其他站点；block 记录尽量保留。
  const keys = Object.keys(sites);
  if (keys.length > MAX_SITES) {
    const victims = keys
      .filter((candidate) => candidate !== key)
      .sort((a, b) => {
        const rank = evictionRank(sites[a]!) - evictionRank(sites[b]!);
        if (rank !== 0) return rank;
        const age = sites[a]!.updatedAt - sites[b]!.updatedAt;
        return age !== 0 ? age : a.localeCompare(b);
      })
      .slice(0, keys.length - MAX_SITES);
    for (const victim of victims) delete sites[victim];
  }
  return { version: 1, sites };
}

/**
 * 站点策略判定：
 * - 命中用户策略：按对应轴取值（block > ask > allow 由用户显式选择保证）；
 * - 未命中且为 http(s)：默认 ask（首次询问后记住）；
 * - 未命中且非 http(s)：默认 block（file/chrome/about 等页面工具 fail closed）；
 * - 无站点上下文：ask，且无法提供 always-allow（key=null）；
 * - 命中敏感 host：只收紧不放宽——block 保留，其余一律至少 ask，且携带 sensitive 标记。
 */
/** 多目标站点判定的合并结果；block > ask > allow，任一目标无法解析按 ask 处理。 */
export interface MultiSitePolicyVerdict {
  decision: SitePolicyDecision;
  axis: SitePolicyAxis;
  /** 合并展示键：block/ask 取对应站点；全部 allow 或没有目标时为 null */
  key: string | null;
  host?: string;
  fromPolicy: boolean;
  sensitive: boolean;
  /** 每个目标各自的判定，顺序与输入一致 */
  verdicts: SitePolicyVerdict[];
  /** 至少一个目标站点无法解析（fail closed 为 ask） */
  hasUnresolved: boolean;
}

/**
 * 多目标站点判定：每个目标独立评估后合并。
 * 一个站点的 allow 不会覆盖另一个站点的 ask/block；计划授权是否生效由调用方按「覆盖全部目标」判断。
 */
export function evaluateSitePolicyForTargets(input: {
  policy?: SitePolicy;
  sites: Array<SiteContext | undefined>;
  sideEffect?: ToolSideEffect;
}): MultiSitePolicyVerdict {
  const axis: SitePolicyAxis = input.sideEffect === 'none' ? 'read' : 'act';
  // 空目标列表必须 fail closed 为 ask，而不是默认放行。
  const targets = input.sites.length > 0 ? input.sites : [undefined];
  const verdicts = targets.map((site) =>
    evaluateSitePolicy({ policy: input.policy, site, sideEffect: input.sideEffect }),
  );
  const hasUnresolved = targets.some((site) => !site);
  const block = verdicts.find((verdict) => verdict.decision === 'block');
  const ask = verdicts.find((verdict) => verdict.decision === 'ask');
  const decisive = block ?? ask;
  return {
    decision: block ? 'block' : ask ? 'ask' : 'allow',
    axis,
    key: decisive?.key ?? null,
    ...(decisive?.host ? { host: decisive.host } : {}),
    fromPolicy: verdicts.every((verdict) => verdict.fromPolicy),
    sensitive: verdicts.some((verdict) => verdict.sensitive === true),
    verdicts,
    hasUnresolved,
  };
}

export function evaluateSitePolicy(input: {
  policy?: SitePolicy;
  site?: SiteContext;
  sideEffect?: ToolSideEffect;
}): SitePolicyVerdict {
  const axis: SitePolicyAxis = input.sideEffect === 'none' ? 'read' : 'act';
  const site = input.site;
  if (!site) {
    return { key: null, axis, decision: 'ask', fromPolicy: false };
  }

  const entry = getSitePolicyEntry(input.policy, site.key);
  const scheme = site.scheme.toLowerCase();
  const isWeb = scheme === 'http' || scheme === 'https';
  const baseDecision: SitePolicyDecision = entry ? entry[axis] : isWeb ? 'ask' : 'block';
  const sensitiveRule = matchSensitiveHost(site.host);
  // 敏感覆盖只收紧：用户已 block 保持 block；allow 与默认 ask 都提升为 ask。
  const decision: SitePolicyDecision = sensitiveRule
    ? baseDecision === 'block'
      ? 'block'
      : 'ask'
    : baseDecision;

  return {
    key: site.key,
    host: site.host,
    axis,
    decision,
    fromPolicy: entry !== undefined,
    ...(sensitiveRule ? { sensitive: true, sensitiveHostsVersion: SENSITIVE_HOSTS_VERSION } : {}),
  };
}

/**
 * 站点策略是独立于「操作审批」「数据外发授权」「连接类型」的第四维：
 * 站点 allow 只表示站点层不拦截，不替代风险级确认与数据外发规则。
 */
export const SITE_POLICY_DECISIONS = ['allow', 'ask', 'block'] as const;

export type SitePolicyDecision = (typeof SITE_POLICY_DECISIONS)[number];

/** 读/操作两轴：sideEffect=none 归 read，其余归 act。 */
export const SITE_POLICY_AXES = ['read', 'act'] as const;

export type SitePolicyAxis = (typeof SITE_POLICY_AXES)[number];

/** 单站点策略；键为 eTLD+1（localhost/IP/非 http(s) 为精确 origin）。 */
export interface SitePolicyEntry {
  read: SitePolicyDecision;
  act: SitePolicyDecision;
  updatedAt: number;
}

export interface SitePolicy {
  version: 1;
  sites: Record<string, SitePolicyEntry>;
}

/** 一次站点判定的合成结果。 */
export interface SitePolicyVerdict {
  /** 策略键；无法解析目标站点时为 null（fail closed 为 ask） */
  key: string | null;
  host?: string;
  axis: SitePolicyAxis;
  decision: SitePolicyDecision;
  /** 是否命中用户保存的策略（false 表示默认值） */
  fromPolicy: boolean;
  /** 命中内置敏感 host 清单：两轴至少 ask，不提供始终允许 */
  sensitive?: boolean;
  /** 命中的敏感清单版本；未命中时缺省 */
  sensitiveHostsVersion?: number;
  /** 本次判定由已批准计划的 run 级站点授权放宽（不写回站点策略） */
  viaPlan?: boolean;
}

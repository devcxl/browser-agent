import type { AgentPlan } from './types/plan';
import type { SiteContext } from './site';

/** 只有未消费且状态为 approved 的计划才能产生任何授权。 */
export function isApprovedPlan(plan: AgentPlan | undefined | null): plan is AgentPlan {
  return (
    plan !== undefined &&
    plan !== null &&
    plan.status === 'approved' &&
    plan.consumedAt === undefined
  );
}

/** 计划是否覆盖某个工具。 */
export function planCoversTool(plan: AgentPlan | undefined | null, toolName: string): boolean {
  return isApprovedPlan(plan) && plan.allowedTools.includes(toolName);
}

/** 计划是否覆盖某个站点；支持 eTLD+1、host 与精确 origin 三种写法。 */
export function planCoversSite(
  plan: AgentPlan | undefined | null,
  site: SiteContext | undefined,
): boolean {
  if (!isApprovedPlan(plan)) return false;
  if (!site) return false;
  return plan.sites.some(
    (planned) => planned === site.key || planned === site.host || planned === site.origin,
  );
}

/** 多目标工具：计划必须覆盖全部目标站点（任一无法解析或未列出都不算覆盖）。 */
export function planCoversAllSites(
  plan: AgentPlan | undefined | null,
  sites: Array<SiteContext | undefined>,
): boolean {
  if (!isApprovedPlan(plan)) return false;
  if (sites.length === 0) return false;
  return sites.every((site) => site != null && planCoversSite(plan, site));
}

/** 返回计划未覆盖的第一个目标站点；全部覆盖或无法解析时返回 undefined 或对应项。 */
export function firstUncoveredSite(
  plan: AgentPlan | undefined | null,
  sites: Array<SiteContext | undefined>,
): SiteContext | undefined | null {
  if (!isApprovedPlan(plan)) return null;
  for (const site of sites) {
    if (!site || !planCoversSite(plan, site)) return site;
  }
  return undefined;
}

/** 计划是否覆盖某次动作（工具 + 站点）；非 siteScoped 工具只看工具。 */
export function planCoversAction(
  plan: AgentPlan | undefined | null,
  toolName: string,
  siteScoped: boolean,
  site: SiteContext | undefined,
): boolean {
  if (!planCoversTool(plan, toolName)) return false;
  return siteScoped ? planCoversSite(plan, site) : true;
}

import type { ToolDefinition, ToolResult } from '../registry/types';
import type { GuardrailCheck, GuardrailContext, IGuardrail } from '../shared/types/guardrail';
import type { SitePolicyVerdict } from '../shared/types/site-policy';
import type { IToolRegistry } from '../registry/types';
import { getRequiredPermissions } from '../shared/permissions';
import {
  firstUncoveredSite,
  isApprovedPlan,
  planCoversAction,
  planCoversAllSites,
  planCoversSite,
  planCoversTool,
} from '../shared/plan-policy';
import { evaluateSitePolicy, evaluateSitePolicyForTargets } from '../shared/site-policy';
import {
  evaluateDataEgress,
  filterCriticalFields,
  maxRiskLevel,
  normalizeRiskLevel,
  normalizeSensitivity,
} from '../shared/policy';

export class Guardrail implements IGuardrail {
  constructor(private toolRegistry: IToolRegistry) {}

  async check(
    toolName: string,
    params: Record<string, unknown>,
    context: GuardrailContext,
  ): Promise<GuardrailCheck> {
    let tool = this.toolRegistry.getTool(toolName);
    if (!tool) {
      return {
        allowed: false,
        riskLevel: 'critical',
        requiresPreflight: false,
        reason: `未知工具: ${toolName}`,
        dataSensitivity: 'critical',
      };
    }

    const baseRisk = normalizeRiskLevel(tool.riskLevel);
    const overrideRisk = tool.resolveRiskLevel ? tool.resolveRiskLevel(params) : undefined;
    const effectiveRisk = overrideRisk
      ? maxRiskLevel(baseRisk, normalizeRiskLevel(overrideRisk))
      : baseRisk;
    if (effectiveRisk !== baseRisk) {
      tool = { ...tool, riskLevel: effectiveRisk };
    }

    // 只读模式是最高优先级的工具闸门：即使选择器被绕过，非 none 工具也必须拒绝。
    if (context.readOnlyMode && tool.sideEffect !== 'none') {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: `只读模式不允许执行 ${toolName}：该工具会改变浏览器状态。请退出只读模式后重试。`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    // 跨站续跑只继续尚未执行的只读步骤：不自动重放导航/写入/破坏性动作。
    if (context.runReadOnly === true && tool.sideEffect !== 'none') {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: `任务只读续跑只允许执行只读步骤，已拒绝 ${toolName}。`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    // 计划只读执行是 run 级附加闸门：批准计划勾选只读后，变更类工具一律拒绝。
    if (
      isApprovedPlan(context.approvedPlan) &&
      context.approvedPlan.readOnly === true &&
      tool.sideEffect !== 'none'
    ) {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: `计划以只读方式批准，不允许执行 ${toolName}`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    // 接管被取消/超时后，本次运行不再执行变更动作：用户没有完成必要步骤，
    // 继续写/删可能作用在错误状态上。只读路径仍可继续，让模型收尾或换路径。
    if (context.handoverCancelled === true && tool.sideEffect !== 'none') {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: `接管未完成（已取消或超时），不允许继续执行变更类工具 ${toolName}。请停止或改用只读路径。`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    // 高风险 YOLO 模式：不做权限/审批/站点策略/计划/Expert/权限拦截。
    // 只读模式、只读续跑、计划只读与接管取消仍保持更高优先级。
    if (context.yoloMode === true) {
      return {
        allowed: true,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: 'YOLO 模式：已跳过权限与策略拦截',
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    // 站点策略是独立第四维：block 直接拒绝；ask 交由审批层询问，allow 只放行站点层。
    // 多目标工具（page_read_many）逐站点判定后合并：任一 block 拒绝，任一 ask 合并为一次确认。
    const multiSites = context.sites;
    let siteVerdicts: SitePolicyVerdict[] | undefined;
    let siteVerdict: SitePolicyVerdict | undefined;
    if (tool.siteScoped) {
      if (multiSites) {
        const merged = evaluateSitePolicyForTargets({
          policy: context.sitePolicy,
          sites: multiSites,
          sideEffect: tool.sideEffect,
        });
        siteVerdicts = merged.verdicts;
        // 计划对列出的站点逐个发放 run 级授权：只放宽非敏感 ask。
        // block 与未列出的 ask 保持不变，因此部分覆盖时仍会为未覆盖站点询问。
        if (isApprovedPlan(context.approvedPlan)) {
          siteVerdicts = siteVerdicts.map((verdict, index) => {
            const site = multiSites[index];
            return verdict.decision === 'ask' &&
              verdict.sensitive !== true &&
              site != null &&
              planCoversSite(context.approvedPlan, site)
              ? { ...verdict, decision: 'allow', viaPlan: true }
              : verdict;
          });
        }
        // 计划改写后重新合并，避免 sitePolicy 与 sitePolicies 结论不一致。
        const blockedVerdict = siteVerdicts.find((verdict) => verdict.decision === 'block');
        const askVerdict = siteVerdicts.find((verdict) => verdict.decision === 'ask');
        const decisiveVerdict = blockedVerdict ?? askVerdict;
        const mergedDecision = blockedVerdict ? 'block' : askVerdict ? 'ask' : 'allow';
        siteVerdict = {
          key: decisiveVerdict?.key ?? null,
          ...(decisiveVerdict?.host ? { host: decisiveVerdict.host } : {}),
          axis: merged.axis,
          decision: mergedDecision,
          fromPolicy: merged.fromPolicy,
          ...(mergedDecision === 'allow' && siteVerdicts.some((verdict) => verdict.viaPlan === true)
            ? { viaPlan: true }
            : {}),
          ...(merged.sensitive ? { sensitive: true } : {}),
        };
      } else {
        siteVerdict = evaluateSitePolicy({
          policy: context.sitePolicy,
          site: context.site,
          sideEffect: tool.sideEffect,
        });
      }
    }
    if (siteVerdict?.decision === 'block') {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: siteVerdict.key
          ? `站点 ${siteVerdict.key} 已被站点策略阻止`
          : '目标站点无法解析，站点策略已阻止该操作',
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
        sitePolicy: siteVerdict,
        ...(siteVerdicts ? { sitePolicies: siteVerdicts } : {}),
      };
    }
    // includeSnapshot 会把页面快照夹带进写动作结果：必须同时满足同站点的 read 轴允许，
    // 不能借 act=allow 绕过读取策略；ask/block 一律拒绝，由调用方关闭该开关或先授权读取。
    if (params.includeSnapshot === true) {
      const readTargets = multiSites ?? (tool.siteScoped ? [context.site] : []);
      const readVerdicts = readTargets.map((target) =>
        evaluateSitePolicy({ policy: context.sitePolicy, site: target, sideEffect: 'none' }),
      );
      const deniedRead = readVerdicts.find((verdict) => verdict.decision !== 'allow');
      if (deniedRead) {
        return {
          allowed: false,
          riskLevel: normalizeRiskLevel(tool.riskLevel),
          requiresPreflight: false,
          reason:
            deniedRead.decision === 'block'
              ? `站点 ${deniedRead.key ?? '（未知）'} 的读取策略为阻止，includeSnapshot 附带页面快照被拒绝`
              : `includeSnapshot 附带页面快照需要站点 ${deniedRead.key ?? '（未知）'} 显式允许读取（当前为询问）；请允许读取或关闭 includeSnapshot 后重试`,
          dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
          sitePolicy: deniedRead,
          ...(siteVerdicts ? { sitePolicies: siteVerdicts } : {}),
        };
      }
    }

    // 计划批准对列出站点发放 run 级授权；敏感站点与用户 block 不受影响。
    // 多目标工具已在上面逐站点处理，这里只覆盖单站点路径。
    if (
      !multiSites &&
      siteVerdict?.decision === 'ask' &&
      siteVerdict.sensitive !== true &&
      planCoversSite(context.approvedPlan, context.site)
    ) {
      siteVerdict = { ...siteVerdict, decision: 'allow', viaPlan: true };
    }

    // 运行前硬门槛：没有已批准计划时，首次 write/destructive 被拦截，要求先提交计划。
    if (
      !isApprovedPlan(context.approvedPlan) &&
      (tool.sideEffect === 'write' || tool.sideEffect === 'destructive')
    ) {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: `执行 ${toolName} 前需要先提交执行计划：请调用 task_propose_plan，等待用户批准后重试`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
        requiresPlan: true,
      };
    }

    if (tool.expertOnly && !context.expertModeEnabled) {
      return {
        allowed: false,
        riskLevel: 'critical',
        requiresPreflight: false,
        reason: `工具 ${toolName} 需要 Expert Mode`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    if (tool.expertOnly && tool.expertSwitch && !context.expertSwitches[tool.expertSwitch]) {
      return {
        allowed: false,
        riskLevel: 'critical',
        requiresPreflight: false,
        reason: `工具 ${toolName} 需要开启 Expert API: ${tool.expertSwitch}`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    const requiredPerms = getRequiredPermissions(tool.category);
    const missing = requiredPerms.filter((p) => !context.grantedPermissions.includes(p));
    if (missing.length > 0) {
      return {
        allowed: false,
        riskLevel: normalizeRiskLevel(tool.riskLevel),
        requiresPreflight: false,
        reason: `需要额外权限: ${missing.join(', ')}。请在扩展设置中启用对应权限以使用此工具`,
        dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      };
    }

    // 计划漂移：已批准计划之外的工具/站点变更动作暂停，要求修订计划。
    const plan = isApprovedPlan(context.approvedPlan) ? context.approvedPlan : null;
    if (plan && (tool.sideEffect === 'write' || tool.sideEffect === 'destructive')) {
      if (!planCoversTool(plan, tool.name)) {
        return {
          allowed: false,
          riskLevel: normalizeRiskLevel(tool.riskLevel),
          requiresPreflight: false,
          reason: `工具 ${toolName} 不在已批准计划内，请修订计划后重试`,
          dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
          planDrift: { type: 'tool', value: toolName },
        };
      }
      if (tool.siteScoped) {
        if (multiSites) {
          // 多目标变更动作必须由计划覆盖全部站点；未覆盖时指出第一个越界站点。
          if (!planCoversAllSites(plan, multiSites)) {
            const uncovered = firstUncoveredSite(plan, multiSites);
            return {
              allowed: false,
              riskLevel: normalizeRiskLevel(tool.riskLevel),
              requiresPreflight: false,
              reason: '目标站点不在已批准计划内，请修订计划后重试',
              dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
              planDrift: { type: 'site', value: uncovered?.key ?? 'unknown' },
            };
          }
        } else if (!planCoversSite(plan, context.site)) {
          return {
            allowed: false,
            riskLevel: normalizeRiskLevel(tool.riskLevel),
            requiresPreflight: false,
            reason: '目标站点不在已批准计划内，请修订计划后重试',
            dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
            planDrift: { type: 'site', value: context.site?.key ?? 'unknown' },
          };
        }
      }
    }

    const check = this.evaluateRisk(tool, context, siteVerdict);
    return siteVerdicts ? { ...check, sitePolicies: siteVerdicts } : check;
  }

  private evaluateRisk(
    tool: ToolDefinition,
    context: GuardrailContext,
    siteVerdict?: SitePolicyVerdict,
  ): GuardrailCheck {
    const riskLevel = normalizeRiskLevel(tool.riskLevel);
    const base: GuardrailCheck = {
      allowed: true,
      riskLevel,
      requiresPreflight: false,
      reason: '允许执行',
      dataSensitivity: normalizeSensitivity(tool.resultSensitivity),
      ...(siteVerdict ? { sitePolicy: siteVerdict } : {}),
    };
    // 可疑页面内容出现后，变更类工具强制确认；已批准计划内的 medium 动作除外。
    const planMediumExempt =
      riskLevel === 'medium' &&
      siteVerdict?.sensitive !== true &&
      siteVerdict?.decision !== 'block' &&
      planCoversAction(context.approvedPlan, tool.name, tool.siteScoped === true, context.site);
    const applySuspiciousConfirmation = (check: GuardrailCheck): GuardrailCheck =>
      !planMediumExempt &&
      context.suspiciousContentSeen === true &&
      (tool.sideEffect === 'write' || tool.sideEffect === 'destructive')
        ? {
            ...check,
            requiresConfirmation: true,
            reason:
              check.reason === '允许执行'
                ? '页面内容包含可疑指令，执行变更前需要确认'
                : `${check.reason}；页面内容包含可疑指令，执行变更前需要确认`,
          }
        : check;

    switch (riskLevel) {
      case 'low':
        return applySuspiciousConfirmation(base);
      case 'medium':
        base.reason = '中风险操作，记录日志';
        return applySuspiciousConfirmation(base);
      case 'high':
        base.requiresPreflight = true;
        base.reason = '高风险操作';
        return applySuspiciousConfirmation(base);
      case 'critical':
        if (!context.expertModeEnabled) {
          return { ...base, allowed: false, reason: 'Critical 操作需要 Expert Mode' };
        }
        if (tool.expertSwitch && !context.expertSwitches[tool.expertSwitch]) {
          return {
            ...base,
            allowed: false,
            reason: `Critical 操作需要开启 Expert API: ${tool.expertSwitch}`,
          };
        }
        base.requiresPreflight = true;
        base.reason = 'Critical 操作，需要 Expert Mode';
        return applySuspiciousConfirmation(base);
      default:
        // normalizeRiskLevel 已把未知值归为 critical；此分支仅作类型兜底。
        return { ...base, allowed: false, reason: '未知风险等级' };
    }
  }

  filterResultForRemote(
    tool: { resultSensitivity: ToolDefinition['resultSensitivity'] },
    result: ToolResult,
    context: GuardrailContext,
  ): ToolResult {
    if (!result.success || !result.data) return result;
    // YOLO 模式不做敏感数据外发拦截，也不剥离 critical 字段。
    if (context.yoloMode === true) return result;

    const sensitivity = normalizeSensitivity(tool.resultSensitivity);
    const decision = evaluateDataEgress({
      sensitivity,
      connection: { providerId: context.providerId, isLocal: context.isLocal },
      grants: context.sensitiveDataGrants,
    });
    if (!decision.allowed) {
      return {
        success: false,
        error: decision.reason,
        requiresDataGrant: decision.requiresGrant,
      };
    }

    // 本地连接原样返回；远程数据（含已授权敏感数据）始终剥离 critical 字段。
    if (context.isLocal) return result;
    return filterCriticalFields(result);
  }
}

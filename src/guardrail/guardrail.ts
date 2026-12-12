import type { ToolDefinition, ToolResult } from '../registry/types';
import type { GuardrailCheck, GuardrailContext, IGuardrail } from '../shared/types/guardrail';
import type { SitePolicyVerdict } from '../shared/types/site-policy';
import type { IToolRegistry } from '../registry/types';
import { getRequiredPermissions } from '../shared/permissions';
import { evaluateSitePolicy } from '../shared/site-policy';
import {
  evaluateDataEgress,
  filterCriticalFields,
  normalizeRiskLevel,
  normalizeSensitivity,
} from '../shared/policy';

export class Guardrail implements IGuardrail {
  constructor(private toolRegistry: IToolRegistry) {}

  async check(
    toolName: string,
    _params: Record<string, unknown>,
    context: GuardrailContext,
  ): Promise<GuardrailCheck> {
    const tool = this.toolRegistry.getTool(toolName);
    if (!tool) {
      return {
        allowed: false,
        riskLevel: 'critical',
        requiresPreflight: false,
        reason: `未知工具: ${toolName}`,
        dataSensitivity: 'critical',
      };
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

    // 站点策略是独立第四维：block 直接拒绝；ask 交由审批层询问，allow 只放行站点层。
    const siteVerdict = tool.siteScoped
      ? evaluateSitePolicy({
          policy: context.sitePolicy,
          site: context.site,
          sideEffect: tool.sideEffect,
        })
      : undefined;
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

    return this.evaluateRisk(tool, context, siteVerdict);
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
    // 可疑页面内容出现后，变更类工具强制确认；只覆盖 write/destructive，不影响 navigation。
    const applySuspiciousConfirmation = (check: GuardrailCheck): GuardrailCheck =>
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

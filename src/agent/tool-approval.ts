import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { SiteContext } from '@/shared/site';
import { normalizeRiskLevel, requiresUserConfirmation } from '@/shared/policy';
import type { OnRequestApproval, ToolApprovalRequest } from './tool-loop-types';

export type ToolApprovalDecision =
  { type: 'approved' } | { type: 'denied'; reason: string } | { type: 'user-approval' };

interface Deps {
  guardrail: IGuardrail;
  registry: IToolRegistry;
  getGuardrailContext: () => GuardrailContext;
  onRequestApproval?: OnRequestApproval;
  /** 与执行层共用同一套站点解析，确认弹窗展示的站点必须就是实际目标 */
  resolveSite?: (tool: ToolDefinition, params: Record<string, unknown>) => SiteContext | undefined;
  /** 审批前刷新运行上下文（站点策略撤销即时生效） */
  refreshContext?: () => Promise<void>;
}

/**
 * 统一审批：低/中风险直接执行；高风险与 critical 依据本地信任、Expert 与用户确认。
 * 站点策略 ask 与风险确认合并为同一次弹窗：用户选择站点级决定即视为批准本次操作。
 */
export function createToolApprovalHandler({
  guardrail,
  registry,
  getGuardrailContext,
  onRequestApproval,
  resolveSite,
  refreshContext,
}: Deps) {
  return async ({
    toolCall,
  }: {
    toolCall: { toolName: string; input: unknown };
  }): Promise<ToolApprovalDecision> => {
    await refreshContext?.();
    const params = toolCall.input as Record<string, unknown>;
    const baseContext = getGuardrailContext();
    const tool = registry.getTool(toolCall.toolName);
    const site = tool?.siteScoped ? resolveSite?.(tool, params) : undefined;
    const guardrailCtx = site ? { ...baseContext, site } : baseContext;

    const check = await guardrail.check(toolCall.toolName, params, guardrailCtx);

    if (!check.allowed) {
      return { type: 'denied', reason: check.reason };
    }

    const riskLevel = normalizeRiskLevel(check.riskLevel);
    const siteVerdict = check.sitePolicy;
    const needsSiteApproval = siteVerdict?.decision === 'ask';
    const needsRiskApproval = requiresUserConfirmation(riskLevel);
    if (!needsRiskApproval && !needsSiteApproval) {
      return { type: 'approved' };
    }

    if (riskLevel === 'critical' && !guardrailCtx.expertModeEnabled) {
      return { type: 'denied', reason: '需要 Expert Mode' };
    }

    if (!onRequestApproval) {
      return { type: 'user-approval' };
    }

    // preflight 只影响确认弹窗的「受影响对象」清单，失败不阻止确认流程。
    let affectedObjects: ToolApprovalRequest['affectedObjects'];
    if (check.requiresPreflight && tool?.preflight) {
      try {
        const preflightResult = await tool.preflight(params);
        affectedObjects = preflightResult.affectedObjects;
      } catch {
        // preflight 失败不阻止确认流程
      }
    }

    const request: ToolApprovalRequest = {
      toolName: toolCall.toolName,
      params,
      reason: check.reason,
      riskLevel,
      affectedObjects,
      ...(needsSiteApproval && siteVerdict
        ? {
            site: {
              key: siteVerdict.key,
              host: siteVerdict.host,
              axis: siteVerdict.axis,
              ...(siteVerdict.sensitive === true ? { sensitive: true } : {}),
            },
          }
        : {}),
    };
    const decision = await onRequestApproval(request);
    if (decision === 'approve' || decision === 'allow-once' || decision === 'allow-always') {
      return { type: 'approved' };
    }
    return {
      type: 'denied',
      reason:
        decision === 'block' && siteVerdict?.key
          ? `站点 ${siteVerdict.key} 已被用户阻止`
          : check.reason,
    };
  };
}

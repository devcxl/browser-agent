import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { IToolRegistry } from '@/registry/types';
import { normalizeRiskLevel, requiresUserConfirmation } from '@/shared/policy';
import type { OnRequestApproval } from './tool-loop-types';

export type ToolApprovalDecision =
  { type: 'approved' } | { type: 'denied'; reason: string } | { type: 'user-approval' };

interface Deps {
  guardrail: IGuardrail;
  registry: IToolRegistry;
  getGuardrailContext: () => GuardrailContext;
  onRequestApproval?: OnRequestApproval;
}

/** 统一审批：低/中风险直接执行；高风险与 critical 依据本地信任、Expert 与用户确认。 */
export function createToolApprovalHandler({
  guardrail,
  registry,
  getGuardrailContext,
  onRequestApproval,
}: Deps) {
  return async ({
    toolCall,
  }: {
    toolCall: { toolName: string; input: unknown };
  }): Promise<ToolApprovalDecision> => {
    const guardrailCtx = getGuardrailContext();

    const check = await guardrail.check(
      toolCall.toolName,
      toolCall.input as Record<string, unknown>,
      guardrailCtx,
    );

    if (!check.allowed) {
      return { type: 'denied', reason: check.reason };
    }

    const riskLevel = normalizeRiskLevel(check.riskLevel);
    if (!requiresUserConfirmation(riskLevel)) {
      return { type: 'approved' };
    }
    const confirmationRiskLevel: 'high' | 'critical' =
      riskLevel === 'critical' ? 'critical' : 'high';

    if (confirmationRiskLevel === 'critical' && !guardrailCtx.expertModeEnabled) {
      return { type: 'denied', reason: '需要 Expert Mode' };
    }

    if (!onRequestApproval) {
      return { type: 'user-approval' };
    }

    let affectedObjects;
    const tool = registry.getTool(toolCall.toolName);
    if (check.requiresPreflight && tool?.preflight) {
      try {
        const preflightResult = await tool.preflight(toolCall.input as Record<string, unknown>);
        affectedObjects = preflightResult.affectedObjects;
      } catch {
        // preflight 失败不阻止确认流程
      }
    }
    const decision = await onRequestApproval({
      toolName: toolCall.toolName,
      params: toolCall.input as Record<string, unknown>,
      reason: check.reason,
      riskLevel: confirmationRiskLevel,
      affectedObjects,
    });
    return decision === 'approve' ? { type: 'approved' } : { type: 'denied', reason: check.reason };
  };
}

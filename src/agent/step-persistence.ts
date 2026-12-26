import type { IConversationManager, StoredMessage } from '@/shared/types/conversation';
import type { ToolCallRecord } from '@/shared/types/agent';
import type { AgentPlan } from '@/shared/types/plan';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';
import {
  createTabClassificationPreview,
  extractTabClassificationPlan,
} from '@/shared/types/tab-classification';
import { TAB_CLASSIFY_TOOL_NAME } from '@/tools/tabgroups/tab-classify';
import type { RiskLevel, ToolResult } from '@/shared/types/tool';

/** StepResult 中本模块使用的字段：工具调用/结果，以及识别 tool-error 所需的 content */
export type StepToolData = {
  toolCalls?: Array<{
    toolCallId: string;
    toolName: string;
    input?: unknown;
  }>;
  toolResults?: Array<{ toolCallId: string; output?: unknown }>;
  content?: ReadonlyArray<{ type: string; toolCallId?: string; error?: unknown }>;
};

/**
 * 解析单个工具调用结果：
 * - 正常结果优先取 toolResults；
 * - 工具抛错时 AI SDK 不产出 toolResults，而是在 content 中给出 tool-error part，
 *   必须转成失败结果，绝不能伪造成功；
 * - 两者都不存在时返回 undefined：结果缺失是「未知」，不能伪造失败或成功。
 */
export function resolveToolResult(
  tc: { toolCallId: string; toolName: string },
  stepResult: StepToolData,
): ToolResult | undefined {
  const tr = stepResult.toolResults?.find((r) => r.toolCallId === tc.toolCallId);
  if (tr?.output !== undefined) {
    if (
      tr.output !== null &&
      typeof tr.output === 'object' &&
      'success' in (tr.output as Record<string, unknown>)
    ) {
      return tr.output as ToolResult;
    }
    return { success: true, data: tr.output };
  }
  // 以 part 存在为准：error 为空/假值仍代表工具执行失败，不能降级为未知。
  const errPart = stepResult.content?.find(
    (p) => p?.type === 'tool-error' && p?.toolCallId === tc.toolCallId,
  );
  if (errPart) {
    return { success: false, error: formatToolError(errPart.error) };
  }
  return undefined;
}

export function formatToolError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.trim() || '工具执行失败（未提供错误信息）';
}

/** 从 StepResult 中提取并记录工具调用；缺失结果时不写 result 字段 */
export function recordStepToolCalls(
  stepResult: StepToolData,
  toolCalls: ToolCallRecord[],
  onToolCall?: (record: ToolCallRecord) => void,
): void {
  const stepToolCalls = stepResult.toolCalls ?? [];
  for (const tc of stepToolCalls) {
    const result = resolveToolResult(tc, stepResult);
    const record: ToolCallRecord = {
      toolName: tc.toolName,
      params: (tc.input as Record<string, unknown>) ?? {},
      ...(result ? { result } : {}),
      riskLevel: 'low' as RiskLevel,
      confirmed: true,
      timestamp: Date.now(),
      toolCallId: tc.toolCallId,
    };
    toolCalls.push(record);
    onToolCall?.(record);
  }
}

/** 从 task_propose_plan 结果中读取已归一化的计划；其他工具/失败结果返回 undefined。 */
function planFromToolResult(result: ToolResult | undefined): AgentPlan | undefined {
  if (!result?.success) return undefined;
  const data = result.data as { plan?: AgentPlan } | undefined;
  const plan = data?.plan;
  return plan && typeof plan === 'object' && typeof plan.id === 'string' ? plan : undefined;
}

/**
 * 把同一工具步骤的调用行与（存在的）结果行作为一批原子写入，保持步骤内顺序。
 * 结果缺失时只写调用行——绝不伪造结果行。
 */
export async function persistStepMessages(
  conversationManager: IConversationManager,
  conversationId: string,
  stepResult: StepToolData,
): Promise<void> {
  const stepToolCalls = stepResult.toolCalls ?? [];
  if (stepToolCalls.length === 0) return;

  // 同一步骤的 assistant 行 ID 预先确定：每个结果行通过 parentMessageId
  // 指回它，避免重复 toolCallId 或同毫秒写入时靠时间戳猜归属。
  const assistantMessageId = crypto.randomUUID();
  const rows: StoredMessage[] = [
    {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      toolCalls: stepToolCalls.map((toolCall) => ({
        id: toolCall.toolCallId,
        name: toolCall.toolName,
        params: (toolCall.input as Record<string, unknown>) ?? {},
      })),
    },
  ];

  // 用户可能在计划行落库前就批准/修订，或整理预览已被宿主应用/取消：
  // 保留已写入的结算状态与结果，避免落库把状态覆盖回 proposed。
  let savedPlans: Map<string, AgentPlan> | undefined;
  let savedPreviews: Map<string, TabClassificationPreview> | undefined;
  if (
    stepToolCalls.some(
      (tc) => tc.toolName === TASK_PROPOSE_PLAN_TOOL_NAME || tc.toolName === TAB_CLASSIFY_TOOL_NAME,
    )
  ) {
    const conversation = await conversationManager.get(conversationId);
    const savedMessages = conversation?.messages ?? [];
    savedPlans = new Map(
      savedMessages
        .filter((message): message is StoredMessage & { plan: AgentPlan } => !!message.plan)
        .map((message) => [message.id, message.plan]),
    );
    savedPreviews = new Map(
      savedMessages
        .filter(
          (message): message is StoredMessage & { tabClassification: TabClassificationPreview } =>
            !!message.tabClassification,
        )
        .map((message) => [message.id, message.tabClassification]),
    );
  }

  for (const tc of stepToolCalls) {
    const result = resolveToolResult(tc, stepResult);
    if (!result) continue;
    const proposedPlan =
      tc.toolName === TASK_PROPOSE_PLAN_TOOL_NAME ? planFromToolResult(result) : undefined;
    const savedPlan = proposedPlan ? savedPlans?.get(proposedPlan.id) : undefined;
    const plan = savedPlan && savedPlan.status !== 'proposed' ? savedPlan : proposedPlan;

    const classificationPlan =
      tc.toolName === TAB_CLASSIFY_TOOL_NAME ? extractTabClassificationPlan(result) : undefined;
    const proposedPreview = classificationPlan
      ? createTabClassificationPreview(classificationPlan, tc.toolCallId)
      : undefined;
    const savedPreview = proposedPreview ? savedPreviews?.get(proposedPreview.id) : undefined;
    const preview =
      savedPreview && savedPreview.status !== 'proposed' ? savedPreview : proposedPreview;

    // 计划/预览只有一个权威来源（顶层字段）；content 只保留引用，避免两份状态互相矛盾
    const content = plan
      ? JSON.stringify({
          success: result.success,
          data: {
            planId: plan.id,
            goal: plan.goal,
            sites: plan.sites,
            allowedTools: plan.allowedTools,
            steps: plan.steps.map((step) => ({
              description: step.description,
              ...(step.tool ? { tool: step.tool } : {}),
              sideEffect: step.sideEffect,
            })),
          },
          ...(result.sensitivity ? { sensitivity: result.sensitivity } : {}),
        })
      : preview && classificationPlan
        ? JSON.stringify({
            success: result.success,
            data: {
              previewId: preview.id,
              windowId: classificationPlan.windowId,
              groupCount: classificationPlan.groups.length,
              unclassifiedCount: classificationPlan.unclassified.length,
              failedCount: classificationPlan.failed.length,
              skipped: classificationPlan.skipped,
            },
            ...(result.sensitivity ? { sensitivity: result.sensitivity } : {}),
          })
        : JSON.stringify(result);
    rows.push({
      // 计划/整理预览消息复用稳定 ID，便于 UI/状态更新按同一 ID 定位；其他结果用独立 UUID
      id: plan?.id ?? preview?.id ?? crypto.randomUUID(),
      role: 'tool',
      content,
      toolCallId: tc.toolCallId,
      parentMessageId: assistantMessageId,
      sensitivity: result.sensitivity,
      ...(plan ? { plan } : {}),
      ...(preview ? { tabClassification: preview } : {}),
    });
  }

  await conversationManager.addMessages(conversationId, rows);
}

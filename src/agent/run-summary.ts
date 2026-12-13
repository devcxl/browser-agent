import type { ToolCallRecord } from '@/shared/types/agent';
import type { RiskLevel, ToolSideEffect } from '@/shared/types/tool';
import { TASK_REQUEST_HANDOVER_TOOL_NAME } from '@/shared/types/handover';
import type {
  RunSummary,
  RunSummaryOutcome,
  RunSummaryTarget,
  RunSummaryTimelineEntry,
} from '@/shared/types/run-summary';

/** 目标标题/URL 的展示上限：只保留可辨识前缀，避免把长文本写入 metadata */
const MAX_TARGET_TITLE = 120;
const MAX_TARGET_URL = 300;

const CHANGE_SIDE_EFFECTS: ReadonlySet<ToolSideEffect> = new Set(['write', 'destructive']);

/** 摘要需要的工具静态信息：风险级与副作用级别 */
export interface ToolSummaryFacts {
  riskLevel: RiskLevel;
  sideEffect: ToolSideEffect;
}

export interface BuildRunSummaryInput {
  /** 模型步骤数 */
  steps: number;
  durationMs: number;
  outcome: RunSummaryOutcome;
  toolCalls: readonly ToolCallRecord[];
  tokenUsage?: { prompt: number; completion: number };
  /** 按工具名查询风险级/副作用；缺失时退回调用记录（不推断变更） */
  getToolFacts?: (toolName: string) => ToolSummaryFacts | undefined;
  /** 按 toolCallId 查询工具执行耗时；未计时返回 undefined */
  getDurationMs?: (toolCallId: string | undefined) => number | undefined;
  /** 解析低敏目标（title/url/tabId）；返回的额外字段一律丢弃 */
  getTarget?: (record: ToolCallRecord) => RunSummaryTarget | undefined;
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/**
 * 只保留允许展示的目标字段并做长度裁剪；空值直接丢弃。
 * 不复制 params/result.data，因此页面正文与参数原文不会进入摘要。
 */
function sanitizeTarget(raw: RunSummaryTarget | undefined): RunSummaryTarget | undefined {
  if (!raw) return undefined;
  const target: RunSummaryTarget = {};
  if (typeof raw.title === 'string' && raw.title.trim()) {
    target.title = clip(raw.title, MAX_TARGET_TITLE);
  }
  if (typeof raw.url === 'string' && raw.url.trim()) {
    target.url = clip(raw.url, MAX_TARGET_URL);
  }
  if (typeof raw.tabId === 'number' && Number.isFinite(raw.tabId)) {
    target.tabId = raw.tabId;
  }
  return Object.keys(target).length > 0 ? target : undefined;
}

function normalizeDuration(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

/**
 * 从现有运行记录派生轻量摘要（#405）。
 *
 * - 失败只统计真实失败结果；结果缺失按「未知」处理，既不算失败也不算变更；
 * - 变更只统计成功的 write/destructive 调用；
 * - 没有任何步骤且没有工具调用时返回 undefined（无运行数据不显示）。
 */
export function buildRunSummary(input: BuildRunSummaryInput): RunSummary | undefined {
  const { steps, toolCalls } = input;
  if (steps <= 0 && toolCalls.length === 0) return undefined;

  const timeline: RunSummaryTimelineEntry[] = [];
  let failures = 0;
  let changes = 0;
  let handovers = 0;

  for (const record of toolCalls) {
    const facts = input.getToolFacts?.(record.toolName);
    const status: RunSummaryTimelineEntry['status'] = record.result
      ? record.result.success
        ? 'success'
        : 'failure'
      : 'unknown';
    if (status === 'failure') failures += 1;
    if (status === 'success' && facts && CHANGE_SIDE_EFFECTS.has(facts.sideEffect)) {
      changes += 1;
    }
    if (record.toolName === TASK_REQUEST_HANDOVER_TOOL_NAME) handovers += 1;

    const durationMs = normalizeDuration(
      record.toolCallId ? input.getDurationMs?.(record.toolCallId) : undefined,
    );
    const target = sanitizeTarget(input.getTarget?.(record));

    timeline.push({
      toolName: record.toolName,
      riskLevel: facts?.riskLevel ?? record.riskLevel,
      status,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(record.result?.sensitivity ? { sensitivity: record.result.sensitivity } : {}),
      ...(target ? { target } : {}),
    });
  }

  return {
    steps,
    durationMs: normalizeDuration(input.durationMs) ?? 0,
    toolCalls: toolCalls.length,
    failures,
    changes,
    handovers,
    outcome: input.outcome,
    ...(input.tokenUsage ? { tokenUsage: { ...input.tokenUsage } } : {}),
    timeline,
  };
}

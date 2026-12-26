import type { ToolSideEffect } from './tool';
import { TOOL_SIDE_EFFECTS } from './tool';
import { resolveSiteFromUrl } from '../site';

export const PLAN_STATUSES = ['proposed', 'approved', 'rejected', 'amended'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** 常驻元工具：提交执行计划（不执行浏览器动作） */
export const TASK_PROPOSE_PLAN_TOOL_NAME = 'task_propose_plan';

/** 从 task_propose_plan 成功结果中读取已归一化的计划；其他工具/失败结果返回 undefined。 */
export function extractProposedPlan(
  result: { success?: boolean; data?: unknown } | undefined,
): AgentPlan | undefined {
  if (!result?.success) return undefined;
  const data = result.data as { plan?: AgentPlan } | undefined;
  const plan = data?.plan;
  return plan && typeof plan === 'object' && typeof plan.id === 'string' ? plan : undefined;
}

/** 计划契约上限：防止模型提交超长/无限计划。 */
export const PLAN_LIMITS = {
  maxSteps: 12,
  maxSites: 5,
  maxTools: 20,
  maxExpectedChanges: 10,
  maxRisks: 10,
  maxGoalLength: 500,
  maxDescriptionLength: 300,
  maxToolNameLength: 64,
  maxSiteLength: 255,
  maxEntryLength: 300,
} as const;

export interface AgentPlanStep {
  /** 人类可读步骤说明（纯文本） */
  description: string;
  /** 该步骤使用的工具名；allowedTools 中的每一项必须出现在至少一个步骤中 */
  tool?: string;
  /** 该步骤的最高副作用级别 */
  sideEffect: ToolSideEffect;
  /** 该步骤涉及的站点键（eTLD+1 或精确 origin） */
  sites?: string[];
}

/** 模型提交、用户审阅的执行计划；本身不授予任何工具或权限。 */
export interface AgentPlan {
  /** 计划 ID（由应用生成，用于持久化与状态更新） */
  id: string;
  goal: string;
  sites: string[];
  allowedTools: string[];
  steps: AgentPlanStep[];
  expectedChanges: string[];
  risks?: string[];
  status: PlanStatus;
  /** 用户选择的只读执行；计划卡上的开关，由后续运行上下文消费 */
  readOnly?: boolean;
  /** 已被某次运行消费的时间；消费后不再作为下一次运行的授权来源 */
  consumedAt?: number;
  createdAt: number;
}

export type PlanValidationResult = { ok: true; plan: AgentPlan } | { ok: false; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 计划站点归一化：小写、去尾斜杠；URL 形式取 eTLD+1/精确 origin。 */
function normalizePlanSite(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return resolveSiteFromUrl(trimmed)?.key;
  }
  return trimmed.replace(/\/+$/, '').replace(/^\.+/, '') || undefined;
}

function normalizeStringList(
  value: unknown,
  label: string,
  maxItems: number,
  maxLength: number,
  errors: string[],
  required = true,
  normalizeItem?: (item: string) => string | undefined,
): string[] {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value)) {
    errors.push(`${label} 必须是字符串数组`);
    return [];
  }
  if (value.length > maxItems) {
    errors.push(`${label} 最多 ${maxItems} 项`);
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      errors.push(`${label} 的每一项必须是非空字符串`);
      continue;
    }
    const normalized = normalizeItem ? normalizeItem(item) : item.trim();
    if (!normalized) {
      errors.push(`${label} 包含无法归一化的项: ${item}`);
      continue;
    }
    if (normalized.length > maxLength) {
      errors.push(`${label} 的单项长度不能超过 ${maxLength}`);
      continue;
    }
    if (!out.includes(normalized)) out.push(normalized);
  }
  return out;
}

/**
 * 校验并归一化模型提交的计划。
 * 结构错误返回可修正的 errors；id/status/createdAt 由应用生成，不接受模型覆盖。
 */
export function normalizeAgentPlan(
  value: unknown,
  now = Date.now(),
  id: string = crypto.randomUUID(),
): PlanValidationResult {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, errors: ['计划必须是对象'] };
  }

  const goal = typeof value.goal === 'string' ? value.goal.trim() : '';
  if (!goal) errors.push('goal 不能为空');
  if (goal.length > PLAN_LIMITS.maxGoalLength) {
    errors.push(`goal 长度不能超过 ${PLAN_LIMITS.maxGoalLength}`);
  }

  const sites = normalizeStringList(
    value.sites,
    'sites',
    PLAN_LIMITS.maxSites,
    PLAN_LIMITS.maxSiteLength,
    errors,
    true,
    normalizePlanSite,
  );
  const allowedTools = normalizeStringList(
    value.allowedTools,
    'allowedTools',
    PLAN_LIMITS.maxTools,
    PLAN_LIMITS.maxToolNameLength,
    errors,
  );
  const expectedChanges = normalizeStringList(
    value.expectedChanges,
    'expectedChanges',
    PLAN_LIMITS.maxExpectedChanges,
    PLAN_LIMITS.maxEntryLength,
    errors,
  );
  const risks = normalizeStringList(
    value.risks,
    'risks',
    PLAN_LIMITS.maxRisks,
    PLAN_LIMITS.maxEntryLength,
    errors,
    false,
  );

  const rawSteps = Array.isArray(value.steps) ? value.steps : [];
  if (rawSteps.length === 0) errors.push('steps 至少需要 1 步');
  if (rawSteps.length > PLAN_LIMITS.maxSteps) {
    errors.push(`steps 最多 ${PLAN_LIMITS.maxSteps} 步`);
  }
  const steps: AgentPlanStep[] = [];
  rawSteps.forEach((raw, index) => {
    if (!isRecord(raw)) {
      errors.push(`steps[${index}] 必须是对象`);
      return;
    }
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    if (!description) errors.push(`steps[${index}].description 不能为空`);
    if (description.length > PLAN_LIMITS.maxDescriptionLength) {
      errors.push(`steps[${index}].description 长度超限`);
    }
    const sideEffect = raw.sideEffect;
    if (!TOOL_SIDE_EFFECTS.includes(sideEffect as ToolSideEffect)) {
      errors.push(`steps[${index}].sideEffect 必须是 ${TOOL_SIDE_EFFECTS.join('/')}`);
    }
    let tool: string | undefined;
    if (raw.tool !== undefined) {
      if (typeof raw.tool !== 'string' || !raw.tool.trim()) {
        errors.push(`steps[${index}].tool 必须是非空字符串`);
      } else {
        tool = raw.tool.trim();
        if (tool.length > PLAN_LIMITS.maxToolNameLength) {
          errors.push(`steps[${index}].tool 长度超限`);
        }
      }
    }
    const stepSites =
      raw.sites === undefined
        ? undefined
        : normalizeStringList(
            raw.sites,
            `steps[${index}].sites`,
            PLAN_LIMITS.maxSites,
            PLAN_LIMITS.maxSiteLength,
            errors,
            true,
            normalizePlanSite,
          );
    steps.push({
      description,
      ...(tool ? { tool } : {}),
      sideEffect: TOOL_SIDE_EFFECTS.includes(sideEffect as ToolSideEffect)
        ? (sideEffect as ToolSideEffect)
        : 'destructive',
      ...(stepSites && stepSites.length > 0 ? { sites: stepSites } : {}),
    });
  });

  if (errors.length > 0) return { ok: false, errors };

  // allowedTools 必须来自用户可见的步骤，避免计划卡看不到的授权面
  const stepTools = new Set(
    steps.map((step) => step.tool).filter((tool): tool is string => !!tool),
  );
  const unknownTools = allowedTools.filter((tool) => !stepTools.has(tool));
  if (unknownTools.length > 0) {
    errors.push(
      `allowedTools 中的工具未出现在任何 steps[].tool 中: ${unknownTools.join(', ')}；请为对应步骤补充 tool 字段，或从 allowedTools 中移除这些工具`,
    );
  }
  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    plan: {
      id,
      goal,
      sites,
      allowedTools,
      steps,
      expectedChanges,
      ...(risks.length > 0 ? { risks } : {}),
      status: 'proposed',
      createdAt: now,
    },
  };
}

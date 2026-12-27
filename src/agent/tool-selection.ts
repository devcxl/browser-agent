import type { LanguageModel, ModelMessage } from 'ai';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { GuardrailContext } from '@/shared/types/guardrail';
import type { JevSettings } from '@/shared/types/storage';
import type { ToolCategory, ToolSideEffect } from '@/shared/types/tool';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';
import { TASK_REQUEST_HANDOVER_TOOL_NAME } from '@/shared/types/handover';
import { isApprovedPlan } from '@/shared/plan-policy';
import { getRequiredPermissions } from '@/shared/permissions';
import { isToolCategory } from '@/shared/tool-categories';
import { ToolClassifier } from './tool-classifier';
import { logger } from '@/shared/logger';

/** 常驻类别：高频操作不参与懒加载过滤，分类失效时仍有核心能力可用 */
const CORE_TOOL_CATEGORIES: readonly ToolCategory[] = ['tabs', 'windows', 'tabGroups', 'page'];

/** 常驻元工具：模型可按需请求额外工具类别 */
export const DISCOVERY_TOOL_NAME = 'tool_request_categories';

/** 始终保留的核心工具（不随类别匹配被过滤）：技能与 Code Mode 编排 */
const ALWAYS_ON_SKILL_TOOL_NAMES: ReadonlySet<string> = new Set(['skill', 'skill_run', 'code_run']);

/** 常驻元工具不改变浏览器状态；只读模式放行。 */
export const META_TOOL_SIDE_EFFECTS: Record<string, ToolSideEffect> = {
  [DISCOVERY_TOOL_NAME]: 'none',
  [TASK_PROPOSE_PLAN_TOOL_NAME]: 'none',
  [TASK_REQUEST_HANDOVER_TOOL_NAME]: 'none',
};

/** 始终暴露给模型的元工具（不参与类别匹配），以元数据表为唯一来源。 */
const ALWAYS_ON_META_TOOLS = Object.keys(META_TOOL_SIDE_EFFECTS);

/**
 * 元工具不是注册表工具，Guardrail 无法按名称查定义；
 * 它们本身不执行浏览器动作，审批层据此直接放行（不构成对任何真实动作的批准）。
 */
export const ALWAYS_ON_META_TOOL_NAMES: ReadonlySet<string> = new Set(ALWAYS_ON_META_TOOLS);

export interface CategoryRequestResult {
  success: boolean;
  data: {
    accepted: ToolCategory[];
    addedTools: string[];
    rejected: Array<{ category: string; reason: string }>;
    activeToolCount: number;
  };
}

export interface ToolSelectorDeps {
  registry: IToolRegistry;
  classifier: ToolClassifier;
  getGuardrailContext: () => GuardrailContext;
  getJevSettings: () => JevSettings;
  getAbortSignal: () => AbortSignal | undefined;
}

/**
 * 工具路由：第 0 步分类命中类别 + 常驻核心类别；后续步骤继承同一子集。
 * 模型可通过 tool_request_categories 在已授权范围内按需追加类别。
 * 分类失败时降级到「当前浏览器可用工具」，绝不回退到全部工具。
 */
export class ToolSelector {
  private lastActiveTools?: string[];

  constructor(private deps: ToolSelectorDeps) {}

  reset(): void {
    this.lastActiveTools = undefined;
  }

  async classifyAndFilter(
    messages: ModelMessage[],
    stepNumber: number,
    model: LanguageModel,
  ): Promise<{ activeTools?: string[] }> {
    // 后续步骤沿用已确定的子集；返回 {} 会让 SDK 回退到全部工具
    if (stepNumber !== 0) {
      return { activeTools: this.lastActiveTools ?? this.getAvailableToolNames() };
    }

    const lastUserMsg = [...messages]
      .reverse()
      .find(
        (m): m is { role: 'user'; content: string } =>
          m.role === 'user' && typeof m.content === 'string',
      );
    if (!lastUserMsg) {
      logger.debug('[ToolSelector] classify: 未找到用户消息');
      return this.fallbackToAvailableTools();
    }

    try {
      const jevSettings = this.deps.getJevSettings();
      const jevEnabled = jevSettings.enabled && jevSettings.apiKey.trim().length > 0;
      logger.debug('[ToolSelector] classify: 开始分类', { usingJev: jevEnabled });
      const categories = jevEnabled
        ? await this.deps.classifier.classify(lastUserMsg.content, model, {
            jevSettings,
            abortSignal: this.deps.getAbortSignal(),
          })
        : await this.deps.classifier.classify(lastUserMsg.content, model);
      logger.debug('[ToolSelector] classify: 返回 categories:', categories);

      if (categories.length === 0) {
        return this.fallbackToAvailableTools();
      }

      const baseTools = this.getBaseTools();
      // 常驻核心工具（skill/skill_run/code_run）不算“命中类别”：分类未命中任何类别或核心类别时，
      // 仍回退到全部可用工具，避免只剩常驻工具而丢失用户需要的工具域。
      const categoryMatched = baseTools.some(
        (t) => CORE_TOOL_CATEGORIES.includes(t.category) || categories.includes(t.category),
      );
      if (!categoryMatched) {
        return this.fallbackToAvailableTools();
      }
      const matchedTools = baseTools
        .filter(
          (t) =>
            CORE_TOOL_CATEGORIES.includes(t.category) ||
            ALWAYS_ON_SKILL_TOOL_NAMES.has(t.name) ||
            categories.includes(t.category),
        )
        .map((t) => t.name);
      const activeTools = [...matchedTools];
      for (const meta of ALWAYS_ON_META_TOOLS) {
        if (!activeTools.includes(meta)) activeTools.push(meta);
      }

      logger.debug('[ToolSelector] classify: 过滤结果', {
        totalTools: baseTools.length,
        matchedCategories: categories,
        coreCategories: CORE_TOOL_CATEGORIES,
        activeTools,
      });

      this.lastActiveTools = activeTools;
      return { activeTools };
    } catch (err) {
      logger.warn('[ToolSelector] classify: 分类失败, 降级到可用工具', {
        errorType: err instanceof Error ? err.name : typeof err,
      });
      return this.fallbackToAvailableTools();
    }
  }

  /** 当前浏览器可用的工具：Expert + 已授予权限 + 只读模式过滤。 */
  getBaseTools(): ToolDefinition[] {
    const ctx = this.deps.getGuardrailContext();
    const granted = new Set(ctx.grantedPermissions);
    return this.deps.registry.getAllTools().filter((t) => {
      const plan = ctx.approvedPlan;
      const planReadOnly = isApprovedPlan(plan) && plan.readOnly === true;
      if ((ctx.readOnlyMode || planReadOnly) && t.sideEffect !== 'none') return false;
      // YOLO 模式跳过 Expert 与权限过滤，暴露全部工具（只读/计划只读仍优先）。
      if (ctx.yoloMode === true) return true;
      if ((t.expertOnly || t.category === 'expert') && !ctx.expertModeEnabled) return false;
      return getRequiredPermissions(t.category).every((permission) => granted.has(permission));
    });
  }

  /**
   * 按需发现：只合并当前已授权且可用的类别。
   * 未知/未授权/Expert 类别返回原因，不扩大权限。
   */
  requestCategories(categories: unknown): CategoryRequestResult {
    const requested = Array.isArray(categories)
      ? categories.filter((category): category is string => typeof category === 'string')
      : [];
    const ctx = this.deps.getGuardrailContext();
    const baseTools = this.getBaseTools();
    const allTools = this.deps.registry.getAllTools();
    const current = new Set(this.lastActiveTools ?? this.getAvailableToolNames());
    const accepted: ToolCategory[] = [];
    const addedTools = new Set<string>();
    const rejected: Array<{ category: string; reason: string }> = [];
    const seen = new Set<string>();

    for (const raw of requested) {
      if (seen.has(raw)) continue;
      seen.add(raw);

      if (!isToolCategory(raw)) {
        rejected.push({ category: raw, reason: '未知类别' });
        continue;
      }

      const matchingBase = baseTools.filter((tool) => tool.category === raw);
      if (matchingBase.length > 0) {
        accepted.push(raw);
        for (const tool of matchingBase) {
          if (!current.has(tool.name)) addedTools.add(tool.name);
          current.add(tool.name);
        }
        continue;
      }

      const matchingAll = allTools.filter((tool) => tool.category === raw);
      if (matchingAll.length === 0) {
        rejected.push({ category: raw, reason: '没有可用工具' });
        continue;
      }

      if (ctx.readOnlyMode && matchingAll.every((tool) => tool.sideEffect !== 'none')) {
        rejected.push({ category: raw, reason: '只读模式不授予变更类工具' });
        continue;
      }

      const expertBlocked = matchingAll.every(
        (tool) => (tool.expertOnly || tool.category === 'expert') && !ctx.expertModeEnabled,
      );
      if (expertBlocked) {
        rejected.push({ category: raw, reason: '需要 Expert Mode' });
        continue;
      }

      const missing = getRequiredPermissions(raw).filter(
        (permission) => !ctx.grantedPermissions.includes(permission),
      );
      rejected.push({
        category: raw,
        reason: missing.length > 0 ? `缺少权限: ${missing.join(', ')}` : '没有可用工具',
      });
    }

    this.lastActiveTools = Array.from(current);
    return {
      success: true,
      data: {
        accepted,
        addedTools: Array.from(addedTools),
        rejected,
        activeToolCount: current.size,
      },
    };
  }

  private getAvailableToolNames(): string[] {
    return Array.from(
      new Set([...this.getBaseTools().map((tool) => tool.name), ...ALWAYS_ON_META_TOOLS]),
    );
  }

  /** 分类不可用时的降级：保留可用工具集合并记录，供后续步骤继承 */
  private fallbackToAvailableTools(): { activeTools: string[] } {
    this.lastActiveTools = this.getAvailableToolNames();
    return { activeTools: this.lastActiveTools };
  }
}

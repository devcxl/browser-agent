import type { LanguageModel, ModelMessage } from 'ai';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { GuardrailContext } from '@/shared/types/guardrail';
import type { JevSettings } from '@/shared/types/storage';
import type { ToolCategory } from '@/shared/types/tool';
import { ToolClassifier } from './tool-classifier';

/** 常驻类别：高频操作不参与懒加载过滤，分类失效时仍有核心能力可用 */
const CORE_TOOL_CATEGORIES: readonly ToolCategory[] = ['tabs', 'windows', 'tabGroups', 'page'];

export interface ToolSelectorDeps {
  registry: IToolRegistry;
  classifier: ToolClassifier;
  getGuardrailContext: () => GuardrailContext;
  getJevSettings: () => JevSettings;
  getAbortSignal: () => AbortSignal | undefined;
}

/**
 * 工具路由：第 0 步分类命中类别 + 常驻核心类别；后续步骤继承同一子集。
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
    // 后续步骤沿用第 0 步确定的子集；返回 {} 会让 SDK 回退到全部工具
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
      console.debug('[ToolSelector] classify: 未找到用户消息');
      return this.fallbackToAvailableTools();
    }

    try {
      const jevSettings = this.deps.getJevSettings();
      const jevEnabled = jevSettings.enabled && jevSettings.apiKey.trim().length > 0;
      console.debug('[ToolSelector] classify: 开始分类', { usingJev: jevEnabled });
      const categories = jevEnabled
        ? await this.deps.classifier.classify(lastUserMsg.content, model, {
            jevSettings,
            abortSignal: this.deps.getAbortSignal(),
          })
        : await this.deps.classifier.classify(lastUserMsg.content, model);
      console.debug('[ToolSelector] classify: 返回 categories:', categories);

      if (categories.length === 0) {
        return this.fallbackToAvailableTools();
      }

      const baseTools = this.getBaseTools();
      const activeTools = baseTools
        .filter(
          (t) =>
            CORE_TOOL_CATEGORIES.includes(t.category) ||
            t.name === 'skill' ||
            categories.includes(t.category),
        )
        .map((t) => t.name);

      console.debug('[ToolSelector] classify: 过滤结果', {
        totalTools: baseTools.length,
        matchedCategories: categories,
        coreCategories: CORE_TOOL_CATEGORIES,
        activeTools,
      });

      this.lastActiveTools = activeTools.length > 0 ? activeTools : baseTools.map((t) => t.name);
      return { activeTools: this.lastActiveTools };
    } catch (err) {
      console.warn('[ToolSelector] classify: 分类失败, 降级到可用工具', {
        errorType: err instanceof Error ? err.name : typeof err,
      });
      return this.fallbackToAvailableTools();
    }
  }

  /** 当前浏览器可用的工具：非 Expert Mode 下排除 expertOnly 与 expert 类别工具 */
  getBaseTools(): ToolDefinition[] {
    const ctx = this.deps.getGuardrailContext();
    return this.deps.registry
      .getAllTools()
      .filter((t) => (!t.expertOnly && t.category !== 'expert') || ctx.expertModeEnabled);
  }

  private getAvailableToolNames(): string[] {
    return this.getBaseTools().map((t) => t.name);
  }

  /** 分类不可用时的降级：保留可用工具集合并记录，供后续步骤继承 */
  private fallbackToAvailableTools(): { activeTools: string[] } {
    this.lastActiveTools = this.getAvailableToolNames();
    return { activeTools: this.lastActiveTools };
  }
}

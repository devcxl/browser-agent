import type { Tool as AISdkTool } from 'ai';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { SensitivityLevel, ToolResult, ToolResultSource } from '@/shared/types/tool';
import type { PageTargetToolCheck } from './page-target-guard';
import type { SiteContext } from '@/shared/site';
import {
  computeResultSensitivity,
  maxSensitivity,
  normalizeRiskLevel,
  requiresUserConfirmation,
} from '@/shared/policy';
import { isCodeModeCallableTool, type CodeModeToolBridgeResult } from '@/shared/code-mode';
import { jsonSchemaToZod } from '@/shared/json-schema-to-zod';
import { DuplicateCallGuard, duplicateBlockResult } from './duplicate-call-guard';
import { formatToolError } from './step-persistence';
import { truncateToolResult } from './tool-result-utils';
import {
  formatUntrustedToolResult,
  scanSuspicious,
  shouldWrapAsUntrusted,
  type SuspiciousScanResult,
} from './untrusted-content';

export type AdapterTools = Record<string, AISdkTool>;

interface Deps {
  registry: IToolRegistry;
  guardrail: IGuardrail;
  getGuardrailContext: () => GuardrailContext;
  duplicateGuard: DuplicateCallGuard;
  /** 工具结果需要敏感数据授权时调用；once 表示仅当前请求，不持久化 */
  onSensitiveResult?: (
    sensitivity: SensitivityLevel,
    details: { tool: ToolDefinition; result: ToolResult },
  ) => Promise<{ approved: boolean; once?: boolean }>;
  /** 运行起点绑定的标签页；工具缺省 tabId 时注入 */
  getBoundTabId?: () => number | undefined;
  /** 执行前核验页面工具真实目标（窗口、站点与运行起点/显式选择一致）。 */
  verifyPageToolTargets?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ) => Promise<PageTargetToolCheck>;
  /** 执行前对任意工具统一核验运行级预期导航/同站改道/旧 ref 约束。 */
  verifyRunTool?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ) => Promise<PageTargetToolCheck>;
  /** 解析 siteScoped 工具的目标站点；解析失败返回 undefined，由策略层 fail closed */
  resolveSite?: (tool: ToolDefinition, params: Record<string, unknown>) => SiteContext | undefined;
  /**
   * 解析多目标工具的站点列表（如 page_read_many 的多个 tabIds）；
   * 无法解析的目标以 undefined 表示，由策略层 fail closed。返回 undefined 表示按单站点解析。
   */
  resolveSites?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ) => Array<SiteContext | undefined> | undefined;
  /** 解析页面/WebMCP 结果的来源元数据；仅用于不可信内容包裹与溯源 */
  resolveSource?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ) => ToolResultSource | undefined;
  /** 本地启发式命中可疑内容时通知运行层（置位运行级标记） */
  onSuspiciousResult?: (scan: SuspiciousScanResult) => void;
  /** 变更动作因缺少已批准计划被拦截时通知运行层（累计重试次数） */
  onPlanRequired?: () => void;
  /** 单次工具执行耗时（含 guardrail 与结果过滤），用于运行摘要时间线 */
  onToolTiming?: (toolCallId: string, durationMs: number) => void;
  /** 工具开始真正执行（已通过审批/护栏）时通知运行层，用于记录未结算的副作用 */
  onToolStart?: (tool: ToolDefinition) => void;
  /** 工具执行结束（成功/失败/中止）后清理副作用标记；附带结果/参数供进度与导航追踪 */
  onToolEnd?: (tool: ToolDefinition, result?: ToolResult, params?: Record<string, unknown>) => void;
}

/** 结果按不可信外部内容包裹并做可疑内容扫描的工具（页面/WebMCP 与技能脚本输出）。 */
function isUntrustedResultTool(tool: Pick<ToolDefinition, 'name' | 'category'>): boolean {
  return tool.category === 'page' || tool.name === 'skill_run' || tool.name === 'code_run';
}

/** 把 ToolDefinition 转成 AI SDK 工具，并负责 guardrail → preflight → execute → 过滤/截断。 */
export class ToolExecutor {
  private tools: AdapterTools | null = null;

  constructor(private deps: Deps) {}

  getTools(): AdapterTools {
    this.tools ??= this.buildTools();
    return this.tools;
  }

  /** 丢弃已构建工具缓存，使注册表动态变更（如 skill 工具 schema/注册状态）在下次构建生效。 */
  invalidate(): void {
    this.tools = null;
  }

  private buildTools(): AdapterTools {
    const tools: AdapterTools = {};
    for (const t of this.deps.registry.getAllTools()) {
      tools[t.name] = {
        description: t.description,
        inputSchema: jsonSchemaToZod(t.schema as unknown as Record<string, unknown>),
        execute: async (args, options?: { toolCallId?: string }) => {
          // 重复调用软拦截：第 3 次相同参数调用起不执行工具，把纠正提示
          // 作为工具错误结果注入上下文，让模型自行调整后继续（真正终止
          // 由 stopWhen 的 CircuitBreaker 在连续第 6 次兜底）。
          if (this.deps.duplicateGuard.shouldBlock(t.name, args)) {
            return duplicateBlockResult();
          }
          const startedAt = Date.now();
          try {
            return await this.executeTool(t, args as Record<string, unknown>);
          } finally {
            // 只在拿到 toolCallId 时计时：摘要时间线按调用 ID 对应，不跨调用猜测
            const toolCallId = options?.toolCallId;
            if (toolCallId && this.deps.onToolTiming) {
              this.deps.onToolTiming(toolCallId, Date.now() - startedAt);
            }
          }
        },
        // 只影响喂给模型的副本：落库仍由 onStepFinish 使用原始 output。
        ...(isUntrustedResultTool(t)
          ? {
              toModelOutput: ({ output }: { output: unknown }) => {
                try {
                  const result = output as ToolResult | undefined;
                  if (result && typeof result === 'object' && shouldWrapAsUntrusted(result)) {
                    return {
                      type: 'text' as const,
                      value: formatUntrustedToolResult(result, t.name),
                    };
                  }
                } catch {
                  // 包裹失败时 fail closed：不把未包裹的页面正文喂给模型
                  return {
                    type: 'text' as const,
                    value: '[untrusted tool result omitted: formatting failed]',
                  };
                }
                return { type: 'text' as const, value: JSON.stringify(output ?? null) };
              },
            }
          : {}),
      } as AISdkTool;
    }
    return tools;
  }

  /** 执行单个工具：guardrail → preflight → execute → filterResult */
  private async executeTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Promise<ToolResult> {
    const effectiveParams = this.applyBoundTab(tool, params);
    const runCheck = await this.deps.verifyRunTool?.(tool, effectiveParams);
    if (runCheck && !runCheck.valid) {
      return {
        success: false,
        error: runCheck.reason ?? '运行级页面目标核验失败，已拒绝执行该工具',
      };
    }
    const targetFailure = await this.checkPageTarget(tool, effectiveParams);
    if (targetFailure) return targetFailure;
    const baseContext = this.deps.getGuardrailContext();
    const sites = tool.siteScoped ? this.deps.resolveSites?.(tool, effectiveParams) : undefined;
    const site =
      !sites && tool.siteScoped ? this.deps.resolveSite?.(tool, effectiveParams) : undefined;
    const context: GuardrailContext = sites
      ? { ...baseContext, sites, site: undefined }
      : site
        ? { ...baseContext, site }
        : baseContext;
    const check = await this.deps.guardrail.check(tool.name, effectiveParams, context);

    if (!check.allowed) {
      if (check.requiresPlan || check.planDrift) this.deps.onPlanRequired?.();
      return { success: false, error: check.reason };
    }

    // 最终 preflight 必须在 applyBoundTab 后的 effectiveParams 上执行：
    // 审批弹窗阶段（tool-approval.ts）的 preflight 只用于展示受影响对象，参数与时点
    // 都可能与最终执行不同，因此确认过的高风险操作会调用两次是刻意保留的时效边界；
    // 无需确认的路径（含 YOLO）只在这里调用一次。
    if (check.requiresPreflight && tool.preflight) {
      await tool.preflight(effectiveParams);
    }

    const startedTool = tool;
    this.deps.onToolStart?.(startedTool);
    let runOutcome: { result: ToolResult; failed: boolean };
    let completedResult: ToolResult | undefined;
    try {
      runOutcome = await this.runTool(tool, effectiveParams);
      completedResult = runOutcome.result;
    } finally {
      this.deps.onToolEnd?.(startedTool, completedResult, effectiveParams);
    }
    const { result, failed } = runOutcome;
    // 本地启发式只针对页面/WebMCP 与技能脚本输出；命中后敏感级至少提升为 sensitive，并通知运行层。
    const scan: SuspiciousScanResult = isUntrustedResultTool(tool)
      ? scanSuspicious(result)
      : { suspicious: false, rules: [] };
    const baseSensitivity = computeResultSensitivity(tool.resultSensitivity, result);
    const effectiveSensitivity = scan.suspicious
      ? maxSensitivity(baseSensitivity, 'sensitive')
      : baseSensitivity;
    if (scan.suspicious) this.deps.onSuspiciousResult?.(scan);
    // 结果内含更高敏感字段（如 includeSnapshot 附带的页面快照）或命中可疑内容时，
    // 必须用提升后的敏感级参与外发过滤，而不能只看工具静态默认级别。
    const filterTool = { ...tool, resultSensitivity: effectiveSensitivity };
    let filtered = this.deps.guardrail.filterResultForRemote(filterTool, result, context);

    // 远程 Provider 下敏感结果需要授权：先触发一次授权流程，批准后用新上下文重试。
    if (filtered.requiresDataGrant) {
      const approval = await this.deps.onSensitiveResult?.(effectiveSensitivity, {
        tool,
        result,
      });
      if (approval?.approved) {
        const baseContext = this.deps.getGuardrailContext();
        const filterContext = approval.once
          ? {
              ...baseContext,
              sensitiveDataGrants: {
                ...baseContext.sensitiveDataGrants,
                [baseContext.providerId]: { grantedAt: Date.now() },
              },
            }
          : baseContext;
        filtered = this.deps.guardrail.filterResultForRemote(filterTool, result, filterContext);
      }
    }

    const sensitivity = effectiveSensitivity;
    // 外发被拒（需授权/远程 critical）时页面正文已被过滤，不能再附带来源 URL/标题；
    // 执行失败仍附带 source，让错误文本也进入不可信包裹。
    const canCarrySource = !filtered.requiresDataGrant && (filtered.success || failed);
    const source =
      tool.category === 'page' && canCarrySource
        ? this.deps.resolveSource?.(tool, effectiveParams)
        : undefined;
    return truncateToolResult(
      {
        ...filtered,
        ...(source ? { source } : {}),
        ...(scan.suspicious ? { suspicious: { rules: scan.rules } } : {}),
        sensitivity,
      },
      tool.maxResultChars,
    );
  }

  /**
   * Code Mode 只读桥接调用：只执行白名单内的只读工具，复用运行级页面目标核验、
   * Guardrail、站点策略与只读/Expert 边界；任何需要交互式确认/计划批准/站点询问的
   * 调用返回结构化错误，不弹嵌套确认、不产生副作用。
   */
  async executeCodeModeTool(
    toolName: string,
    rawParams: unknown,
  ): Promise<CodeModeToolBridgeResult> {
    const tool = this.deps.registry.getTool(toolName);
    if (!tool) {
      return { ok: false, code: 'unavailable-tool', error: `工具不存在或未启用: ${toolName}` };
    }
    if (!isCodeModeCallableTool(tool)) {
      return {
        ok: false,
        code: 'unavailable-tool',
        error: `code_run 只允许调用只读工具，${toolName} 请改用普通工具调用`,
      };
    }
    if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
      return { ok: false, code: 'invalid-params', error: '工具参数必须是对象' };
    }
    const effectiveParams = this.applyBoundTab(tool, rawParams as Record<string, unknown>);

    const runCheck = await this.deps.verifyRunTool?.(tool, effectiveParams);
    if (runCheck && !runCheck.valid) {
      return {
        ok: false,
        code: 'denied',
        error: runCheck.reason ?? '运行级页面目标核验失败，已拒绝执行该工具',
      };
    }
    const targetFailure = await this.checkPageTarget(tool, effectiveParams);
    if (targetFailure) {
      return {
        ok: false,
        code: 'denied',
        error: targetFailure.error ?? '网页操作目标核验失败',
      };
    }

    const baseContext = this.deps.getGuardrailContext();
    const sites = tool.siteScoped ? this.deps.resolveSites?.(tool, effectiveParams) : undefined;
    const site =
      !sites && tool.siteScoped ? this.deps.resolveSite?.(tool, effectiveParams) : undefined;
    const context: GuardrailContext = sites
      ? { ...baseContext, sites, site: undefined }
      : site
        ? { ...baseContext, site }
        : baseContext;

    let check;
    try {
      check = await this.deps.guardrail.check(tool.name, effectiveParams, context);
    } catch (err) {
      return {
        ok: false,
        code: 'denied',
        error: err instanceof Error ? err.message : '护栏检查失败，已拒绝执行',
      };
    }
    if (!check.allowed) {
      if (check.requiresPlan || check.planDrift) this.deps.onPlanRequired?.();
      return { ok: false, code: 'denied', error: check.reason || '护栏拒绝了该工具调用' };
    }

    const yolo = context.yoloMode === true;
    if (!yolo) {
      const siteAsk =
        check.sitePolicy?.decision === 'ask' ||
        check.sitePolicies?.some((verdict) => verdict.decision === 'ask') === true;
      const needsConfirmation =
        check.requiresConfirmation === true ||
        check.requiresPreflight === true ||
        requiresUserConfirmation(normalizeRiskLevel(check.riskLevel));
      if (siteAsk || needsConfirmation || check.requiresPlan || check.planDrift) {
        return {
          ok: false,
          code: 'requires-manual-call',
          error: `${tool.name} 需要确认、站点审批或计划批准，请改用普通工具调用`,
        };
      }
    }

    try {
      const result = await tool.execute(effectiveParams);
      if (result.success === false) {
        return {
          ok: false,
          code: 'tool-failed',
          error: result.error ?? '工具执行失败',
        };
      }
      return { ok: true, result: result.data ?? null };
    } catch (err) {
      return {
        ok: false,
        code: 'tool-failed',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** 执行工具并把异常转成结构化失败结果，避免 tool-error 绕过不可信包裹。 */
  private async runTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Promise<{ result: ToolResult; failed: boolean }> {
    try {
      return { result: await tool.execute(params), failed: false };
    } catch (err) {
      // 取消语义必须向上传播，不能降级为普通工具失败
      if (err instanceof Error && err.name === 'AbortError') throw err;
      return { result: { success: false, error: formatToolError(err) }, failed: true };
    }
  }

  /**
   * 页面工具若操作运行起点绑定的目标，执行前重新核验标签与窗口。
   * 失效时在审批前返回失败，避免用户为一个已关闭/移窗的标签确认操作。
   */
  private async checkPageTarget(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Promise<ToolResult | undefined> {
    if (tool.category !== 'page' || !this.deps.verifyPageToolTargets) return undefined;

    let check: PageTargetToolCheck;
    try {
      check = await this.deps.verifyPageToolTargets(tool, params);
    } catch (err) {
      return {
        success: false,
        error: `无法核验网页操作目标：${err instanceof Error ? err.message : '通信失败'}。已暂停页面操作。`,
      };
    }
    if (check.valid) return undefined;
    return {
      success: false,
      error: `${check.reason ?? '网页操作目标未通过核验'}，已暂停页面操作。请让用户重新选择本窗口的网页。`,
    };
  }

  /** 页面工具未显式传 tabId 时，落到运行起点绑定的标签页。 */
  private applyBoundTab(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Record<string, unknown> {
    if (tool.category !== 'page' || params.tabId !== undefined) return params;
    const boundTabId = this.deps.getBoundTabId?.();
    if (boundTabId === undefined) return params;
    const properties = tool.schema?.properties ?? {};
    if (!Object.prototype.hasOwnProperty.call(properties, 'tabId')) return params;
    return { ...params, tabId: boundTabId };
  }
}

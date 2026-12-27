import type {
  IAgentRuntime,
  AgentRunInput,
  AgentRunCallbacks,
  AgentRunOutput,
  AgentConfig,
  ToolCallRecord,
  DataGrantRequest,
  OnRequestDataGrant,
} from '@/shared/types/agent';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { EgressPreview } from '@/shared/types/egress';
import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import {
  SUMMARY_FORMAT_VERSION,
  type Conversation,
  type IConversationManager,
} from '@/shared/types/conversation';
import type { ProviderConfig, ProviderModelConfig } from '@/shared/types/llm';
import {
  createMarkerNonce,
  type SensitivityLevel,
  type ToolResult,
  type ToolResultSource,
} from '@/shared/types/tool';
import type { SitePolicy } from '@/shared/types/site-policy';
import type { AgentPlan } from '@/shared/types/plan';
import type { Skill } from '@/shared/types/skill';
import { resolveEffectiveSkills } from '@/shared/skills/skill-catalog';
import { createSkillTool, type SkillToolStore } from '@/tools/skill-tool';
import { createSkillRunTool } from '@/tools/skill-run-tool';
import { createCodeRunTool } from '@/tools/code-run-tool';
import { isCodeModeCallableTool } from '@/shared/code-mode';
import { createTabClassifyTool } from '@/tools/tabgroups/tab-classify';
import { TAB_CLASSIFY_TOOL_NAME } from '@/shared/types/tab-classification';
import type { IJsonRpcClient } from '@/shared/types';
import type { RunSummary, RunSummaryOutcome, RunSummaryTarget } from '@/shared/types/run-summary';
import {
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  type HandoverRequest,
  type HandoverToolStatus,
  type OnRequestHandover,
} from '@/shared/types/handover';
import { isApprovedPlan } from '@/shared/plan-policy';
import { buildToolEgressPreview, evaluateDataEgress, normalizeSensitivity } from '@/shared/policy';
import type { JevSettings } from '@/shared/types/storage';
import { ToolLoopAgent, generateText } from 'ai';
import type { ModelMessage, Tool as AISdkTool, StepResult } from 'ai';
import { createLanguageModel } from '@/provider/language-model';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import {
  buildSummaryPrompt,
  calculateContextBudget,
  extractActivatedSkills,
  selectSummaryCutoff,
} from './conversation-compaction';
import { ToolClassifier } from './tool-classifier';
import { DISCOVERY_TOOL_NAME, ToolSelector } from './tool-selection';
import { createTaskProposePlanTool } from './plan-tool';
import { createTaskRequestHandoverTool } from './handover-tool';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';
import { createToolApprovalHandler } from './tool-approval';
import { ToolExecutor, type AdapterTools } from './tool-executor';
import { createStopConditions } from './tool-loop-stop-conditions';
import { mapReasoningEffort } from './reasoning-effort';
import { estimateContextTokens, pruneContextIfNeeded } from './context-budget';
import type { OnRequestApproval } from './tool-loop-types';
import { CircuitBreaker, formatInterruptionMessage } from './circuit-breaker';
import type { AgentRunInterruption, BudgetStop } from './circuit-breaker';
import { DuplicateCallGuard } from './duplicate-call-guard';
import { reconstructToolProtocol } from '@/shared/tool-protocol';
import { DEFAULT_AGENT_CONFIG } from './agent-config';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import { jsonSchemaToZod } from '@/shared/json-schema-to-zod';
import { TOOL_CATEGORY_NAMES } from '@/shared/tool-categories';
import {
  buildBrowserContextMessage,
  buildPageTargetMessage,
  buildPreservedSkillsMessage,
  buildReadOnlyMessage,
  buildSelectedTabsMessage,
  buildSkillCatalogMessage,
  buildSystemMessageContent,
  injectSourceReferences,
} from './system-message';
import { SourceRegistry, validateCitations } from './source-citations';
import { resolveCookieSiteFromParams, resolveSiteFromUrl, type SiteContext } from '@/shared/site';
import type { LowSensitivityContext } from '@/shared/types/browser';
import type { PageTargetBinding, PageTargetTabsResult } from '@/shared/types/page-target';
import {
  collectPageToolTabIds,
  describePageTargetIssue,
  type PageTargetRuntime,
  type PageTargetToolCheck,
} from './page-target-guard';
import { extractOpenedAgentTab } from './agent-workspace';
import { convertToModelMessage as toModelMessage } from './message-conversion';
import { recordStepToolCalls, persistStepMessages } from './step-persistence';
import { buildRunSummary } from './run-summary';
import { collectConversationSensitivity, DataEgressBlockedError } from './data-egress';
import {
  buildPermissionFingerprint,
  createExpectedNavigation,
  createPageTaskPauseInfo,
  evaluateRunContinuation,
  isProviderModelValid,
  matchesExpectedNavigation,
  sanitizeDisplayUrl,
  type ContinuationNextStep,
  type ExpectedNavigation,
  type PageTaskPauseInfo,
  type RunContinuityCheckpoint,
  type RunProgressStep,
} from '@/shared/run-continuity';
import { evaluateSitePolicy } from '@/shared/site-policy';

/** 拼接只读续跑系统说明；只含低敏进度/脱敏目标，不注入任何页面正文。 */
function buildContinuationPrompt(
  continuation: import('@/shared/types/agent').AgentRunContinuationInput,
): string {
  const previous = continuation.previous;
  const last = previous.lastCompletedTool;
  const expected = previous.expectedNavigation;
  return [
    '## 任务只读续跑',
    '上一次运行在预期导航后中断。请仅继续下一项尚未执行的只读步骤：',
    '- 禁止重放导航、写入、破坏性操作或任何结果未知的提交；',
    '- 开始前必须先通过正常工具 page_snapshot 重新获取当前页面状态（会执行站点策略、敏感数据授权与结果过滤）；',
    '- 禁止复用历史旧页面快照与旧快照 ref；如果页面状态与预期不符、受限或无法确认进度，请停止并说明原因，不要猜测替代目标；',
    `- 最后完成步骤：${last ? `${last.toolName}（${last.sideEffect}）` : '未知'}`,
    `- 预期导航目标（脱敏）：${expected?.toDisplayUrl ?? '未知'}`,
  ].join('\n');
}

/** 拼接计划批准后的自动续跑系统说明：让模型接着执行已批准计划，不重发用户消息。 */
function buildPlanContinuationPrompt(plan: AgentPlan): string {
  const steps = plan.steps
    .map((step, index) => {
      const tool = step.tool ? `（${step.tool}）` : '';
      const sites = step.sites?.length ? ` [${step.sites.join(', ')}]` : '';
      return `${index + 1}. ${step.description}${tool}${sites}`;
    })
    .join('\n');
  return [
    '## 计划已批准，继续执行',
    `用户已批准以下执行计划（ID: ${plan.id}）：`,
    `目标：${plan.goal}`,
    ...(plan.sites.length > 0 ? [`涉及站点：${plan.sites.join(', ')}`] : []),
    ...(plan.allowedTools.length > 0 ? [`允许工具：${plan.allowedTools.join(', ')}`] : []),
    ...(steps ? [`步骤：\n${steps}`] : []),
    ...(plan.expectedChanges.length > 0
      ? [`预期变更：\n${plan.expectedChanges.map((item) => `- ${item}`).join('\n')}`]
      : []),
    ...(plan.readOnly ? ['用户选择只读执行：只允许 sideEffect=none 的只读动作。'] : []),
    '请从上次中断处继续执行计划中尚未完成的步骤，不要重复已完成的动作，也不要重新提交同一份计划。',
    '如果对话历史显示计划步骤已经全部完成，请直接简要总结，不要再调用工具重复执行。',
    '若实际需要偏离计划，请先调用 task_propose_plan 提交修订计划并等待用户审阅。',
    '计划批准不替代 high/critical 逐次确认、站点策略、数据外发授权与只读模式。',
  ].join('\n');
}

const RECENT_TURNS_TO_KEEP = 4;
/** 单次运行的总耗时硬上限；与 maxToolRounds 一起兜住持续产生新步骤的长任务 */
const DEFAULT_MAX_RUN_DURATION_MS = 10 * 60_000;
const conversationCompactions = new Map<string, Promise<boolean>>();

export type {
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolApprovalSite,
  OnRequestApproval,
} from './tool-loop-types';

export class ToolLoopAdapter implements IAgentRuntime {
  private abortController: AbortController | null = null;
  private _agent: ToolLoopAgent | null = null;
  private toolExecutor: ToolExecutor;
  private toolClassifier: ToolClassifier;
  private toolSelector: ToolSelector;
  /** 本次运行（run）的熔断状态；每次 run 前重置 */
  private circuitBreaker = new CircuitBreaker();
  /** 本次运行的来源编号表；生命周期跟随一次 run，用于 [n] 注入与最终文本校验 */
  private sourceRegistry = new SourceRegistry();
  /** 缺少计划时变更动作被拦截的次数；达到上限后停止运行 */
  private planGateFailures = 0;
  /** 本次运行的步数/耗时硬预算停止原因；每次 run 前重置 */
  private budgetStop: BudgetStop | null = null;
  /** 本次运行的总耗时截止时间 */
  private runDeadline = 0;
  /** 重复调用软拦截状态：第 3 次相同调用起注入提示而非执行工具；每次 run 前重置 */
  private duplicateGuard = new DuplicateCallGuard();
  /** 本次运行的每工具耗时（toolCallId → ms）；每次 run 前重置 */
  private toolDurations = new Map<string, number>();
  private onRequestApproval?: OnRequestApproval;
  /** 本次运行回调；工具生命周期钩子与最终消息 ID 复用都从这里取 */
  private runCallbacks?: AgentRunCallbacks;
  /** 本次运行的会话、数据授权回调与绑定的标签页 */
  private currentConversationId = '';
  private dataGrantCallback?: OnRequestDataGrant;
  /** 本次运行的接管回调；缺失时接管工具直接返回失败 */
  private handoverCallback?: OnRequestHandover;
  private boundTabId?: number;
  /** 运行起点显式选定并核验的网页目标；未选择时保持 undefined。 */
  private pageTarget?: PageTargetBinding;
  /** 网页目标核验能力；由应用层通过 RPC 提供，后台负责窗口/标签身份校验。 */
  private readonly pageTargetRuntime?: PageTargetRuntime;
  /** 本次运行生效且已启用的技能（用于目录层注入与 skill 工具 schema） */
  private runSkills: Skill[] = [];
  /** 本轮 @ 显式选择的标签页；页面工具只能操作这些、目标或本运行新开的标签。 */
  private selectedTabs: Array<{
    tabId: number;
    windowId?: number;
    title?: string;
    url?: string;
  }> = [];
  /** 本运行由 Agent 新建的标签页；作为可证明的页面目标。 */
  private openedTabs = new Map<number, { windowId?: number; url: string; title?: string }>();
  /** 任务自身发起、带明确目标的预期导航（#449）；用于核实跨站只读续跑 */
  private expectedNavigation?: ExpectedNavigation;
  /** 最近完成的一步工具调用（工具名与副作用分级） */
  private lastCompletedTool?: RunProgressStep;
  /** 已完整结束的工具调用数 */
  private completedToolCalls = 0;
  /** 发起预期导航时的权限指纹，用于续跑前核对权限是否变化 */
  private permissionFingerprint?: string;
  /** 跨站只读续跑：只装配 sideEffect=none 工具，禁止重放导航/写入/破坏性动作 */
  private continuationOnlyReadOnly = false;
  /** 最近一次 run 收到的实际已授予权限（参与权限指纹） */
  private grantedPermissions: string[] = [];
  /** 导航/跨站后旧页面快照与 ref 必须失效 */
  private pageDocumentDirty = false;
  /** 本运行当前文档是否已重新取得合法快照（旧 ref 不可复用） */
  private freshSnapshotReady = false;
  /** 跨站续跑已激活：后续步骤持续只读，不再重复做跨站放行判定 */
  private crossSiteContinuationActive = false;
  /** 页面暂停由本适配器触发：AbortError 收尾不得写普通错误最终消息覆盖草稿 */
  private pagePauseNotified = false;
  /** 运行起点的低敏浏览器上下文；用于 tabId → URL 的站点解析 */
  private currentBrowserContext?: LowSensitivityContext;
  /** 缓存的 LanguageModel；provider、模型或会话变化时重建 */
  private _model: Promise<LanguageModelV4> | null = null;
  /** 当前缓存的 LanguageModel 绑定的会话 ID（x-session-id） */
  private _modelSessionId = '';
  private readonly modelConfig: ProviderModelConfig | undefined;
  /**
   * 缓存的 guardrail 上下文，由 run() 重置并在 ensureAgentCreated() 构建，
   * executeTool/filterResult 复用；suspiciousContentSeen / approvedPlan / handoverCancelled
   * 等运行级可变状态也以此处为唯一权威，不再维护同名 class 镜像字段。
   */
  private guardrailContext: GuardrailContext = {
    providerId: '',
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    readOnlyMode: false,
    suspiciousContentSeen: false,
    approvedPlan: null,
    handoverCancelled: false,
    runReadOnly: false,
  };

  constructor(
    private toolRegistry: IToolRegistry,
    private guardrail: IGuardrail,
    private conversationManager: IConversationManager,
    private providerConfig: ProviderConfig,
    private modelId: string,
    private agentConfig: AgentConfig = DEFAULT_AGENT_CONFIG as AgentConfig,
    onRequestApproval?: OnRequestApproval,
    private jevSettings: JevSettings = { enabled: false, apiKey: '' },
    /** 每轮工具审批前重新读取站点策略，保证设置页撤销立即生效 */
    private loadSitePolicy?: () => Promise<SitePolicy>,
    pageTargetRuntime?: PageTargetRuntime,
    /** 技能存储；提供时按运行注入目录、动态注册/移除 skill 工具 */
    private skillStore?: SkillToolStore,
    /** 后台 RPC 通道；用于动态注册 tab_classify（门控读取当前 Jev 配置） */
    private rpc?: IJsonRpcClient,
    /** 每轮运行起点重新读取当前 Jev 配置，保证设置切换后下一次运行生效 */
    private loadJevSettings?: () => Promise<JevSettings>,
  ) {
    this.modelConfig = this.providerConfig.models?.[this.modelId];
    this.onRequestApproval = onRequestApproval;
    this.pageTargetRuntime = pageTargetRuntime;
    this.toolClassifier = new ToolClassifier();
    this.toolExecutor = new ToolExecutor({
      registry: toolRegistry,
      guardrail,
      getGuardrailContext: () => this.guardrailContext,
      duplicateGuard: this.duplicateGuard,
      getBoundTabId: () => this.boundTabId,
      verifyPageToolTargets: (tool, params) => this.verifyPageToolTargets(tool, params),
      verifyRunTool: (tool, params) => this.verifyExpectedNavigationForTool(tool, params),
      resolveSite: (tool, params) => this.resolveSiteForTool(tool, params),
      resolveSites: (tool, params) => this.resolveSitesForTool(tool, params),
      resolveSource: (tool, params) => this.resolveSourceForTool(tool, params),
      onSuspiciousResult: () => {
        this.guardrailContext = { ...this.guardrailContext, suspiciousContentSeen: true };
      },
      onPlanRequired: () => {
        this.planGateFailures += 1;
      },
      onToolTiming: (toolCallId, durationMs) => {
        this.toolDurations.set(toolCallId, durationMs);
      },
      onToolStart: (tool) => {
        this.runCallbacks?.onToolStart?.({
          toolName: tool.name,
          sideEffect: tool.sideEffect,
          riskLevel: tool.riskLevel,
        });
      },
      onToolEnd: (tool, result, params) => {
        this.recordToolCompleted(tool.name, tool.sideEffect, result, params ?? {});
        this.runCallbacks?.onToolEnd?.({
          toolName: tool.name,
          sideEffect: tool.sideEffect,
          riskLevel: tool.riskLevel,
        });
      },
      onSensitiveResult: async (sensitivity, details) => {
        try {
          const preview = buildToolEgressPreview({
            tool: details.tool,
            result: details.result,
            providerId: this.providerConfig.id,
            providerName: this.providerConfig.name,
            isLocal: this.providerConfig.isLocal,
          });
          const scope = await this.ensureDataEgressAllowed(sensitivity, 'tool', preview);
          return { approved: true, once: scope === 'once' };
        } catch {
          return { approved: false };
        }
      },
    });
    this.toolSelector = new ToolSelector({
      registry: toolRegistry,
      classifier: this.toolClassifier,
      getGuardrailContext: () => this.guardrailContext,
      getJevSettings: () => this.jevSettings,
      getAbortSignal: () => this.abortController?.signal,
    });
  }

  /**
   * 站点策略实时刷新：设置页撤销或新增站点权限后，下一次工具审批立即使用新策略。
   * 读取失败时沿用上次快照；未命中策略的站点仍按默认 ask/block fail closed。
   */
  private async refreshSitePolicy(): Promise<boolean> {
    if (!this.loadSitePolicy) return true;
    try {
      const sitePolicy = await this.loadSitePolicy();
      this.guardrailContext = { ...this.guardrailContext, sitePolicy };
      return true;
    } catch (err) {
      console.warn('[SitePolicy] 读取站点策略失败', err);
      return false;
    }
  }

  /**
   * 解析 siteScoped 工具的目标标签页：显式 tabId → bound tab → active tab。
   * 显式 tabId 不在运行起点快照中时返回 undefined（交给策略层 fail closed），
   * 不回退到 active tab，避免把 A 标签页的操作记到 B 站点。
   */
  private resolveTabForTool(
    params: Record<string, unknown>,
    tool?: ToolDefinition,
  ): { id?: number; url?: string; title?: string } | undefined {
    if (typeof params.url === 'string') return undefined;

    if (tool?.category === 'page') {
      const explicitId = typeof params.tabId === 'number' ? params.tabId : undefined;
      const expectedId = explicitId ?? this.pageTarget?.tabId;
      if (expectedId === undefined) return undefined;
      const expected = this.expectedPageTab(expectedId);
      return expected?.url
        ? {
            id: expectedId,
            url: expected.url,
            ...(expected.title ? { title: expected.title } : {}),
          }
        : undefined;
    }

    const context = this.currentBrowserContext;
    if (!context) return undefined;

    if (typeof params.tabId === 'number') {
      return this.findContextTab(context, params.tabId);
    }

    if (this.boundTabId !== undefined) {
      const tab = this.findContextTab(context, this.boundTabId);
      if (tab) return tab;
    }

    return context.activeTab;
  }

  /** 在运行起点快照中查找标签页；显式 tabId 缺失时不回退到活动标签页。 */
  private findContextTab(
    context: LowSensitivityContext,
    id: number,
  ): { id?: number; url?: string; title?: string } | undefined {
    const tab = context.currentWindow.tabs.find((item) => item.id === id);
    if (tab?.url) return tab;
    if (context.activeTab?.id === id && context.activeTab.url) return context.activeTab;
    return undefined;
  }

  /**
   * 多目标站点解析：`tabIds` 数组逐项解析，无法解析的目标保留 undefined 交给策略层 ask。
   * 只有显式数组参数才启用；其他工具继续走单站点解析，避免行为漂移。
   */
  private resolveSitesForTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Array<SiteContext | undefined> | undefined {
    if (!tool.siteScoped) return undefined;
    if (!Array.isArray(params.tabIds)) return undefined;

    const context = this.currentBrowserContext;
    const uniqueIds = [
      ...new Set(
        params.tabIds.filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
      ),
    ];
    return uniqueIds.map((id) => {
      if (tool.category === 'page') {
        const expected = this.expectedPageTab(id);
        return expected?.url ? resolveSiteFromUrl(expected.url) : undefined;
      }
      const tab = context ? this.findContextTab(context, id) : undefined;
      return tab?.url ? resolveSiteFromUrl(tab.url) : undefined;
    });
  }

  /** 本轮可证明的页面标签来源：显式目标、用户 @ 选择、本运行新开的标签。 */
  private expectedPageTab(
    tabId: number,
  ): { windowId?: number; url?: string; title?: string } | undefined {
    if (this.pageTarget?.tabId === tabId) {
      return {
        windowId: this.pageTarget.windowId,
        url: this.pageTarget.url,
        ...(this.pageTarget.title ? { title: this.pageTarget.title } : {}),
      };
    }

    const selected = this.selectedTabs.find((tab) => tab.tabId === tabId);
    if (selected) {
      return {
        ...(selected.windowId !== undefined ? { windowId: selected.windowId } : {}),
        url: selected.url,
        ...(selected.title ? { title: selected.title } : {}),
      };
    }

    return this.openedTabs.get(tabId);
  }

  /** 计算当前运行权限指纹（低敏配置摘要；不含密钥/正文） */
  private currentPermissionFingerprint(): string {
    return buildPermissionFingerprint({
      readOnlyMode: this.guardrailContext.readOnlyMode === true,
      yoloMode: this.guardrailContext.yoloMode === true,
      sitePolicy: this.guardrailContext.sitePolicy,
      expertModeEnabled: this.guardrailContext.expertModeEnabled === true,
      expertSwitches: this.guardrailContext.expertSwitches,
      providerId: this.providerConfig.id,
      providerIsLocal: this.providerConfig.isLocal === true,
      providerEndpoint: this.providerConfig.endpoint,
      modelAvailable: isProviderModelValid(this.providerConfig, this.modelId),
      grantedPermissions: this.grantedPermissions,
      model: this.modelId,
    });
  }

  /** 通知页面任务暂停并记录来源，供 AbortError 收尾避免写入错误最终消息。 */
  private notifyPageTaskPause(info: PageTaskPauseInfo): void {
    this.pagePauseNotified = true;
    this.runCallbacks?.onPageTaskPause?.(info);
  }

  /** 冻结后续步骤为只读（工具过滤 + Guardrail runReadOnly 双保险）。 */
  private enforceReadOnlyRemainder(): void {
    this.continuationOnlyReadOnly = true;
    this.guardrailContext = { ...this.guardrailContext, runReadOnly: true };
    this.pageDocumentDirty = true;
    this.freshSnapshotReady = false;
  }

  /** 组装当前进度检查点（供跨站续跑核验与后续持久化） */
  private currentContinuityCheckpoint(
    originTab?: RunContinuityCheckpoint['originTab'],
  ): RunContinuityCheckpoint {
    return {
      completedToolCalls: this.completedToolCalls,
      ...(this.lastCompletedTool ? { lastCompletedTool: { ...this.lastCompletedTool } } : {}),
      ...(this.expectedNavigation ? { expectedNavigation: { ...this.expectedNavigation } } : {}),
      ...(originTab ? { originTab } : {}),
      ...(this.permissionFingerprint ? { permissionFingerprint: this.permissionFingerprint } : {}),
      providerId: this.providerConfig.id,
      model: this.modelId,
    };
  }

  /** 工具完整结束后更新进度；成功导航记录预期目标，供后续跨站只读续跑核实 */
  private recordToolCompleted(
    toolName: string,
    sideEffect: ToolDefinition['sideEffect'],
    result: ToolResult | undefined,
    params: Record<string, unknown>,
  ): void {
    if (!result) return;
    if (!result.success) return;
    this.completedToolCalls += 1;
    this.lastCompletedTool = { toolName, sideEffect };
    if (toolName === 'page_snapshot') {
      this.freshSnapshotReady = true;
      this.pageDocumentDirty = false;
      return;
    }

    if (toolName === 'tab_open') {
      const data = result.data as
        { id?: unknown; windowId?: unknown; url?: unknown; title?: unknown } | undefined;
      const tabId = data?.id;
      if (typeof tabId !== 'number' || !Number.isFinite(tabId)) return;
      const rawUrl =
        typeof data?.url === 'string' ? data.url : typeof params.url === 'string' ? params.url : '';
      this.openedTabs.set(tabId, {
        ...(typeof data?.windowId === 'number' && Number.isFinite(data.windowId)
          ? { windowId: data.windowId }
          : {}),
        url: rawUrl,
        ...(typeof data?.title === 'string' ? { title: data.title } : {}),
      });
      const windowId =
        (typeof data?.windowId === 'number' && Number.isFinite(data.windowId)
          ? data.windowId
          : undefined) ??
        this.pageTarget?.windowId ??
        this.currentBrowserContext?.currentWindow?.id;
      if (typeof windowId !== 'number') return;
      const expectedNavigation = createExpectedNavigation({
        tabId,
        windowId,
        toUrl: rawUrl,
        toolName,
        requestedAt: Date.now(),
      });
      if (!expectedNavigation) return;
      this.permissionFingerprint = this.currentPermissionFingerprint();
      this.expectedNavigation = expectedNavigation;
      this.pageDocumentDirty = true;
      this.freshSnapshotReady = false;
      this.crossSiteContinuationActive = false;
      return;
    }

    if (toolName === 'tab_navigate') {
      const data = result.data as
        { id?: unknown; windowId?: unknown; url?: unknown; title?: unknown } | undefined;
      const explicitTabId =
        typeof params.tabId === 'number' && Number.isFinite(params.tabId)
          ? params.tabId
          : undefined;
      // 优先使用工具结果中实际被导航的标签身份（缺省 tabId 时工具操作活动标签页）；
      // 无法确认实际标签时宁可不归因为本任务预期导航。
      const tabId =
        typeof data?.id === 'number' && Number.isFinite(data.id) ? data.id : explicitTabId;
      if (tabId === undefined) return;
      const expected = this.expectedPageTab(tabId);
      if (!expected) return;
      const windowId =
        expected.windowId ??
        (typeof data?.windowId === 'number' && Number.isFinite(data.windowId)
          ? data.windowId
          : undefined) ??
        this.pageTarget?.windowId ??
        this.currentBrowserContext?.currentWindow?.id;
      if (typeof windowId !== 'number') return;
      const expectedNavigation = createExpectedNavigation({
        tabId,
        windowId,
        ...(expected.url ? { fromUrl: expected.url } : {}),
        toUrl: typeof params.url === 'string' ? params.url : '',
        toolName,
        requestedAt: Date.now(),
      });
      if (!expectedNavigation) return;
      this.permissionFingerprint = this.currentPermissionFingerprint();
      this.expectedNavigation = expectedNavigation;
      this.pageDocumentDirty = true;
      this.freshSnapshotReady = false;
      this.crossSiteContinuationActive = false;
    }

    if (toolName === 'page_navigate' || toolName === 'page_history') {
      const data = result.data as
        { tabId?: unknown; url?: unknown; title?: unknown; action?: unknown } | undefined;
      const explicitTabId =
        typeof params.tabId === 'number' && Number.isFinite(params.tabId)
          ? params.tabId
          : undefined;
      const tabId =
        typeof data?.tabId === 'number' && Number.isFinite(data.tabId)
          ? data.tabId
          : (explicitTabId ?? this.pageTarget?.tabId);
      if (tabId === undefined) return;
      const expected = this.expectedPageTab(tabId);
      if (!expected) return;
      const windowId =
        expected.windowId ??
        this.pageTarget?.windowId ??
        this.currentBrowserContext?.currentWindow?.id;
      if (typeof windowId !== 'number') return;
      const rawToUrl =
        toolName === 'page_navigate'
          ? typeof params.url === 'string'
            ? params.url
            : ''
          : typeof data?.url === 'string'
            ? data.url
            : (expected.url ?? '');
      if (!rawToUrl) return;
      const expectedNavigation = createExpectedNavigation({
        tabId,
        windowId,
        ...(expected.url ? { fromUrl: expected.url } : {}),
        toUrl: rawToUrl,
        toolName,
        requestedAt: Date.now(),
      });
      if (!expectedNavigation) return;
      this.permissionFingerprint = this.currentPermissionFingerprint();
      this.expectedNavigation = expectedNavigation;
      this.pageDocumentDirty = true;
      this.freshSnapshotReady = false;
      this.crossSiteContinuationActive = false;
    }
  }

  /** 跨站核验成功后仅更新目标 URL/标题；不改变授权、站点策略或审批票据 */
  private applyVerifiedPageNavigation(tabId: number, url: string, title: string | undefined): void {
    if (this.pageTarget?.tabId === tabId) {
      const updated: PageTargetBinding = {
        ...this.pageTarget,
        url,
        ...(title ? { title } : {}),
      };
      this.pageTarget = updated;
      this.boundTabId = updated.tabId;
      this.runCallbacks?.onPageTargetUpdated?.(updated);
    }
    const selected = this.selectedTabs.find((tab) => tab.tabId === tabId);
    if (selected) {
      selected.url = url;
      if (title) selected.title = title;
    }
    const opened = this.openedTabs.get(tabId);
    if (opened) {
      opened.url = url;
      if (title) opened.title = title;
    }
  }

  /**
   * 跨站导航后的安全续跑判定：
   * 仅当预期导航、原标签、进度与当前权限均可核实，且下一步为只读（none）时放行；
   * 改道/受限/权限变化/非只读下一步都暂停，并回调引擎展示原因与最后进度。
   */
  private async verifyCrossSitePageContinuation(
    tool: ToolDefinition,
    params: Record<string, unknown>,
    tabId: number,
    livePage: { tabId: number; windowId: number; url: string; title?: string },
  ): Promise<PageTargetToolCheck> {
    const expectedTab = this.expectedPageTab(tabId);
    if (!expectedTab) {
      return { valid: false, reason: `标签页 ${tabId} 不在本轮可操作目标中` };
    }
    const originTab = {
      tabId,
      windowId: expectedTab.windowId ?? livePage.windowId,
      displayUrl:
        sanitizeDisplayUrl(expectedTab.url) ?? this.expectedNavigation?.fromDisplayUrl ?? '',
    };
    const checkpoint = this.currentContinuityCheckpoint(originTab);

    const yoloMode = this.guardrailContext.yoloMode === true;
    const policyRefreshed = yoloMode ? true : await this.refreshSitePolicy();
    if (!policyRefreshed) {
      const pause = createPageTaskPauseInfo('permission-required', checkpoint, true);
      this.notifyPageTaskPause(pause);
      return {
        valid: false,
        reason: '无法读取当前站点策略，无法核实跨站续跑权限，已暂停页面任务。',
      };
    }
    const site = resolveSiteFromUrl(livePage.url);
    const policyDecision = yoloMode
      ? 'allow'
      : site
        ? evaluateSitePolicy({
            policy: this.guardrailContext.sitePolicy,
            site,
            sideEffect: tool.sideEffect,
          }).decision
        : 'unknown';

    const nextStep: ContinuationNextStep = {
      index: this.completedToolCalls + 1,
      toolName: tool.name,
      sideEffect: tool.sideEffect,
      usesSnapshotRef: typeof params.ref === 'string',
    };

    const decision = evaluateRunContinuation({
      task: { conversationId: this.currentConversationId, runId: 'live-run' },
      record: {
        conversationId: this.currentConversationId,
        runId: 'live-run',
        status: 'interrupted',
        continuity: checkpoint,
      },
      activeExecutor: null,
      liveTab: {
        exists: true,
        tabId,
        windowId: livePage.windowId,
        url: livePage.url,
        ...(livePage.title ? { title: livePage.title } : {}),
        status: 'valid',
      },
      nextStep,
      readOnlyMode: this.guardrailContext.readOnlyMode === true,
      sitePolicyDecision: policyDecision,
      permissionFingerprintNow: this.currentPermissionFingerprint(),
    });

    if (decision.action === 'resume') {
      this.applyVerifiedPageNavigation(tabId, livePage.url, livePage.title);
      // 跨站核验成功后，本运行剩余步骤持续只读（工具过滤 + Guardrail 双保险）；
      // 并要求后续若使用快照 ref 必须先重新获取当前文档的新快照。
      this.enforceReadOnlyRemainder();
      this.crossSiteContinuationActive = true;
      return { valid: true };
    }

    this.notifyPageTaskPause(decision.pause);
    return {
      valid: false,
      reason:
        `目标已跳转到其他站点，但跨站续跑未通过核验（${decision.pause.reason}）：` +
        '已暂停页面任务，请核对最后进度后重新验证或继续。',
    };
  }

  /** 目标失效/受限时构造暂停信息并通知引擎，随后仍返回工具错误（fail closed） */
  private pauseForInvalidPageTarget(
    tabId: number,
    reason: PageTaskPauseInfo['reason'],
    canResume = false,
  ): void {
    const expectedTab = this.expectedPageTab(tabId);
    const originTab = expectedTab
      ? {
          tabId,
          windowId:
            expectedTab.windowId ??
            (this.pageTarget?.tabId === tabId
              ? this.pageTarget.windowId
              : (this.expectedNavigation?.windowId ?? 0)),
          displayUrl: sanitizeDisplayUrl(expectedTab.url) ?? '',
        }
      : undefined;
    this.notifyPageTaskPause(
      createPageTaskPauseInfo(reason, this.currentContinuityCheckpoint(originTab), canResume),
    );
  }

  /**
   * 运行级核验（所有工具执行前）：若存在预期导航，则核对实时目标标签身份/窗口/
   * 完整目标摘要；同站改道或异常重定向同样暂停。跨站首次到达时按只读下一步判定，
   * 成功后剩余步骤持续只读。同时禁止复用旧文档/旧快照的 ref。
   */
  private async verifyExpectedNavigationForTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Promise<PageTargetToolCheck> {
    if (typeof params.ref === 'string') {
      if (!this.freshSnapshotReady || this.pageDocumentDirty) {
        return {
          valid: false,
          reason:
            '旧页面快照 ref 已失效（页面已导航/快照已变化），请先重新调用 page_snapshot；不会复用旧快照 ref。',
        };
      }
    }
    const expected = this.expectedNavigation;
    if (!expected) return { valid: true };
    const runtime = this.pageTargetRuntime;
    if (!runtime) {
      const pause = createPageTaskPauseInfo(
        'target-unverified',
        this.currentContinuityCheckpoint(),
        false,
      );
      this.notifyPageTaskPause(pause);
      return { valid: false, reason: '无法核验预期导航目标，已暂停页面任务。' };
    }
    let live: PageTargetTabsResult;
    try {
      live = await runtime.verifyTabs([expected.tabId]);
    } catch (err) {
      const pause = createPageTaskPauseInfo(
        'target-unverified',
        this.currentContinuityCheckpoint(),
        false,
      );
      this.notifyPageTaskPause(pause);
      return {
        valid: false,
        reason: `无法核验预期导航目标：${err instanceof Error ? err.message : '通信失败'}`,
      };
    }
    const item = live.tabs.find((tab) => tab.tabId === expected.tabId);
    if (!item || item.status === 'missing' || !item.page) {
      this.pauseForInvalidPageTarget(expected.tabId, 'target-missing');
      return { valid: false, reason: '预期导航目标标签页已关闭' };
    }
    if (item.status === 'untrustedWindow') {
      this.pauseForInvalidPageTarget(expected.tabId, 'target-unverified');
      return { valid: false, reason: '预期导航目标不属于当前发起窗口' };
    }
    if (item.status === 'restricted') {
      this.pauseForInvalidPageTarget(expected.tabId, 'restricted-page');
      return { valid: false, reason: '预期导航目标页面不可操作' };
    }
    if (item.page.windowId !== expected.windowId) {
      this.pauseForInvalidPageTarget(expected.tabId, 'target-moved');
      return { valid: false, reason: '预期导航目标已移到其他窗口' };
    }
    if (!matchesExpectedNavigation(expected, item.page.url)) {
      this.pauseForInvalidPageTarget(expected.tabId, 'unexpected-navigation', true);
      return {
        valid: false,
        reason: '页面已改道或重定向到非预期地址，已暂停页面任务，请核对后重新验证。',
      };
    }
    if (this.crossSiteContinuationActive) return { valid: true };

    const expectedTab = this.expectedPageTab(expected.tabId);
    const fromDisplay = expected.fromDisplayUrl || sanitizeDisplayUrl(expectedTab?.url ?? '') || '';
    const fromSite = fromDisplay ? resolveSiteFromUrl(fromDisplay) : undefined;
    const toSite = resolveSiteFromUrl(item.page.url);
    const crossesSite =
      !fromSite || !toSite || fromSite.key !== toSite.key || expected.toolName === 'tab_open';
    if (!crossesSite) {
      // 同站导航核验通过后同步目标 URL/标题，后续核验与来源引用使用最新页面身份。
      this.applyVerifiedPageNavigation(expected.tabId, item.page.url, item.page.title);
      return { valid: true };
    }
    return this.verifyCrossSitePageContinuation(tool, params, expected.tabId, item.page);
  }

  /**
   * 审批与执行前核验页面工具的真实目标：
   * tabId/tabIds 必须来自显式目标、用户选择或本运行新开的标签，且窗口/站点未漂移。
   */
  private async verifyPageToolTargets(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Promise<PageTargetToolCheck> {
    if (tool.category !== 'page') return { valid: true };

    const runtime = this.pageTargetRuntime;
    if (!runtime) return { valid: true };

    const tabIds = collectPageToolTabIds(tool, params, this.pageTarget);
    if (tabIds.length === 0) {
      const properties = tool.schema?.properties ?? {};
      const requiresTab =
        Object.prototype.hasOwnProperty.call(properties, 'tabId') ||
        Object.prototype.hasOwnProperty.call(properties, 'tabIds');
      return requiresTab ? { valid: false, reason: '未选定网页操作目标' } : { valid: true };
    }

    let live: PageTargetTabsResult;
    try {
      live = await runtime.verifyTabs(tabIds);
    } catch (err) {
      return {
        valid: false,
        reason: `无法核验页面标签：${err instanceof Error ? err.message : '通信失败'}`,
      };
    }
    const byId = new Map(live.tabs.map((item) => [item.tabId, item]));

    for (const tabId of tabIds) {
      const expected = this.expectedPageTab(tabId);
      if (!expected) {
        return {
          valid: false,
          reason: `标签页 ${tabId} 不在本轮显式目标、用户选择或本次运行新开的标签中`,
        };
      }

      if (this.pageTarget?.tabId === tabId) {
        try {
          const targetCheck = await runtime.verifyTarget(this.pageTarget);
          // navigated 交由下方跨站核验统一判定预期导航/改道；其余失效直接暂停。
          if (targetCheck.status !== 'valid' && targetCheck.status !== 'navigated') {
            const pauseReason: PageTaskPauseInfo['reason'] =
              targetCheck.status === 'missing'
                ? 'target-missing'
                : targetCheck.status === 'moved'
                  ? 'target-moved'
                  : targetCheck.status === 'restricted'
                    ? 'restricted-page'
                    : 'target-unverified';
            this.pauseForInvalidPageTarget(tabId, pauseReason);
            return {
              valid: false,
              reason: `网页操作目标已失效（${describePageTargetIssue(targetCheck.status)}）`,
            };
          }
        } catch (err) {
          this.pauseForInvalidPageTarget(tabId, 'target-unverified');
          return {
            valid: false,
            reason: `无法核验网页操作目标：${err instanceof Error ? err.message : '通信失败'}`,
          };
        }
      }

      const item = byId.get(tabId);
      if (!item) {
        return { valid: false, reason: `标签页 ${tabId} 不在本轮核验结果中` };
      }
      if (item.status === 'missing') {
        this.pauseForInvalidPageTarget(tabId, 'target-missing');
        return { valid: false, reason: `目标标签页 ${tabId} 已关闭` };
      }
      if (item.status === 'untrustedWindow') {
        this.pauseForInvalidPageTarget(tabId, 'target-unverified');
        return { valid: false, reason: `标签页 ${tabId} 不属于当前发起窗口` };
      }
      if (item.status === 'restricted') {
        this.pauseForInvalidPageTarget(tabId, 'restricted-page');
        return { valid: false, reason: `目标标签页 ${tabId} 页面不可操作` };
      }
      if (!item.page) {
        this.pauseForInvalidPageTarget(tabId, 'target-missing');
        return { valid: false, reason: `目标标签页 ${tabId} 已关闭` };
      }
      if (expected.windowId !== undefined && item.page.windowId !== expected.windowId) {
        this.pauseForInvalidPageTarget(tabId, 'target-moved');
        return { valid: false, reason: `标签页 ${tabId} 已移到其他窗口` };
      }

      const expectedSite = expected.url ? resolveSiteFromUrl(expected.url) : undefined;
      const currentSite = resolveSiteFromUrl(item.page.url);
      if (!expectedSite || !currentSite || expectedSite.key !== currentSite.key) {
        if (expectedSite && currentSite && this.expectedNavigation?.tabId === tabId) {
          const check = await this.verifyCrossSitePageContinuation(tool, params, tabId, item.page);
          if (!check.valid) return check;
          continue;
        }
        if (this.pageTarget?.tabId === tabId) {
          // 没有可核实的预期导航：改道/异常重定向，暂停并保留最后进度。
          this.pauseForInvalidPageTarget(tabId, 'unexpected-navigation', true);
        }
        return { valid: false, reason: `标签页 ${tabId} 已跳转到其他站点` };
      }
    }

    return { valid: true };
  }

  /** 记录 Agent 新开标签，供后续页面操作核验为可证明目标。 */
  private rememberOpenedTab(record: ToolCallRecord): void {
    const opened = extractOpenedAgentTab(record);
    if (!opened) return;
    this.openedTabs.set(opened.tabId, {
      ...(opened.windowId !== undefined ? { windowId: opened.windowId } : {}),
      url: opened.url ?? '',
      ...(opened.title ? { title: opened.title } : {}),
    });
  }

  /**
   * 解析 siteScoped 工具的目标站点：
   * url 参数优先；页面工具只使用显式目标/用户选择/本运行新开的标签；
   * 其他工具保留运行起点快照的显式 tabId → bound tab → active tab 解析。
   * 无法解析时返回 undefined（交给策略层 fail closed）。
   */
  private resolveSiteForTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): SiteContext | undefined {
    if (!tool.siteScoped) return undefined;

    // cookies 只按显式 url/domain 解析，不回退到标签页：批准站点必须等于实际读取范围。
    if (tool.category === 'cookies') {
      return resolveCookieSiteFromParams(params);
    }

    if (typeof params.url === 'string') {
      return resolveSiteFromUrl(params.url);
    }

    const tab = this.resolveTabForTool(params, tool);
    return tab?.url ? resolveSiteFromUrl(tab.url) : undefined;
  }

  /** 页面/WebMCP 结果总是带 source（无法解析 URL 时为空串），确保模型副本始终被包裹。 */
  private resolveSourceForTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): ToolResultSource | undefined {
    if (tool.category !== 'page') return undefined;

    // 多标签读取没有单一来源页：顶层 source 留空，逐项来源由工具结果内的 source 提供。
    if (Array.isArray(params.tabIds)) {
      return {
        url: '',
        fetchedAt: Date.now(),
        markerNonce: createMarkerNonce(),
      };
    }

    const directUrl = typeof params.url === 'string' ? params.url : undefined;
    const tab = directUrl ? undefined : this.resolveTabForTool(params);
    const tabId = tab?.id ?? (typeof params.tabId === 'number' ? params.tabId : undefined);
    return {
      url: directUrl ?? tab?.url ?? '',
      ...(tab?.title ? { title: tab.title } : {}),
      ...(typeof tabId === 'number' ? { tabId } : {}),
      fetchedAt: Date.now(),
      markerNonce: createMarkerNonce(),
    };
  }

  /**
   * 解析运行摘要用的低敏目标：优先结果 source（页面工具），否则用运行起点
   * 标签快照的 title/url。只返回 title/url/tabId，绝不带参数或页面内容。
   */
  private resolveSummaryTarget(record: ToolCallRecord): RunSummaryTarget | undefined {
    const source = record.result?.source;
    const paramsTabId = typeof record.params.tabId === 'number' ? record.params.tabId : undefined;
    const tabId = source?.tabId ?? paramsTabId;
    const context = this.currentBrowserContext;
    const activeTab = context?.activeTab;
    const tab =
      tabId === undefined
        ? undefined
        : activeTab?.id === tabId
          ? activeTab
          : context?.currentWindow.tabs.find((item) => item.id === tabId);
    const title = source?.title ?? tab?.title;
    const url = source?.url || tab?.url;
    if (!title && !url && tabId === undefined) return undefined;
    return {
      ...(title ? { title } : {}),
      ...(url ? { url } : {}),
      ...(tabId !== undefined ? { tabId } : {}),
    };
  }

  /** 从本次运行记录派生低敏摘要（#405）：无步骤且无工具调用时不生成。 */
  private buildRunSummary(input: {
    outcome: RunSummaryOutcome;
    steps: number;
    toolCalls: readonly ToolCallRecord[];
    durationMs: number;
    tokenUsage?: { prompt: number; completion: number };
  }): RunSummary | undefined {
    return buildRunSummary({
      ...input,
      getToolFacts: (toolName) => {
        const tool = this.toolRegistry.getTool(toolName);
        return tool ? { riskLevel: tool.riskLevel, sideEffect: tool.sideEffect } : undefined;
      },
      getDurationMs: (toolCallId) => (toolCallId ? this.toolDurations.get(toolCallId) : undefined),
      getTarget: (record) => this.resolveSummaryTarget(record),
    });
  }

  private get tools(): AdapterTools {
    const all: AdapterTools = {
      ...this.toolExecutor.getTools(),
      [DISCOVERY_TOOL_NAME]: this.createDiscoveryTool(),
      [TASK_PROPOSE_PLAN_TOOL_NAME]: createTaskProposePlanTool(),
      [TASK_REQUEST_HANDOVER_TOOL_NAME]: this.createHandoverTool(),
    };
    if (!this.continuationOnlyReadOnly) return all;
    // 只读续跑不把导航/写入/破坏性工具暴露给模型，降低误重放概率；
    // 真正的执行闸门仍在 Guardrail 的 runReadOnly 上（fail closed）。
    return Object.fromEntries(
      Object.entries(all).filter(([name]) => {
        const definition = this.toolRegistry.getTool(name);
        return !definition || definition.sideEffect === 'none';
      }),
    );
  }

  /** 常驻元工具：模型按需请求额外工具类别；只由选择器在权限上限内合并。 */
  private createDiscoveryTool(): AISdkTool {
    return {
      description:
        '按需请求额外的工具类别。仅当当前任务需要尚未提供的工具域时调用；只会合并当前已授权且可用的类别，不会扩大权限。',
      inputSchema: jsonSchemaToZod({
        type: 'object',
        properties: {
          categories: {
            type: 'array',
            items: {
              type: 'string',
              enum: TOOL_CATEGORY_NAMES,
            },
            description: '需要追加的工具类别',
          },
        },
        required: ['categories'],
      }),
      execute: async (input: { categories: string[] }) =>
        this.toolSelector.requestCategories(input.categories),
    } as AISdkTool;
  }

  /**
   * 常驻元工具：请求用户接管登录/2FA/验证码等步骤。
   * 只暂停工具循环，不执行浏览器动作；目标标签信息来自运行起点快照，
   * 只用于接管卡展示与切换，不进入模型上下文。
   */
  private createHandoverTool(): AISdkTool {
    return createTaskRequestHandoverTool({
      getCallback: () => this.handoverCallback,
      getAbortSignal: () => this.abortController?.signal,
      resolveTarget: (params) => this.resolveHandoverTarget(params.tabId),
      onSettled: (status: HandoverToolStatus) => {
        if (status.status !== 'completed') this.markHandoverCancelled();
      },
    });
  }

  /** 解析接管目标：显式 tabId → 运行起点绑定标签页 → 运行起点活动标签页。 */
  private resolveHandoverTarget(
    explicitTabId: number | undefined,
  ): Pick<HandoverRequest, 'tabId' | 'windowId' | 'tabTitle' | 'tabUrl'> {
    const context = this.currentBrowserContext;
    const tabId = explicitTabId ?? this.boundTabId ?? context?.activeTab?.id;
    if (tabId === undefined) return {};

    const activeTab = context?.activeTab;
    if (activeTab?.id === tabId) {
      return {
        tabId,
        windowId: activeTab.windowId,
        tabTitle: activeTab.title,
        tabUrl: activeTab.url,
      };
    }

    const tab = context?.currentWindow.tabs.find((item) => item.id === tabId);
    if (!tab) return { tabId };
    return {
      tabId,
      ...(context?.currentWindow.id !== undefined ? { windowId: context.currentWindow.id } : {}),
      ...(tab.title ? { tabTitle: tab.title } : {}),
      ...(tab.url ? { tabUrl: tab.url } : {}),
    };
  }

  /** 接管取消/超时后关闭本次运行的变更类工具；只读路径仍可继续。 */
  private markHandoverCancelled(): void {
    this.guardrailContext = { ...this.guardrailContext, handoverCancelled: true };
  }

  // ─── IAgentRuntime 接口 ──────────────────────────────

  abort(): void {
    this.abortController?.abort();
    this.abortController = null;
    this._agent = null;
  }

  /** 计划批准/修订后更新 run 级上下文；不影响工具集与站点持久策略。 */
  setApprovedPlan(plan: AgentPlan | null): void {
    const next = isApprovedPlan(plan) ? plan : null;
    // 新计划批准后重置「缺计划」重试计数，避免历史拦截触发停止
    if (next) this.planGateFailures = 0;
    this.guardrailContext = { ...this.guardrailContext, approvedPlan: next };
  }

  /** 每轮运行起点读取当前 Jev 配置，避免依赖启动时一次性缓存。 */
  private async refreshJevSettings(): Promise<void> {
    if (!this.loadJevSettings) return;
    try {
      const settings = await this.loadJevSettings();
      if (settings) this.jevSettings = settings;
    } catch (err) {
      console.warn('[Jev] 读取 Jev 配置失败，沿用上次配置', err);
    }
  }

  /**
   * 按当前 Jev 配置门控 tab_classify 注册：
   * - 仅 enabled && apiKey.trim() 时注册；
   * - 无 key / 关闭时移除，下一次运行生效；
   * - 工具实例每次运行重建，绑定当前 abort signal 与配置读取。
   */
  private refreshTabClassifyState(): void {
    const enabled = this.jevSettings.enabled === true && this.jevSettings.apiKey.trim().length > 0;
    const existing = this.toolRegistry.getTool(TAB_CLASSIFY_TOOL_NAME);
    if (!enabled || !this.rpc) {
      if (existing && this.toolRegistry.removeTool) {
        this.toolRegistry.removeTool(TAB_CLASSIFY_TOOL_NAME);
        this.toolExecutor.invalidate();
      }
      return;
    }
    const tool = createTabClassifyTool(this.rpc, {
      getJevSettings: async () => this.jevSettings,
      getAbortSignal: () => this.abortController?.signal,
    });
    if (this.toolRegistry.setTool) {
      this.toolRegistry.setTool(tool);
    } else if (!existing) {
      this.toolRegistry.register(tool);
    }
    this.toolExecutor.invalidate();
  }

  /**
   * 每轮运行起点重建 code_run 工具：可调用只读工具清单按当前 Guardrail 上下文
   * （权限/Expert/只读）生成，执行时仍按同一白名单二次校验。
   */
  private refreshCodeRunTool(): void {
    const tool = createCodeRunTool({
      listCallableTools: () => this.toolSelector.getBaseTools().filter(isCodeModeCallableTool),
      callTool: async (name, args) => {
        const callable = this.toolSelector
          .getBaseTools()
          .some((item) => item.name === name && isCodeModeCallableTool(item));
        if (!callable) {
          return {
            ok: false,
            code: 'unavailable-tool',
            error: `工具不在当前运行的只读白名单中: ${name}`,
          };
        }
        return this.toolExecutor.executeCodeModeTool(name, args);
      },
      getAbortSignal: () => this.abortController?.signal,
    });
    if (this.toolRegistry.setTool) {
      this.toolRegistry.setTool(tool);
    } else if (!this.toolRegistry.getTool('code_run')) {
      this.toolRegistry.register(tool);
    }
    this.toolExecutor.invalidate();
  }

  /**
   * 每轮运行起点刷新技能目录与 skill/skill_run 工具定义：
   * - 设置启停变更下一次运行生效；
   * - 无可用技能时不注册 skill 工具，但 skill_run 作为核心工具始终注册；
   * - 工具实例每次运行重建，激活去重集合随 run 隔离。
   */
  private async refreshSkillState(input: AgentRunInput): Promise<void> {
    let rawSkills: readonly Skill[] | undefined;
    if (input.skills !== undefined) {
      rawSkills = input.skills;
    } else if (this.skillStore) {
      try {
        rawSkills = await this.skillStore.getEnabled();
      } catch (err) {
        console.warn('[Skills] 读取已启用技能失败，本次运行按无技能处理', err);
        rawSkills = [];
      }
    }
    if (rawSkills === undefined) {
      this.runSkills = [];
      return;
    }
    this.runSkills = resolveEffectiveSkills(rawSkills);
    if (!this.skillStore) return;

    const skillRunTool = createSkillRunTool(this.skillStore, {
      getAbortSignal: () => this.abortController?.signal,
    });
    if (this.toolRegistry.setTool) {
      this.toolRegistry.setTool(skillRunTool);
    } else if (!this.toolRegistry.getTool('skill_run')) {
      this.toolRegistry.register(skillRunTool);
    }

    if (this.runSkills.length > 0) {
      const tool = createSkillTool(this.skillStore, { skills: this.runSkills });
      if (this.toolRegistry.setTool) {
        this.toolRegistry.setTool(tool);
      } else if (!this.toolRegistry.getTool('skill')) {
        this.toolRegistry.register(tool);
      }
    } else if (this.toolRegistry.removeTool) {
      this.toolRegistry.removeTool('skill');
    }
    this.toolExecutor.invalidate();
  }

  async run(input: AgentRunInput): Promise<AgentRunOutput & AgentRunInterruption> {
    console.debug('[ToolLoopAdapter] run() 开始', { conversationId: input.conversationId });
    this.abortController = new AbortController();
    this.currentConversationId = input.conversationId;
    // buildMessages 在 ensureAgentCreated 之前就会读取数据外发策略，先同步 YOLO 开关。
    this.guardrailContext = {
      ...this.guardrailContext,
      yoloMode: this.agentConfig.yoloMode === true,
    };
    this.runCallbacks = input.callbacks;
    this.dataGrantCallback = input.callbacks?.onRequestDataGrant;
    this.handoverCallback = input.callbacks?.onRequestHandover;
    // 只绑定用户显式选定并已核验的目标；活动标签页仅用于展示“当前页”，不是默认操作对象。
    this.pageTarget = input.pageTarget;
    this.boundTabId = input.pageTarget?.tabId;
    this.selectedTabs = input.selectedTabs ?? [];
    this.openedTabs.clear();
    this.currentBrowserContext = input.browserContext;
    this.grantedPermissions = input.grantedPermissions ?? [];
    const readonlyContinuation =
      input.continuation !== undefined && input.continuation.approvedPlan === undefined;
    this.continuationOnlyReadOnly = readonlyContinuation;
    this.pagePauseNotified = false;
    const previousContinuity = input.continuation?.previous;
    this.expectedNavigation = previousContinuity?.expectedNavigation
      ? { ...previousContinuity.expectedNavigation }
      : undefined;
    this.lastCompletedTool = previousContinuity?.lastCompletedTool
      ? { ...previousContinuity.lastCompletedTool }
      : undefined;
    this.completedToolCalls = previousContinuity?.completedToolCalls ?? 0;
    this.permissionFingerprint = previousContinuity?.permissionFingerprint;
    // 续跑与导航后的文档都要求重新获取新快照，旧 ref 一律不可复用。
    this.pageDocumentDirty = input.continuation !== undefined;
    this.freshSnapshotReady = false;
    this.crossSiteContinuationActive = previousContinuity?.expectedNavigation !== undefined;
    // 运行摘要的计时/步数/工具耗时基线：每次 run 重置
    const runStartedAt = Date.now();
    let stepCount = 0;
    this.toolDurations.clear();
    this.circuitBreaker.reset();
    this.duplicateGuard.reset();
    this.toolSelector.reset();
    this.sourceRegistry.reset();
    // 运行级可变状态以 guardrailContext 为唯一权威，每次 run 起点重置，避免跨 run 泄漏
    this.guardrailContext = {
      ...this.guardrailContext,
      suspiciousContentSeen: false,
      handoverCancelled: false,
      approvedPlan: isApprovedPlan(this.agentConfig.approvedPlan)
        ? this.agentConfig.approvedPlan
        : null,
    };
    this.planGateFailures = 0;
    this.budgetStop = null;
    await this.refreshJevSettings();
    this.refreshTabClassifyState();
    await this.refreshSkillState(input);
    this.runDeadline =
      Date.now() + (this.agentConfig.maxRunDurationMs ?? DEFAULT_MAX_RUN_DURATION_MS);
    const toolCalls: ToolCallRecord[] = [];
    const persistenceTasks: Promise<void>[] = [];
    // 本次输入的唯一身份：用于重建历史时排除「已落库的本轮输入」，
    // 而不是按文本比较（相同文本的上一条用户消息必须保留）。
    const currentUserMessageId = input.userMessageId ?? crypto.randomUUID();
    // 步骤落库串行链：onStepFinish 可能连续触发且不等待返回的 Promise，
    // 必须保证前一步整批写完再写下一步，否则时间戳与步骤顺序会交错。
    let persistenceChain: Promise<void> = Promise.resolve();
    const persistStep = (stepResult: StepResult<Record<string, AISdkTool>>) => {
      const task = persistenceChain.then(() =>
        persistStepMessages(this.conversationManager, input.conversationId, stepResult),
      );
      // 单独挂一个消费分支，避免失败在 await 之前变成未处理的 rejection；
      // persistenceTasks 保留原始 Promise，让 run() 最终感知失败。
      persistenceChain = task.catch(() => {});
      persistenceTasks.push(task);
    };

    try {
      console.debug('[ToolLoopAdapter] buildMessages 开始');
      let messages = await this.buildMessages(input, currentUserMessageId);
      const compacted = await this.compactConversationIfNeeded(input, messages);

      // 续跑不新增用户消息：不重发/伪造原请求，也不产生重复聊天气泡。
      if (!input.continuation) {
        await this.conversationManager.addMessage(input.conversationId, {
          id: currentUserMessageId,
          role: 'user',
          content: input.userMessage,
        });
      }
      if (compacted) {
        messages = await this.buildMessages(input, currentUserMessageId);
      }
      console.debug('[ToolLoopAdapter] buildMessages 完成, count:', messages.length);

      console.debug('[ToolLoopAdapter] ensureAgentCreated');
      await this.ensureAgentCreated(input);

      let accumulatedText = '';
      let accumulatedReasoning = '';

      console.debug('[ToolLoopAdapter] agent.stream() 开始');
      const result = await this._agent!.stream({
        messages,
        abortSignal: this.abortController.signal,
        onStepFinish: (stepResult: StepResult<Record<string, AISdkTool>>) => {
          console.debug('[ToolLoopAdapter] onStepFinish', {
            hasText: !!stepResult.text,
            reasoningLen: stepResult.reasoningText?.length ?? 0,
            toolCount: stepResult.toolCalls?.length ?? 0,
          });
          stepCount += 1;
          const firstNewRecord = toolCalls.length;
          recordStepToolCalls(stepResult, toolCalls, input.callbacks?.onToolCall);
          // 来源编号与 Agent 新开标签在结果产生后立即登记，后续步骤可核验为明确目标。
          for (const record of toolCalls.slice(firstNewRecord)) {
            this.sourceRegistry.registerResult(record.result);
            this.rememberOpenedTab(record);
          }
          persistStep(stepResult);
        },
      });

      console.debug('[ToolLoopAdapter] 消费 stream 事件...');
      for await (const part of result.stream) {
        if (part.type === 'text-delta') {
          accumulatedText += part.text;
          input.callbacks?.onStreamChunk?.(part.text);
        } else if (part.type === 'reasoning-delta') {
          accumulatedReasoning += part.text;
          input.callbacks?.onReasoningChunk?.(part.text);
        } else if (part.type === 'error') {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }
      console.debug(
        '[ToolLoopAdapter] stream 消费完成, text:',
        accumulatedText.length,
        'reasoning:',
        accumulatedReasoning.length,
      );

      const finalStep = await result.finalStep;
      // 注意：result.usage 是所有 step 的累计值（多步工具调用会把完整上下文
      // 反复发送，累计可达百万级），不能用于表示"当前上下文占用"。
      // 取最后一步的单步 usage —— 最后一步的 inputTokens 即最近一次请求
      // 发送给 LLM 的完整上下文（系统提示+历史+工具结果）。
      const usage = finalStep.usage ?? (await result.usage);
      // 熔断/预算：loop 已由 stopWhen 提前结束，这里补齐面向用户的停止原因
      const interruption = this.circuitBreaker.tripReason;
      const budgetStop = this.budgetStop as BudgetStop | null;
      const stopNotice = interruption ?? budgetStop;
      const rawAssistantText = finalStep.text || accumulatedText;
      // 渲染/落库前校验 [n]：只保留本轮注册表存在的编号，无效编号降级为普通文本。
      const validated = validateCitations(rawAssistantText, this.sourceRegistry);
      const assistantContent = stopNotice
        ? formatInterruptionMessage(stopNotice, validated.text)
        : validated.text;
      if (stopNotice) {
        input.callbacks?.onStreamChunk?.(
          accumulatedText ? `\n\n${stopNotice.message}` : stopNotice.message,
        );
      }
      await Promise.all(persistenceTasks);
      console.debug('[ToolLoopAdapter] 执行完成', {
        toolCalls: toolCalls.length,
        usage,
        interrupted: interruption?.reason,
        budgetStop: budgetStop?.reason,
        citedSources: validated.cited.length,
      });

      const tokenUsage = usage
        ? { prompt: usage.inputTokens ?? 0, completion: usage.outputTokens ?? 0 }
        : undefined;
      const runSummary = this.buildRunSummary({
        outcome: 'complete',
        steps: stepCount,
        toolCalls,
        durationMs: Date.now() - runStartedAt,
        ...(tokenUsage ? { tokenUsage } : {}),
      });

      await this.conversationManager.addMessage(input.conversationId, {
        id: input.callbacks?.getFinalAssistantMessageId?.() ?? crypto.randomUUID(),
        role: 'assistant',
        content: assistantContent,
        reasoningContent: finalStep.reasoningText || accumulatedReasoning || undefined,
        ...(validated.cited.length > 0 ? { sources: validated.cited } : {}),
        ...(runSummary ? { runSummary } : {}),
      });
      if (runSummary) input.callbacks?.onRunSummary?.(runSummary);

      const output: AgentRunOutput & AgentRunInterruption = {
        finalMessage: assistantContent,
        toolCalls,
        ...(validated.cited.length > 0 ? { sources: validated.cited } : {}),
        tokenUsage,
        ...(runSummary ? { runSummary } : {}),
      };
      if (stopNotice) {
        output.stopReason = 'interrupted';
        if (interruption) output.interruption = interruption;
        if (budgetStop) output.budgetStop = budgetStop;
      }
      return output;
    } catch (err) {
      await Promise.allSettled(persistenceTasks);
      const message = err instanceof Error ? err.message : String(err);
      console.error('[ToolLoopAdapter] run() 异常', {
        errorType: err instanceof Error ? err.name : typeof err,
      });
      const aborted = err instanceof Error && err.name === 'AbortError';
      const runSummary = this.buildRunSummary({
        outcome: aborted ? 'aborted' : 'error',
        steps: stepCount,
        toolCalls,
        durationMs: Date.now() - runStartedAt,
      });
      if (!this.pagePauseNotified) {
        await this.conversationManager.addMessage(input.conversationId, {
          id: input.callbacks?.getFinalAssistantMessageId?.() ?? crypto.randomUUID(),
          role: 'assistant',
          content: message.startsWith('Error:') ? message : `Error: ${message}`,
          ...(runSummary ? { runSummary } : {}),
        });
        // 中止/出错也要让 UI 拿到摘要：内存气泡与落库消息保持一致
        if (runSummary) input.callbacks?.onRunSummary?.(runSummary);
      }
      // 页面暂停收尾不得写普通错误最终消息：保留流式草稿，由宿主标记 interrupted。
      throw err;
    } finally {
      this.abortController = null;
      this.runCallbacks = undefined;
    }
  }

  // ─── 私有方法 ──────────────────────────────────────────

  /** 为 run() 路径创建 agent（带 run() 特有的 onStepFinish 和正确的 guardrail 上下文） */
  private async ensureAgentCreated(input: AgentRunInput): Promise<void> {
    if (this._agent) {
      this._agent = null;
    }
    // 构建并缓存 guardrail 上下文，供 createToolApproval / executeTool / filterResult 共用。
    // 数据授权按会话 + Provider 读取；会话不存在时视为未授权。
    const conversation = await this.conversationManager.get(input.conversationId);
    const previousGuardrailState = this.guardrailContext;
    this.guardrailContext = {
      providerId: this.providerConfig.id,
      isLocal: this.providerConfig.isLocal,
      expertModeEnabled: input.expertModeSettings?.enabled ?? false,
      expertSwitches: input.expertModeSettings?.switches ?? ({} as Record<string, boolean>),
      grantedPermissions: input.grantedPermissions ?? ([] as string[]),
      sensitiveDataGrants: conversation?.sensitiveDataGrants ?? {},
      readOnlyMode: this.agentConfig.readOnlyMode === true,
      yoloMode: this.agentConfig.yoloMode === true,
      sitePolicy: this.agentConfig.sitePolicy,
      // 运行级可变状态沿用 run() 起点已重置/运行中已更新的唯一权威值
      suspiciousContentSeen: previousGuardrailState.suspiciousContentSeen,
      approvedPlan: previousGuardrailState.approvedPlan,
      handoverCancelled: previousGuardrailState.handoverCancelled,
      runReadOnly: this.continuationOnlyReadOnly,
    };
    // code_run 的可调用清单依赖上面的权限/Expert/只读上下文，必须在构建工具前刷新
    this.refreshCodeRunTool();
    const toolCalls: ToolCallRecord[] = [];
    this.abortController = new AbortController();
    this._agent = new ToolLoopAgent({
      model: await this.createModel(),
      maxOutputTokens: this.modelConfig?.defaults?.maxOutputTokens,
      temperature: this.modelConfig?.defaults?.temperature,
      reasoning: mapReasoningEffort(this.agentConfig.reasoningEffort),
      tools: this.tools,
      allowSystemInMessages: true,
      stopWhen: createStopConditions({
        agentConfig: this.agentConfig,
        circuitBreaker: this.circuitBreaker,
        getDeadline: () => this.runDeadline,
        getPlanGateFailures: () => this.planGateFailures,
        setBudgetStop: (stop) => {
          this.budgetStop ??= stop;
        },
      }),
      toolApproval: createToolApprovalHandler({
        guardrail: this.guardrail,
        registry: this.toolRegistry,
        getGuardrailContext: () => this.guardrailContext,
        onRequestApproval: this.onRequestApproval,
        resolveSite: (tool, params) => this.resolveSiteForTool(tool, params),
        resolveSites: (tool, params) => this.resolveSitesForTool(tool, params),
        refreshContext: () => this.refreshSitePolicy(),
        onPlanRequired: () => {
          this.planGateFailures += 1;
        },
        verifyPageToolTargets: (tool, params) => this.verifyPageToolTargets(tool, params),
        listCodeModeTools: () => this.toolSelector.getBaseTools().filter(isCodeModeCallableTool),
      }),
      prepareStep: async ({ messages, stepNumber, model }) => {
        console.debug(
          '[ToolLoopAdapter] prepareStep step:',
          stepNumber,
          'totalTools:',
          Object.keys(this.tools).length,
        );
        let toolFilter = await this.toolSelector.classifyAndFilter(messages, stepNumber, model);
        if (this.continuationOnlyReadOnly) {
          // 只读续跑/跨站后续跑：在模型可见工具集上再次过滤，与 Guardrail runReadOnly 双保险。
          const allowedNames = new Set(Object.keys(this.tools));
          const requested = toolFilter.activeTools ?? Object.keys(this.tools);
          toolFilter = {
            ...toolFilter,
            activeTools: requested.filter((name) => allowedNames.has(name)),
          };
        }
        const prunedMessages = pruneContextIfNeeded({
          messages,
          agentConfig: this.agentConfig,
          toolRegistry: this.toolRegistry,
          maxOutputTokens:
            input.modelConfig?.defaults?.maxOutputTokens ??
            this.modelConfig?.defaults?.maxOutputTokens ??
            this.modelConfig?.limit?.output ??
            0,
        });
        // 本轮已产生的来源编号表只在模型副本中出现，并随新结果替换而不是累积。
        const baseMessages = prunedMessages ?? messages;
        const messagesWithSources =
          this.sourceRegistry.size > 0
            ? injectSourceReferences(baseMessages, this.sourceRegistry.getSources())
            : baseMessages;
        const result = {
          ...(messagesWithSources !== messages ? { messages: messagesWithSources } : {}),
          ...toolFilter,
        };
        console.debug('[ToolLoopAdapter] prepareStep result:', {
          activeTools: result.activeTools?.length ?? 'all',
          contextManaged: !!prunedMessages,
        });
        return result;
      },
      onStepFinish: (stepResult: StepResult<Record<string, AISdkTool>>) => {
        recordStepToolCalls(stepResult, toolCalls);
      },
    });
  }

  /** 计算会话当前最高敏感级（工具结果 + 摘要 + 回退工具定义）。 */
  private collectSensitivity(conversation: Conversation): SensitivityLevel {
    return collectConversationSensitivity(conversation, (toolName) => {
      const tool = this.toolRegistry.getTool(toolName);
      return tool ? normalizeSensitivity(tool.resultSensitivity) : undefined;
    });
  }

  /**
   * 发送时数据策略：低敏感直接放行；本地连接放行；
   * 远程 sensitive 需要 (conversation, provider) 授权；critical 一律拒绝。
   */
  private async ensureDataEgressAllowed(
    sensitivity: SensitivityLevel,
    purpose: DataGrantRequest['purpose'],
    preview?: EgressPreview,
  ): Promise<'once' | 'session'> {
    if (this.guardrailContext.yoloMode === true) return 'session';
    if (sensitivity === 'low') return 'session';

    const conversation = await this.conversationManager.get(this.currentConversationId);
    if (!conversation) {
      throw new DataEgressBlockedError('会话不存在，无法执行数据外发策略');
    }
    const grants = conversation.sensitiveDataGrants ?? {};
    const decision = evaluateDataEgress({
      sensitivity,
      connection: {
        providerId: this.providerConfig.id,
        isLocal: this.providerConfig.isLocal,
      },
      grants,
    });
    if (decision.allowed) return 'session';
    if (!decision.requiresGrant) {
      throw new DataEgressBlockedError(decision.reason);
    }
    if (!this.dataGrantCallback) {
      throw new DataEgressBlockedError(decision.reason);
    }

    const answer = await this.dataGrantCallback({
      providerId: this.providerConfig.id,
      providerName: this.providerConfig.name,
      sensitivity: normalizeSensitivity(sensitivity),
      reason: decision.reason,
      purpose,
      ...(preview ? { preview } : {}),
    });
    if (answer === 'deny') {
      throw new DataEgressBlockedError('已拒绝向远程 Provider 发送敏感数据');
    }
    if (answer === 'once') return 'once';

    const nextGrants = {
      ...grants,
      [this.providerConfig.id]: { grantedAt: Date.now() },
    };
    await this.conversationManager.update(this.currentConversationId, {
      sensitiveDataGrants: nextGrants,
    });
    this.guardrailContext.sensitiveDataGrants = nextGrants;
    return 'session';
  }

  /** 构建初始 messages */
  private async buildMessages(
    input: AgentRunInput,
    currentUserMessageId: string,
  ): Promise<ModelMessage[]> {
    const messages: ModelMessage[] = [];

    // 1. 静态 system prompt（保持前缀稳定以命中 provider prompt cache）
    messages.push({
      role: 'system',
      content: buildSystemMessageContent(
        this.agentConfig.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT,
        input.browserEnv,
      ),
    });
    if (this.agentConfig.readOnlyMode) messages.push(buildReadOnlyMessage());
    // 1a. 动态技能目录：仅已启用生效技能，位于静态前缀之后；无技能时省略。
    const skillCatalog = buildSkillCatalogMessage(this.runSkills);
    if (skillCatalog) messages.push(skillCatalog);
    // 2. 动态浏览器上下文（放在静态前缀之后，变化不影响缓存命中）
    messages.push(buildBrowserContextMessage(input.browserContext));
    // 2a. 本轮显式网页目标；没有目标时明确禁止猜测活动标签页。
    messages.push(buildPageTargetMessage(input.pageTarget));
    // 2b. 输入框 @ 显式选择的标签页：仅本轮，取消选择后不会残留。
    if (input.selectedTabs && input.selectedTabs.length > 0) {
      messages.push(buildSelectedTabsMessage(input.selectedTabs));
    }

    // 2. Conversation summary
    const conversation = await this.conversationManager.get(input.conversationId);
    if (conversation) {
      await this.ensureDataEgressAllowed(this.collectSensitivity(conversation), 'chat');
    }
    if (conversation?.summary) {
      messages.push({
        role: 'system',
        content: `## 对话摘要\n${conversation.summary}`,
      });
      // 上下文压缩保留已激活技能内容（免裁剪）：从被摘要覆盖的历史中提取并重新注入。
      const preservedMessage = buildPreservedSkillsMessage(
        extractActivatedSkills(conversation.messages, conversation.summaryUpToIndex ?? 0),
      );
      if (preservedMessage) messages.push(preservedMessage);
    }

    // 3. 摘要之后的完整历史；上下文裁剪交给 AI SDK prepareStep。
    // #233：配对与歧义判定必须在完整 conversation.messages 上完成，窗口只裁剪
    // 输出。先按 summaryUpToIndex 切片会让边界处的调用/结果彼此丢失，重复 ID
    // 的旧结果也会因为看不到窗口外的调用而被误配。
    const allMessages = conversation
      ? conversation.messages
      : await this.conversationManager.getRecentMessages(
          input.conversationId,
          Number.MAX_SAFE_INTEGER,
        );
    // summaryUpToIndex 始终按原始 messages 下标解释（与写入时一致）；
    // 没有会话时（备用读取路径）从 0 开始。
    const visibleFrom = conversation?.summaryUpToIndex ?? 0;
    const { messages: rebuiltHistory } = reconstructToolProtocol(allMessages, { visibleFrom });
    // 压缩后重建时本轮输入可能已落库（#232 保证它总是最后一行，且在窗口内）：
    // 按本次输入的唯一 ID 排除，再统一在末尾追加一次。排除发生在窗口裁剪之后，
    // 不改动 visibleFrom 对原始下标的解释。不能按文本比较——上一条同文用户消息
    // 是真实历史。
    const history = rebuiltHistory.filter((message) => message.id !== currentUserMessageId);
    const toolNames = new Map<string, string>();
    for (const msg of history) {
      if (msg.role !== 'assistant') continue;
      for (const toolCall of msg.toolCalls ?? []) {
        toolNames.set(toolCall.id, toolCall.name);
      }
    }
    for (const msg of history) {
      messages.push(toModelMessage(msg, toolNames.get(msg.toolCallId ?? '')));
    }

    // 4. 本轮输入始终追加且只追加一次；续跑改为系统说明（不重发用户消息）
    if (input.continuation?.approvedPlan) {
      messages.push({
        role: 'system',
        content: buildPlanContinuationPrompt(input.continuation.approvedPlan),
      });
    } else if (input.continuation) {
      messages.push({
        role: 'system',
        content: buildContinuationPrompt(input.continuation),
      });
    } else {
      messages.push({
        role: 'user',
        content: input.userMessage,
      });
    }

    return messages;
  }

  private async compactConversationIfNeeded(
    input: AgentRunInput,
    messages: ModelMessage[],
  ): Promise<boolean> {
    const maxOutputTokens =
      input.modelConfig?.defaults?.maxOutputTokens ??
      input.modelConfig?.limit?.output ??
      this.modelConfig?.defaults?.maxOutputTokens ??
      this.modelConfig?.limit?.output ??
      0;
    const budget = calculateContextBudget(
      this.agentConfig.contextWindowTokens,
      maxOutputTokens,
      this.agentConfig.tokenBudgetMargin,
    );
    if (estimateContextTokens(messages, this.toolRegistry) < budget.triggerTokens) return false;

    const pending = conversationCompactions.get(input.conversationId);
    if (pending) return pending;

    const compaction = this.compactConversation(input, budget, maxOutputTokens);
    conversationCompactions.set(input.conversationId, compaction);
    try {
      return await compaction;
    } finally {
      if (conversationCompactions.get(input.conversationId) === compaction) {
        conversationCompactions.delete(input.conversationId);
      }
    }
  }

  private async compactConversation(
    input: AgentRunInput,
    budget: ReturnType<typeof calculateContextBudget>,
    maxOutputTokens: number,
  ): Promise<boolean> {
    const conversation = await this.conversationManager.get(input.conversationId);
    if (!conversation) return false;

    const desiredSummaryTokens = Math.max(
      256,
      Math.min(2_000, Math.floor(budget.usableTokens * 0.05)),
    );
    const summaryOutputTokens =
      maxOutputTokens > 0 ? Math.min(desiredSummaryTokens, maxOutputTokens) : desiredSummaryTokens;
    const skillCatalog = buildSkillCatalogMessage(this.runSkills);
    const fixedMessages: ModelMessage[] = [
      {
        role: 'system',
        content: buildSystemMessageContent(
          this.agentConfig.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT,
          input.browserEnv,
        ),
      },
      ...(this.agentConfig.readOnlyMode ? [buildReadOnlyMessage()] : []),
      ...(skillCatalog ? [skillCatalog] : []),
      buildBrowserContextMessage(input.browserContext),
      buildPageTargetMessage(input.pageTarget),
      input.continuation?.approvedPlan
        ? { role: 'system', content: buildPlanContinuationPrompt(input.continuation.approvedPlan) }
        : input.continuation
          ? { role: 'system', content: buildContinuationPrompt(input.continuation) }
          : { role: 'user', content: input.userMessage },
    ];
    const rawTargetTokens = Math.max(
      1,
      budget.targetTokens -
        estimateContextTokens(fixedMessages, this.toolRegistry) -
        summaryOutputTokens,
    );
    const startIndex = conversation.summaryUpToIndex ?? 0;
    const cutoff = selectSummaryCutoff(
      conversation.messages,
      startIndex,
      rawTargetTokens,
      RECENT_TURNS_TO_KEEP,
    );
    if (cutoff === null) return false;

    const summarySensitivity = this.collectSensitivity(conversation);
    await this.ensureDataEgressAllowed(summarySensitivity, 'summary');

    // #233：摘要输入同样在完整历史上配对，再按调用方 parent 的原始下标
    // [startIndex, cutoff) 选取逻辑消息。这样边界两侧的调用与结果不会被拆开：
    // 父调用可见时结果跟随进入摘要（即使物理位置在 cutoff 之后），父调用不可见
    // 时结果也不会作为孤立行出现在保留侧。
    const { messages: summaryInput } = reconstructToolProtocol(conversation.messages, {
      visibleFrom: startIndex,
      visibleUntil: cutoff,
    });

    try {
      const result = await generateText({
        model: await this.createModel(),
        prompt: buildSummaryPrompt(summaryInput, conversation.summary),
        temperature: 0.2,
        maxOutputTokens: summaryOutputTokens,
      });
      const summary = result.text.trim();
      if (!summary) return false;
      await this.conversationManager.update(input.conversationId, {
        summary,
        summaryUpToIndex: cutoff,
        summaryFormatVersion: SUMMARY_FORMAT_VERSION,
        summarySensitivity,
      });
      return true;
    } catch (error) {
      console.warn('[ToolLoopAdapter] 上下文摘要失败，继续使用原始历史', {
        errorType: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  /** 创建 LanguageModel：每个会话的 provider 请求都携带 x-session-id */
  private createModel(): Promise<LanguageModelV4> {
    const sessionId = this.currentConversationId;
    if (!this._model || this._modelSessionId !== sessionId) {
      this._modelSessionId = sessionId;
      this._model = (
        sessionId
          ? createLanguageModel(this.providerConfig, this.modelId, { sessionId })
          : createLanguageModel(this.providerConfig, this.modelId)
      ) as Promise<LanguageModelV4>;
    }
    return this._model;
  }
}

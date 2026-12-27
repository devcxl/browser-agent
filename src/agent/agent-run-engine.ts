import type {
  AgentStatus,
  UIMessage,
  ToolCallDisplay,
  ConfirmRequest,
  TokenUsage,
} from '@/shared/types/ui';
import type {
  AgentSettings,
  CitationSource,
  ExpertModeSettings,
  JevSettings,
  ProviderConfig,
  ProviderModelConfig,
  SitePolicy,
  UserPreferences,
  WidgetStatusReason,
} from '@/shared/types';
import type {
  DataGrantRequest,
  DataGrantScope,
  ToolCallRecord,
  AgentRunState,
} from '@/shared/types/agent';
import type { RunSummary } from '@/shared/types/run-summary';
import type { AgentPlan } from '@/shared/types/plan';
import { TASK_PROPOSE_PLAN_TOOL_NAME, extractProposedPlan } from '@/shared/types/plan';
import {
  TAB_CLASSIFY_TOOL_NAME,
  extractTabClassificationPreview,
} from '@/shared/types/tab-classification';
import { isApprovedPlan } from '@/shared/plan-policy';
import {
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  type HandoverOutcome,
  type HandoverRequest,
} from '@/shared/types/handover';
import type { ToolApprovalResponse } from '@/agent/tool-loop-adapter';
import type { IAgentRuntime, AgentConfig, AgentRunContinuationInput } from '@/shared/types/agent';
import {
  buildPermissionFingerprint,
  createExpectedNavigation,
  isProviderModelValid,
  sanitizeDisplayUrl,
  type PageTaskPauseInfo,
  type RunContinuityCheckpoint,
} from '@/shared/run-continuity';
import type { IToolRegistry } from '@/registry/types';
import type { IGuardrail } from '@/shared/types/guardrail';
import type { IConversationManager } from '@/shared/types/conversation';
import type { IJsonRpcClient } from '@/shared/types';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import type {
  PageTargetBinding,
  PageTargetTabsResult,
  PageTargetVerification,
} from '@/shared/types/page-target';
import {
  addTabToAgentWorkspace,
  buildAgentGroupTitle,
  closeAgentWorkspaceTabs,
  collapseAgentWorkspaceGroup,
  createAgentWorkspaceRecord,
  extractOpenedAgentTab,
  restoreAgentWorkspace,
  withWorkspaceTab,
  type CloseAgentWorkspaceResult,
  type CollapseAgentWorkspaceResult,
  type OpenedAgentTab,
} from '@/agent/agent-workspace';
import { ConfigStore } from '@/shared/storage';
import { translate } from '@/shared/i18n';
import { normalizeSitePolicy, setSitePolicyDecision } from '@/shared/site-policy';
import { collectBrowserEnv } from '@/shared/browser-env';
import { getAdapter } from '@/adapters';
import { getGrantedPermissions } from '@/shared/permissions';
import { createWebMcpTools } from '@/tools/webmcp/webmcp-tools';
import { buildLowSensitivityContext } from '@/shared/browser-context';
import type { BrowserState, LowSensitivityContext } from '@/shared/types/browser';
import { openCitationSource } from '@/shared/source-navigation';
import { getSharedRpc } from '@/shared/shared-rpc';
import type { ISkillStore } from '@/shared/types/skill';
import { logger } from '@/shared/logger';

/** 运行起点采集一次低敏浏览器上下文；失败时回退空快照。 */
async function collectRunBrowserContext(rpc: IJsonRpcClient): Promise<LowSensitivityContext> {
  try {
    const state = (await rpc.request('browser.getState')) as BrowserState;
    return buildLowSensitivityContext(state);
  } catch (err) {
    logger.warn('[BrowserContext] 采集浏览器状态失败，使用空快照', err);
    return { currentWindow: { tabs: [] }, allWindows: [], tabGroups: [] };
  }
}

/** 从工具参数/影响对象提取可绑定到审批票据的目标 ID。 */
function collectApprovalTargetIds(
  params: Record<string, unknown>,
  affectedObjects: Array<{ id?: string }> | undefined,
): number[] {
  const ids = new Set<number>();
  const add = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value)) ids.add(value);
  };
  add(params.tabId);
  add(params.windowId);
  if (Array.isArray(params.tabIds)) params.tabIds.forEach(add);
  for (const object of affectedObjects ?? []) {
    const id = Number(object.id);
    if (Number.isFinite(id)) ids.add(id);
  }
  return [...ids];
}

/** 把用户的站点级决定写入站点策略；没有策略键（无法解析站点）时跳过。 */
async function persistSiteDecision(
  site: { key: string | null; axis: 'read' | 'act' },
  decision: 'allow' | 'block',
): Promise<void> {
  if (!site.key) return;
  const store = ConfigStore.getInstance();
  const policy = normalizeSitePolicy(await store.get<SitePolicy>('sitePolicy'));
  await store.set('sitePolicy', setSitePolicyDecision(policy, site.key, site.axis, decision));
}

export interface AgentCallbacks {
  onMessage?: (msg: UIMessage, conversationId: string) => void;
  onConfirm?: (req: ConfirmRequest | null) => void;
  onDataGrant?: (req: DataGrantRequest | null) => void;
  /** 接管请求：非 null 时展示接管卡；null 表示接管已结束（完成/取消/超时/中止） */
  onHandover?: (req: HandoverRequest | null) => void;
  onTokenUsage?: (usage: TokenUsage) => void;
  onConversationTitle?: (conversationId: string, title: string) => void;
  /** Agent 工作区更新：null 表示本轮运行开始时已清空上一轮记录 */
  onWorkspace?: (workspace: AgentWorkspaceRecord | null, conversationId: string) => void;
  /** 本任务通过 tab_open 新开标签（含是否要求前台激活），供前台新标签跟随判定 */
  onOpenedTab?: (info: {
    tabId: number;
    windowId?: number;
    url?: string;
    title?: string;
    active: boolean;
  }) => void;
  /** 页面任务暂停（改道/受限/进度不明/非只读下一步等），供界面展示原因与进度 */
  onPageTaskPause?: (info: PageTaskPauseInfo) => void;
}

export interface AgentDeps {
  ToolLoopAdapter: typeof import('@/agent/tool-loop-adapter').ToolLoopAdapter;
  ToolRegistry: typeof import('@/registry').ToolRegistry;
  Guardrail: typeof import('@/guardrail').Guardrail;
  ConversationManager: typeof import('@/conversation').ConversationManager;
  LlmClient: typeof import('@/provider').LlmClient;
  registry: IToolRegistry;
  guardrail: IGuardrail;
  convManager: IConversationManager;
  rpc: IJsonRpcClient;
  skillStore: ISkillStore;
}

/** 用给定 RPC 通道构建 Agent 依赖；后台运行宿主传入路由本地通道，界面侧传共享端口。 */
export async function buildAgentDeps(rpc: IJsonRpcClient): Promise<AgentDeps> {
  const [
    { ToolLoopAdapter },
    { ToolRegistry },
    { Guardrail },
    { ConversationManager },
    { LlmClient },
    { Database },
    { createTabsTools },
    { createWindowsTools },
    { createTabGroupsTools },
    { registerPhase2Tools },
    { createPageTools },
    { SkillStore },
    { createSkillRunTool },
  ] = await Promise.all([
    import('@/agent/tool-loop-adapter'),
    import('@/registry'),
    import('@/guardrail'),
    import('@/conversation'),
    import('@/provider'),
    import('@/shared/db/database'),
    import('@/tools/tabs'),
    import('@/tools/windows'),
    import('@/tools/tabgroups'),
    import('@/tools/phase2-register'),
    import('@/tools/page'),
    import('@/shared/storage'),
    import('@/tools/skill-run-tool'),
  ]);

  const db = Database.getInstance();
  const convManager = new ConversationManager(db);

  const registry = new ToolRegistry();
  registry.registerAll(createTabsTools(rpc));
  registry.registerAll(createWindowsTools(rpc));
  registry.registerAll(createTabGroupsTools(rpc));
  registerPhase2Tools(registry, rpc, getAdapter().browserType);
  registry.registerAll(
    createWebMcpTools(rpc, () => ConfigStore.getInstance().get('webmcpSettings')),
  );
  registry.registerAll(
    createPageTools(async (params) => {
      try {
        const result = await rpc.request('content.execute', params as Record<string, unknown>);
        if (
          result &&
          typeof result === 'object' &&
          (result as { success?: unknown }).success === false
        ) {
          const inner = result as {
            error?: unknown;
            reason?: unknown;
            data?: unknown;
            timeout?: unknown;
            elapsedMs?: unknown;
          };
          return {
            success: false,
            error: typeof inner.error === 'string' ? inner.error : '页面操作失败',
            ...(typeof inner.reason === 'string' ? { reason: inner.reason } : {}),
            ...(inner.timeout === true ? { timeout: true } : {}),
            ...(typeof inner.elapsedMs === 'number' && Number.isFinite(inner.elapsedMs)
              ? { elapsedMs: inner.elapsedMs }
              : {}),
            ...(inner.data !== undefined ? { data: inner.data } : {}),
          };
        }
        const innerSensitivityMap =
          result &&
          typeof result === 'object' &&
          (result as { sensitivityMap?: unknown }).sensitivityMap &&
          typeof (result as { sensitivityMap?: unknown }).sensitivityMap === 'object'
            ? (result as { sensitivityMap: Record<string, 'low' | 'sensitive' | 'critical'> })
                .sensitivityMap
            : undefined;
        return {
          success: true,
          data: result,
          ...(innerSensitivityMap ? { sensitivityMap: innerSensitivityMap } : {}),
        };
      } catch (err) {
        // 内容脚本缺失、受限页面（about:blank / chrome:// 设置页）、端口断开等都会在此抛出，
        // 统一转成结构化失败结果，避免未捕获拒绝导致整轮工具执行崩溃。
        return {
          success: false,
          error: err instanceof Error ? err.message : '页面脚本不可达或通信失败',
        };
      }
    }, rpc),
  );

  const skillStore = SkillStore.getInstance();
  // skill_run 是核心工具，始终注册；ToolLoopAdapter 每轮运行起点会按最新 skillStore 重建。
  registry.register(createSkillRunTool(skillStore));
  // skill 工具按运行动态注册（name enum 取当前已启用技能；无可用技能时不注册），
  // 由 ToolLoopAdapter 在每轮运行起点依据 skillStore 刷新。

  const guardrail = new Guardrail(registry);

  return {
    ToolLoopAdapter,
    ToolRegistry,
    Guardrail,
    ConversationManager,
    LlmClient,
    registry,
    guardrail,
    convManager,
    rpc,
    skillStore,
  };
}

let _deps: Promise<AgentDeps> | null = null;

/** 界面侧默认依赖（复用共享 chat-agent 端口），测试与后台可另行注入。 */
export async function getDefaultAgentDeps(): Promise<AgentDeps> {
  if (_deps) return _deps;
  _deps = buildAgentDeps(getSharedRpc());
  return _deps;
}

function recordToDisplay(record: ToolCallRecord): ToolCallDisplay {
  const result = record.result;
  return {
    id: crypto.randomUUID(),
    name: record.toolName,
    params: record.params,
    result,
    status: result ? (result.success ? 'success' : 'error') : 'unknown',
    riskLevel: record.riskLevel,
    confirmed: record.confirmed,
  };
}

/**
 * 构造工具气泡。
 *
 * 工具的执行状态属于 `toolCallDisplay.status`（取值含 running/success/error/unknown），
 * 而 `UIMessage.status` 只描述文本气泡的生命周期（streaming/complete/error）。
 * 两者混用会让类型靠不住，也会让气泡渲染拿错字段。
 */
function createToolMessage(record: ToolCallRecord, display: ToolCallDisplay): UIMessage {
  const plan =
    record.toolName === TASK_PROPOSE_PLAN_TOOL_NAME
      ? extractProposedPlan(record.result)
      : undefined;
  const tabClassification =
    record.toolName === TAB_CLASSIFY_TOOL_NAME
      ? extractTabClassificationPreview(record.result, record.toolCallId)
      : undefined;
  return {
    // 计划/整理预览消息复用稳定 ID，与落库的消息 ID 一致，便于状态更新按同一 ID 定位
    id: plan?.id ?? tabClassification?.id ?? crypto.randomUUID(),
    role: 'tool',
    content: record.toolName,
    toolCallDisplay: display,
    ...(plan ? { plan } : {}),
    ...(tabClassification ? { tabClassification } : {}),
    timestamp: Date.now(),
    status: 'complete',
  };
}

export interface AgentEngineState {
  status: AgentStatus;
  runState: AgentRunState;
  error: string | null;
  lastRunOutcome: WidgetStatusReason | null;
  runningConversationId: string | null;
  runPageTarget: PageTargetBinding | null;
  /** 页面任务暂停信息；null 表示无暂停 */
  pause?: PageTaskPauseInfo | null;
}

export class AgentRunEngine {
  private status: AgentStatus = 'idle';
  private error: string | null = null;
  /** 最近一次运行的结束原因；仅 idle 转换时供外层悬浮球区分「完成/出错/中止」 */
  private lastRunOutcome: WidgetStatusReason | null = null;
  private runState: AgentRunState = 'idle';
  private runningConversationId: string | null = null;
  /** 本次运行启动时核验并绑定的网页目标；运行结束后清空，不代表用户当前选择。 */
  private runPageTarget: PageTargetBinding | null = null;
  /** 页面任务暂停信息（改道/受限/进度不明/非只读下一步等），等待用户重新核验继续 */
  private pagePause: PageTaskPauseInfo | null = null;
  private loop: IAgentRuntime | null = null;
  private runActive = false;
  /** 已请求中止：初始化阶段的异步步骤完成后发现它就不再真正启动工具循环 */
  private abortRequested = false;
  private confirmResolve: ((value: ToolApprovalResponse) => void) | null = null;
  private dataGrantResolve: ((value: DataGrantScope) => void) | null = null;
  /** 结算当前接管请求（完成/取消/中止）；null 表示没有待处理的接管 */
  private handoverSettle: ((outcome: HandoverOutcome) => void) | null = null;
  /** 本宿主最近一次运行的工作区记录：优先于读库，避免运行中清理拿到旧记录 */
  private workspaceStore: Record<string, AgentWorkspaceRecord | null> = {};
  /** 每个会话的运行代次：清理/新运行后让在途入组链失效，避免旧 tabIds 回写 */
  private workspaceGeneration: Record<string, number> = {};
  /** 每个会话当前入组链尾：清理前先等待，确保读到最新的分组结果 */
  private workspaceChain: Record<string, Promise<void>> = {};
  /** 工作区持久化串行链：运行中自动保存与用户清理按顺序落库 */
  private workspacePersistChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly options: {
      getCallbacks: () => AgentCallbacks;
      onState?: (state: AgentEngineState) => void;
      onRunProgress?: (progress: {
        pendingSideEffect?: import('@/shared/types/tool').ToolSideEffect;
        continuity?: RunContinuityCheckpoint;
        pause?: PageTaskPauseInfo;
      }) => void;
      getDeps?: () => Promise<AgentDeps>;
    },
  ) {}

  getState(): AgentEngineState {
    return {
      status: this.status,
      runState: this.runState,
      error: this.error,
      lastRunOutcome: this.lastRunOutcome,
      runningConversationId: this.runningConversationId,
      runPageTarget: this.runPageTarget,
      pause: this.pagePause,
    };
  }

  private callbacks(): AgentCallbacks {
    return this.options.getCallbacks();
  }

  private emit(): void {
    this.options.onState?.(this.getState());
  }

  private deriveRunState(): AgentRunState {
    if (this.pagePause) return 'interrupted';
    if (this.status === 'running' || this.status === 'streaming') return 'running';
    if (this.status === 'waitingConfirmation') return 'waitingConfirmation';
    if (this.status === 'waitingHandover') return 'waitingHandover';
    if (this.status === 'planReview') return 'planReview';
    if (this.lastRunOutcome === 'abort') return 'aborted';
    return 'idle';
  }

  private setStatus(next: AgentStatus | ((current: AgentStatus) => AgentStatus)): void {
    this.status = typeof next === 'function' ? next(this.status) : next;
    this.runState = this.deriveRunState();
    this.emit();
  }

  private setError(next: string | null): void {
    this.error = next;
    this.emit();
  }

  private setLastRunOutcome(next: WidgetStatusReason | null): void {
    this.lastRunOutcome = next;
    this.runState = this.deriveRunState();
    this.emit();
  }

  private setRunningConversationId(next: string | null): void {
    this.runningConversationId = next;
    this.emit();
  }

  private setRunPageTarget(next: PageTargetBinding | null): void {
    this.runPageTarget = next;
    this.emit();
  }

  private deps(): Promise<AgentDeps> {
    return (this.options.getDeps ?? getDefaultAgentDeps)();
  }

  private async persistWorkspaceRecord(
    conversationId: string,
    record: AgentWorkspaceRecord | null,
  ): Promise<void> {
    try {
      const { convManager } = await this.deps();
      const task = this.workspacePersistChain
        .then(() => Promise.resolve(convManager.update(conversationId, { agentWorkspace: record })))
        .then(() => undefined)
        .catch((err) => {
          logger.warn('[Workspace] 保存 Agent 工作区失败', err);
        });
      this.workspacePersistChain = task;
      await task;
    } catch (err) {
      logger.warn('[Workspace] 保存 Agent 工作区失败', err);
    }
  }

  async run(
    conversationId: string,
    userMessage: string,
    providerConfig: ProviderConfig,
    model: string,
    reasoningEffort?: import('@/shared/types').ReasoningEffort,
    modelConfig?: ProviderModelConfig,
    approvedPlan?: AgentPlan,
    onPlanConsumed?: () => void,
    selectedTabs?: Array<{ id: number; windowId?: number; title?: string; url?: string }>,
    pageTarget?: PageTargetBinding,
    continuation?: AgentRunContinuationInput,
  ): Promise<void> {
    this.runActive = true;
    this.abortRequested = false;
    this.runningConversationId = conversationId;
    this.runPageTarget = pageTarget ?? null;
    this.pagePause = null;
    // 标题生成是运行结束后的异步补全：宿主在 run 返回后会清空活动运行回调，
    // 必须先持有本次运行的通知函数，避免延迟到达的标题事件被丢弃。
    const notifyConversationTitle = this.callbacks().onConversationTitle;
    this.error = null;
    // 计划续跑即使调用方只传 continuation.approvedPlan，也按已批准计划装配运行上下文与消费回调
    const effectiveApprovedPlan = approvedPlan ?? continuation?.approvedPlan;

    // 只读续跑不直接预取/注入页面正文：必须由模型在正常工具链路中调用
    // page_snapshot 重新获取当前页面，从而经过站点审批、敏感数据授权、过滤与
    // 不可信内容包裹。续跑提示只声明约束并禁止复用旧快照/ref。
    this.status = 'streaming';
    this.runState = 'running';
    this.emit();

    // 只读续跑不重发/伪造原用户消息，只创建接续的同一条助手气泡。
    const userMessageId = crypto.randomUUID();
    if (!continuation) {
      const userMsg: UIMessage = {
        id: userMessageId,
        role: 'user',
        content: userMessage,
        timestamp: Date.now(),
        status: 'complete',
      };
      this.callbacks().onMessage?.(userMsg, conversationId);
    }

    const assistantMsg: UIMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
    };
    this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);

    /** 运行层回传的低敏摘要；完成/中止/出错都可能在 run() 返回前写入 */
    let runSummary: RunSummary | undefined;

    try {
      const { ToolLoopAdapter, registry, guardrail, convManager, LlmClient, rpc, skillStore } =
        await this.deps();
      this.throwIfAborted();

      // ── Agent 工作区（F9）：本次运行新建标签的可选分组 ──
      // 分组是附加行为：任何失败都只记录为「未分组」，不影响工具结果与任务推进。
      // 每次新运行先清空上一轮记录并推进代次，避免旧入组链/旧卡片回写。
      const workspaceGeneration = (this.workspaceGeneration[conversationId] ?? 0) + 1;
      this.workspaceGeneration[conversationId] = workspaceGeneration;
      let workspace: AgentWorkspaceRecord | null = null;
      let workspaceChain: Promise<void> = Promise.resolve();
      const recordedWorkspaceTabIds = new Set<number>();
      this.workspaceStore[conversationId] = null;
      this.callbacks().onWorkspace?.(null, conversationId);
      void this.persistWorkspaceRecord(conversationId, null);

      let workspaceGroupTitle = translate('workspace.untitled');
      try {
        const runConversation = await convManager.get(conversationId);
        workspaceGroupTitle = buildAgentGroupTitle(
          runConversation,
          userMessage,
          translate('workspace.untitled'),
          conversationId,
        );
      } catch (workspaceError) {
        logger.warn('[Workspace] 读取会话标题失败，使用兜底分组标题', workspaceError);
      }

      const publishWorkspace = (next: AgentWorkspaceRecord) => {
        workspace = next;
        this.workspaceStore[conversationId] = next;
        this.callbacks().onWorkspace?.(next, conversationId);
        void this.persistWorkspaceRecord(conversationId, next);
      };

      const recordOpenedTab = (tab: OpenedAgentTab) => {
        if (this.workspaceGeneration[conversationId] !== workspaceGeneration) return;
        if (recordedWorkspaceTabIds.has(tab.tabId)) return;
        recordedWorkspaceTabIds.add(tab.tabId);
        const base = workspace ?? createAgentWorkspaceRecord(workspaceGroupTitle);
        publishWorkspace(withWorkspaceTab(base, tab.tabId));
        workspaceChain = workspaceChain
          .then(async () => {
            if (this.workspaceGeneration[conversationId] !== workspaceGeneration) return;
            if (!workspace) return;
            const grouped = await addTabToAgentWorkspace(rpc, workspace, tab);
            // 入组 RPC 期间用户可能已关闭工作区：失效链不再回写旧 tabIds。
            if (this.workspaceGeneration[conversationId] !== workspaceGeneration) return;
            publishWorkspace(grouped);
          })
          .catch((workspaceError) => {
            // 入组失败不影响工具结果；标签仍保留在记录里供「关闭 agent 标签」使用。
            logger.warn('[Workspace] 自动入组失败，按未分组处理', workspaceError);
          });
        this.workspaceChain[conversationId] = workspaceChain;
      };

      const savedAgentSettings =
        await ConfigStore.getInstance().get<AgentSettings>('agentSettings');
      const savedJevSettings = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      const savedExpertModeSettings =
        await ConfigStore.getInstance().get<ExpertModeSettings>('expertModeSettings');
      const savedPreferences = await ConfigStore.getInstance().get<UserPreferences>('preferences');
      const savedSitePolicy = await ConfigStore.getInstance().get<SitePolicy>('sitePolicy');
      this.throwIfAborted();
      const agentConfig: AgentConfig = {
        maxToolRounds: savedAgentSettings?.maxToolRounds ?? 99,
        contextWindowTokens: modelConfig?.limit?.context ?? 128000,
        tokenBudgetMargin: 4096,
        reasoningEffort,
        systemPrompt: savedAgentSettings?.systemPrompt,
        readOnlyMode: savedPreferences?.readOnlyMode === true,
        yoloMode: savedAgentSettings?.yoloMode === true,
        sitePolicy: savedSitePolicy,
        approvedPlan: effectiveApprovedPlan,
      };
      const generateTitle = () => {
        logger.debug('[Title] fire-and-forget 启动', { conversationId, model });
        void convManager
          .generateTitle(
            conversationId,
            new LlmClient(providerConfig, model, conversationId),
            model,
          )
          .then((title) => {
            if (title) {
              logger.debug('[Title] 生成成功, 通知 UI', { conversationId, title });
              notifyConversationTitle?.(conversationId, title);
            } else {
              logger.debug('[Title] 生成返回空, 可能是非默认标题或条件不满足', {
                conversationId,
              });
            }
          })
          .catch((titleError) =>
            logger.warn('[Conversation] Failed to generate title', titleError),
          );
      };

      // ── AI SDK ToolLoopAgent 路径 ──
      const adapter = new ToolLoopAdapter(
        registry,
        guardrail,
        convManager,
        providerConfig,
        model,
        agentConfig,
        async (request) => {
          return new Promise<ToolApprovalResponse>((resolve) => {
            this.setStatus('waitingConfirmation');
            this.confirmResolve = (decision: ToolApprovalResponse) => {
              // 用户已给出决定：立即离开「等待确认」。
              this.setStatus('running');
              void (async () => {
                // 拒绝/阻止：不签发风险票据；block 额外记住站点。
                if (decision === 'deny' || decision === 'block') {
                  if (decision === 'block') {
                    // 多站点一次确认：阻止决定作用于本次的全部目标站点。
                    const targets = request.sites ?? (request.site ? [request.site] : []);
                    for (const target of targets) {
                      try {
                        await persistSiteDecision(target, 'block');
                      } catch (err) {
                        // 保存失败不影响本次拒绝。
                        logger.warn('[SitePolicy] 保存站点决定失败', err);
                      }
                    }
                  }
                  resolve(decision);
                  return;
                }

                // 任何形式的批准都必须先签发风险票据，站点 allow 不替代风险级确认。
                if (request.riskLevel === 'high' || request.riskLevel === 'critical') {
                  try {
                    const targetIds = collectApprovalTargetIds(
                      request.params,
                      request.affectedObjects,
                    );
                    await rpc.request('policy.approve', {
                      riskLevel: request.riskLevel,
                      ...(targetIds.length > 0 ? { targetIds } : {}),
                      ...(request.siteKey ? { siteKey: request.siteKey } : {}),
                    });
                  } catch (err) {
                    // 票据签发失败时后台会拒绝动作（fail closed），这里保留工具执行以便拿到明确错误。
                    logger.warn('[Policy] 审批票据签发失败', err);
                  }
                }

                const alwaysAllowTargets = request.sites ?? (request.site ? [request.site] : []);
                if (decision === 'allow-always') {
                  for (const target of alwaysAllowTargets) {
                    if (target.sensitive === true) {
                      // 不变量下沉到审批层：敏感站点即使收到 allow-always 也只按本次放行。
                      logger.warn('[SitePolicy] 敏感站点不支持始终允许，按仅本次处理');
                      continue;
                    }
                    try {
                      await persistSiteDecision(target, 'allow');
                    } catch (err) {
                      // 保存失败时本次批准仍然有效，但站点不会被记住。
                      logger.warn('[SitePolicy] 保存站点决定失败', err);
                    }
                  }
                }
                resolve(decision);
              })();
            };
            this.callbacks().onConfirm?.({
              toolName: request.toolName,
              params: request.params,
              affectedObjects: request.affectedObjects ?? [],
              // 护栏只给出单个拒因（reason），UI 侧是列表：包装成一项；
              // 站点 ask 的低/中风险没有风险警告，站点卡片已说明作用范围。
              warnings:
                request.reason &&
                (request.riskLevel === 'high' ||
                  request.riskLevel === 'critical' ||
                  request.suspiciousContent === true)
                  ? [request.reason]
                  : [],
              ...(request.siteKey ? { siteKey: request.siteKey } : {}),
              ...(request.site
                ? {
                    site: {
                      key: request.site.key,
                      host: request.site.host,
                      axis: request.site.axis,
                      sensitive: request.site.sensitive === true,
                    },
                  }
                : {}),
              ...(request.sites
                ? {
                    sites: request.sites.map((target) => ({
                      key: target.key,
                      host: target.host,
                      axis: target.axis,
                      sensitive: target.sensitive === true,
                    })),
                  }
                : {}),
              ...(request.codePreview ? { codePreview: request.codePreview } : {}),
            });
          });
        },
        savedJevSettings ?? { enabled: false, apiKey: '' },
        () => ConfigStore.getInstance().get<SitePolicy>('sitePolicy'),
        {
          verifyTarget: async (binding) => {
            try {
              return (await rpc.request('target.verify', {
                binding,
              })) as PageTargetVerification;
            } catch (err) {
              // 核验通道失败时 fail closed：按目标失效暂停页面操作。
              logger.warn('[PageTarget] 运行中核验目标失败', err);
              return { status: 'missing', binding };
            }
          },
          verifyTabs: async (tabIds) => {
            const result = (await rpc.request('target.verifyTabs', {
              tabIds,
            })) as PageTargetTabsResult;
            return result;
          },
        },
        skillStore,
        rpc,
        () => ConfigStore.getInstance().get<JevSettings>('jevSettings'),
      );
      this.throwIfAborted();
      this.loop = adapter;
      const displayedToolCallIds = new Set<string>();
      const browserContext = await collectRunBrowserContext(rpc);
      this.throwIfAborted();

      const grantedPermissions = await getGrantedPermissions();
      // 低敏续跑检查点：基础身份 + 当前权限指纹（不含密钥/正文/参数）。
      const currentPermissionFingerprint = buildPermissionFingerprint({
        readOnlyMode: agentConfig.readOnlyMode,
        yoloMode: agentConfig.yoloMode === true,
        sitePolicy: savedSitePolicy,
        expertModeEnabled: savedExpertModeSettings?.enabled ?? false,
        expertSwitches: savedExpertModeSettings?.switches ?? {},
        providerId: providerConfig.id,
        providerIsLocal: providerConfig.isLocal === true,
        providerEndpoint: providerConfig.endpoint,
        modelAvailable: isProviderModelValid(providerConfig, model),
        grantedPermissions,
        model,
      });
      let continuityCheckpoint: RunContinuityCheckpoint = continuation
        ? { ...continuation.previous }
        : { completedToolCalls: 0 };
      continuityCheckpoint = {
        ...continuityCheckpoint,
        permissionFingerprint: currentPermissionFingerprint,
        providerId: providerConfig.id,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      };
      if (!continuityCheckpoint.originTab) {
        if (pageTarget) {
          continuityCheckpoint.originTab = {
            tabId: pageTarget.tabId,
            windowId: pageTarget.windowId,
            displayUrl: sanitizeDisplayUrl(pageTarget.url) ?? '',
          };
        } else if (
          selectedTabs &&
          selectedTabs.length === 1 &&
          selectedTabs[0] &&
          typeof selectedTabs[0].windowId === 'number' &&
          typeof selectedTabs[0].url === 'string'
        ) {
          continuityCheckpoint.originTab = {
            tabId: selectedTabs[0].id,
            windowId: selectedTabs[0].windowId,
            displayUrl: sanitizeDisplayUrl(selectedTabs[0].url) ?? '',
          };
        }
      }
      const openedTabInfo = new Map<number, { windowId?: number; url: string; title?: string }>();
      const updateContinuityFromTool = (record: ToolCallRecord) => {
        // 结果缺失 = 未知：保守保留 pendingSideEffect，不推进进度，避免把未知当失败/完成。
        if (!record.result) return;
        if (!record.result.success) {
          // 已知失败不推进已完成进度，但工具已结束，可在同一通知里清除 pendingSideEffect。
          this.options.onRunProgress?.({ pendingSideEffect: undefined });
          return;
        }
        const definition = registry.getTool(record.toolName);
        const sideEffect =
          definition?.sideEffect ??
          (record.toolName === TASK_PROPOSE_PLAN_TOOL_NAME ||
          record.toolName === TASK_REQUEST_HANDOVER_TOOL_NAME
            ? 'none'
            : 'destructive');
        continuityCheckpoint = {
          ...continuityCheckpoint,
          completedToolCalls: continuityCheckpoint.completedToolCalls + 1,
          lastCompletedTool: { toolName: record.toolName, sideEffect },
        };
        if (record.toolName === 'tab_open') {
          const data = record.result.data as
            { id?: unknown; windowId?: unknown; url?: unknown; title?: unknown } | undefined;
          if (typeof data?.id === 'number' && Number.isFinite(data.id)) {
            const rawUrl =
              typeof data.url === 'string'
                ? data.url
                : typeof record.params.url === 'string'
                  ? record.params.url
                  : '';
            const windowId =
              (typeof data.windowId === 'number' && Number.isFinite(data.windowId)
                ? data.windowId
                : undefined) ??
              pageTarget?.windowId ??
              browserContext.currentWindow?.id;
            openedTabInfo.set(data.id, {
              ...(typeof data.windowId === 'number' && Number.isFinite(data.windowId)
                ? { windowId: data.windowId }
                : {}),
              url: rawUrl,
              ...(typeof data.title === 'string' ? { title: data.title } : {}),
            });
            const expectedNavigation =
              typeof windowId === 'number'
                ? createExpectedNavigation({
                    tabId: data.id,
                    windowId,
                    toUrl: rawUrl,
                    toolName: 'tab_open',
                    requestedAt: record.timestamp,
                  })
                : undefined;
            if (expectedNavigation) {
              continuityCheckpoint = { ...continuityCheckpoint, expectedNavigation };
              if (record.params.active !== false) {
                continuityCheckpoint = {
                  ...continuityCheckpoint,
                  originTab: {
                    tabId: data.id,
                    windowId: expectedNavigation.windowId,
                    displayUrl: expectedNavigation.toDisplayUrl,
                  },
                };
              }
            }
          }
        }
        if (record.toolName === 'tab_navigate') {
          const navData = record.result.data as
            { id?: unknown; windowId?: unknown; url?: unknown; title?: unknown } | undefined;
          const explicitTabId =
            typeof record.params.tabId === 'number' && Number.isFinite(record.params.tabId)
              ? record.params.tabId
              : undefined;
          const tabId =
            typeof navData?.id === 'number' && Number.isFinite(navData.id)
              ? navData.id
              : explicitTabId;
          if (tabId !== undefined) {
            const identity =
              pageTarget?.tabId === tabId
                ? {
                    windowId: pageTarget.windowId,
                    url: pageTarget.url,
                    title: pageTarget.title,
                  }
                : (() => {
                    const selected = selectedTabs?.find((tab) => tab.id === tabId);
                    if (selected) {
                      return {
                        windowId: selected.windowId,
                        url: selected.url,
                        title: selected.title,
                      };
                    }
                    return openedTabInfo.get(tabId);
                  })();
            const windowId =
              identity?.windowId ?? pageTarget?.windowId ?? browserContext.currentWindow?.id;
            if (identity && typeof windowId === 'number') {
              const expectedNavigation = createExpectedNavigation({
                tabId,
                windowId,
                fromUrl: identity.url,
                toUrl: typeof record.params.url === 'string' ? record.params.url : '',
                toolName: 'tab_navigate',
                requestedAt: record.timestamp,
              });
              if (expectedNavigation) {
                continuityCheckpoint = {
                  ...continuityCheckpoint,
                  expectedNavigation,
                  originTab: {
                    tabId,
                    windowId,
                    displayUrl: expectedNavigation.toDisplayUrl,
                  },
                };
              }
            }
          }
        }
        if (record.toolName === 'page_navigate' || record.toolName === 'page_history') {
          const navData = record.result.data as
            { tabId?: unknown; url?: unknown; title?: unknown; action?: unknown } | undefined;
          const explicitTabId =
            typeof record.params.tabId === 'number' && Number.isFinite(record.params.tabId)
              ? record.params.tabId
              : undefined;
          const tabId =
            typeof navData?.tabId === 'number' && Number.isFinite(navData.tabId)
              ? navData.tabId
              : (explicitTabId ?? pageTarget?.tabId);
          if (tabId !== undefined) {
            const identity =
              pageTarget?.tabId === tabId
                ? {
                    windowId: pageTarget.windowId,
                    url: pageTarget.url,
                    title: pageTarget.title,
                  }
                : (() => {
                    const selected = selectedTabs?.find((tab) => tab.id === tabId);
                    if (selected) {
                      return {
                        windowId: selected.windowId,
                        url: selected.url,
                        title: selected.title,
                      };
                    }
                    return openedTabInfo.get(tabId);
                  })();
            const windowId =
              identity?.windowId ?? pageTarget?.windowId ?? browserContext.currentWindow?.id;
            if (identity && typeof windowId === 'number') {
              const toUrl =
                record.toolName === 'page_navigate'
                  ? typeof record.params.url === 'string'
                    ? record.params.url
                    : ''
                  : typeof navData?.url === 'string'
                    ? navData.url
                    : (identity.url ?? '');
              if (toUrl) {
                const expectedNavigation = createExpectedNavigation({
                  tabId,
                  windowId,
                  fromUrl: identity.url,
                  toUrl,
                  toolName: record.toolName,
                  requestedAt: record.timestamp,
                });
                if (expectedNavigation) {
                  continuityCheckpoint = {
                    ...continuityCheckpoint,
                    expectedNavigation,
                    originTab: {
                      tabId,
                      windowId,
                      displayUrl: expectedNavigation.toDisplayUrl,
                    },
                  };
                }
              }
            }
          }
        }
        // 进度与清除 pendingSideEffect 在同一通知中原子提交，避免中间空窗。
        this.options.onRunProgress?.({
          continuity: { ...continuityCheckpoint },
          pendingSideEffect: undefined,
        });
      };
      this.options.onRunProgress?.({ continuity: { ...continuityCheckpoint } });

      const output = await adapter.run({
        conversationId,
        userMessage,
        userMessageId,
        providerConfig,
        model,
        modelConfig,
        reasoningEffort,
        ...(continuation
          ? {
              continuation: {
                previous: { ...continuityCheckpoint },
                ...(continuation.approvedPlan ? { approvedPlan: continuation.approvedPlan } : {}),
              },
            }
          : {}),
        expertModeSettings: savedExpertModeSettings ?? { enabled: false, switches: {} },
        grantedPermissions,
        browserContext,
        browserEnv: await collectBrowserEnv(),
        // 显式选择只作用于本轮；未选择时不注入，保持既有绑定标签语义。
        ...(selectedTabs && selectedTabs.length > 0
          ? {
              selectedTabs: selectedTabs.map((tab) => ({
                tabId: tab.id,
                ...(typeof tab.windowId === 'number' ? { windowId: tab.windowId } : {}),
                ...(tab.title ? { title: tab.title } : {}),
                ...(tab.url ? { url: tab.url } : {}),
              })),
            }
          : {}),
        // 运行起点已核验的网页目标；缺省时页面工具不会回退到活动标签页。
        ...(pageTarget ? { pageTarget } : {}),
        callbacks: {
          getFinalAssistantMessageId: () => assistantMsg.id,
          onToolStart: (info) => {
            this.options.onRunProgress?.({ pendingSideEffect: info.sideEffect });
          },
          onToolEnd: () => {
            // 不在此处清除 pendingSideEffect：等 onToolCall 在同一通知里原子提交
            // 进度检查点并清除，避免工具已返回但进度未落库时丢失写工具被误判可恢复。
          },
          onPageTaskPause: (info) => {
            if (this.pagePause) return;
            this.pagePause = info;
            this.callbacks().onPageTaskPause?.(info);
            this.options.onRunProgress?.({ pause: info });
            this.emit();
            this.loop?.abort();
          },
          onPageTargetUpdated: (binding) => {
            this.setRunPageTarget(binding);
          },
          onRunSummary: (summary) => {
            runSummary = summary;
          },
          onRequestDataGrant: (request) =>
            new Promise<DataGrantScope>((resolve) => {
              this.setStatus('waitingConfirmation');
              this.dataGrantResolve = (scope: DataGrantScope) => {
                this.setStatus('running');
                resolve(scope);
              };
              const dataGrantCallback = this.callbacks().onDataGrant;
              if (!dataGrantCallback) {
                this.dataGrantResolve = null;
                this.setStatus('running');
                resolve('deny');
                return;
              }
              dataGrantCallback(request);
            }),
          onRequestHandover: (handover, signal) =>
            new Promise<HandoverOutcome>((resolve) => {
              // 没有 UI 订阅时立即按取消结算：暂停一个无人能恢复的运行没有意义
              const handoverCallback = this.callbacks().onHandover;
              if (!handoverCallback) {
                resolve('cancelled');
                return;
              }
              let settled = false;
              const finish = (outcome: HandoverOutcome) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                this.handoverSettle = null;
                this.callbacks().onHandover?.(null);
                this.setStatus(this.runActive ? 'running' : 'idle');
                resolve(outcome);
              };
              // 超时/运行中止/工具结算都会 abort 该信号：收起卡片并按取消结算
              function onAbort() {
                finish('cancelled');
              }
              signal.addEventListener('abort', onAbort, { once: true });
              this.handoverSettle = finish;
              this.setStatus('waitingHandover');
              handoverCallback(handover);
            }),
          onStreamChunk: (chunk: string) => {
            // 工具执行结束、文本恢复输出：从 running 回到 streaming（思考/生成中）
            this.setStatus((current) =>
              current === 'streaming' || current === 'idle' || current === 'planReview'
                ? current
                : 'streaming',
            );
            // 工具调用后开启新的文本气泡
            if (assistantMsg.status === 'complete') {
              this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
              assistantMsg.id = crypto.randomUUID();
              assistantMsg.content = '';
              assistantMsg.reasoningContent = undefined;
              assistantMsg.toolCallDisplay = undefined;
              assistantMsg.status = 'streaming';
              assistantMsg.timestamp = Date.now();
            }
            assistantMsg.content += chunk;
            this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
          },
          onReasoningChunk: (chunk: string) => {
            const existing = assistantMsg.reasoningContent ?? '';
            assistantMsg.reasoningContent = existing + chunk;
            this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
          },
          onToolCall: (record: ToolCallRecord) => {
            updateContinuityFromTool(record);
            // Agent 新建标签自动进入本运行工作区分组；失败静默降级为不分组。
            const openedTab = extractOpenedAgentTab(record);
            if (openedTab) {
              recordOpenedTab(openedTab);
              this.callbacks().onOpenedTab?.({
                ...openedTab,
                active: record.params.active !== false,
              });
            }
            // 计划提交后进入 planReview，等待用户批准/拒绝；应用层不会暂停循环，
            // 后续变更动作会被 Guardrail 硬门槛拦截，批准后恢复执行
            const submittedPlan =
              record.toolName === TASK_PROPOSE_PLAN_TOOL_NAME
                ? extractProposedPlan(record.result)
                : undefined;
            if (submittedPlan?.status === 'proposed') {
              this.setStatus('planReview');
            } else {
              // 工具即将执行：进入 running（外部映射为 working），直到下一段文本恢复输出
              this.setStatus('running');
            }
            // 当前 assistant 消息如有内容则先终结，保证思考/文本/工具按时间顺序分格
            if (assistantMsg.content || assistantMsg.reasoningContent) {
              this.callbacks().onMessage?.(
                { ...assistantMsg, status: 'complete', toolCallDisplay: undefined },
                conversationId,
              );
            }
            const display = recordToDisplay(record);
            // toolCallId 可选：缺 id 时不登记（否则多条无 id 的调用会互相顶掉，
            // 后置的兼容循环把它们全判为“已展示”而漏掉）
            if (record.toolCallId) displayedToolCallIds.add(record.toolCallId);
            this.callbacks().onMessage?.(createToolMessage(record, display), conversationId);
            // 重置 assistant 消息准备接收下一轮文本
            assistantMsg.id = crypto.randomUUID();
            assistantMsg.content = '';
            assistantMsg.reasoningContent = undefined;
            assistantMsg.toolCallDisplay = undefined;
            assistantMsg.status = 'streaming';
            assistantMsg.timestamp = Date.now();
          },
        },
      });

      // 正常路径会在 onStepFinish 中实时展示；兼容不触发回调的 runtime/test adapter。
      for (const record of output.toolCalls) {
        if (record.toolCallId && displayedToolCallIds.has(record.toolCallId)) continue;
        updateContinuityFromTool(record);
        const openedTab = extractOpenedAgentTab(record);
        if (openedTab) {
          recordOpenedTab(openedTab);
          this.callbacks().onOpenedTab?.({
            ...openedTab,
            active: record.params.active !== false,
          });
        }
        const display = recordToDisplay(record);
        this.callbacks().onMessage?.(createToolMessage(record, display), conversationId);
      }

      // 运行末尾的可疑内容汇总：只在有命中时出现一次
      const suspiciousCount = output.toolCalls.filter(
        (record) => record.result?.suspicious?.rules.length,
      ).length;
      if (suspiciousCount > 0) {
        this.callbacks().onMessage?.(
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: `> ⚠ ${translate('agent.suspiciousSummary', { count: suspiciousCount })}`,
            timestamp: Date.now(),
            status: 'complete',
          },
          conversationId,
        );
      }

      // 仅终结最后的文本气泡；用 adapter 校验后的最终文本覆盖流式原文（无效 [n] 已降级）。
      // 带运行摘要时即使没有文本也要落到最终气泡上。
      if (
        assistantMsg.content ||
        assistantMsg.reasoningContent ||
        output.runSummary ||
        !output.toolCalls.length
      ) {
        assistantMsg.content = output.finalMessage || assistantMsg.content;
        if (output.sources?.length) assistantMsg.sources = output.sources;
        if (output.runSummary) assistantMsg.runSummary = output.runSummary;
        assistantMsg.status = 'complete';
        this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
      }
      if (output.tokenUsage) {
        this.callbacks().onTokenUsage?.(output.tokenUsage);
      }
      this.setRunningConversationId(null);
      this.setLastRunOutcome('complete');
      this.runActive = false;
      this.loop = null;
      this.setStatus('idle');
      if (!continuation) generateTitle();
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        if (this.pagePause) {
          // 页面任务暂停：保留已知片段并标记中断，不追加“操作已中止”，
          // 由宿主持久化暂停原因与最后进度，等待用户重新核验继续。
          if (assistantMsg.content || assistantMsg.reasoningContent) {
            assistantMsg.status = 'complete';
            assistantMsg.runStatus = 'interrupted';
            if (runSummary) assistantMsg.runSummary = runSummary;
            this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
          }
          this.setRunningConversationId(null);
          this.setLastRunOutcome('abort');
          this.runActive = false;
          this.loop = null;
          this.setStatus('idle');
          return;
        }
        assistantMsg.content += '\n\n*操作已中止*';
        if (runSummary) assistantMsg.runSummary = runSummary;
        assistantMsg.status = 'complete';
        this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
        this.setRunningConversationId(null);
        this.setLastRunOutcome('abort');
        this.runActive = false;
        this.loop = null;
        this.setStatus('idle');
        return;
      }
      assistantMsg.status = 'error';
      assistantMsg.content = `错误: ${(err as Error).message}`;
      if (runSummary) assistantMsg.runSummary = runSummary;
      this.callbacks().onMessage?.({ ...assistantMsg }, conversationId);
      this.setError((err as Error).message);
      this.setRunningConversationId(null);
      this.setLastRunOutcome('error');
      this.runActive = false;
      this.loop = null;
      this.setStatus('idle');
    } finally {
      // 运行绑定只描述本次运行；结束后清空，用户当前选择仍由目标条维护。
      this.setRunPageTarget(null);
      // 已批准计划只对本次运行生效；结束后标记消费，下一次运行不再复用
      if (effectiveApprovedPlan) onPlanConsumed?.();
    }
  }

  private throwIfAborted(): void {
    if (!this.abortRequested) return;
    const error = new Error('运行已中止');
    error.name = 'AbortError';
    throw error;
  }

  abort(): void {
    this.abortRequested = true;
    // 停止时把待确认请求结算为拒绝，避免工具在用户确认后继续执行
    this.confirmResolve?.('deny');
    this.confirmResolve = null;
    this.dataGrantResolve?.('deny');
    this.dataGrantResolve = null;
    // 待处理的接管按取消结算，工具结果不会把运行卡在 waitingHandover
    this.handoverSettle?.('cancelled');
    this.handoverSettle = null;
    this.loop?.abort();
  }

  resolveConfirm(decision: ToolApprovalResponse): void {
    this.confirmResolve?.(decision);
    this.confirmResolve = null;
  }

  resolveDataGrant(scope: DataGrantScope): void {
    this.dataGrantResolve?.(scope);
    this.dataGrantResolve = null;
  }

  /** 用户对接管卡的决定：完成后恢复 running，取消后由模型决定停止或换路径。 */
  resolveHandover(outcome: HandoverOutcome): void {
    this.handoverSettle?.(outcome);
    this.handoverSettle = null;
  }

  /**
   * 切换到接管目标标签页：tabs.update + windows.update 都走既有 RPC，
   * 浏览器差异由适配层处理，UI 不做平台判断。失败只记录，不影响接管流程。
   */
  async focusHandoverTab(request: HandoverRequest): Promise<boolean> {
    if (request.tabId === undefined) return false;
    try {
      const { rpc } = await this.deps();
      await rpc.request('tabs.update', {
        tabId: request.tabId,
        updateProperties: { active: true },
      });
      if (request.windowId !== undefined) {
        await rpc.request('windows.update', {
          windowId: request.windowId,
          updateInfo: { focused: true },
        });
      }
      return true;
    } catch (err) {
      logger.warn('[Handover] 切换到目标标签页失败', err);
      return false;
    }
  }

  /**
   * 打开来源卡：优先切回来源标签页，标签失效时回退到新标签打开 URL。
   * 失败返回 false，由来源卡给出降级提示。
   */
  async openSource(source: CitationSource): Promise<boolean> {
    try {
      const { rpc } = await this.deps();
      return await openCitationSource(rpc, source);
    } catch (err) {
      logger.warn('[Sources] 打开来源失败', err);
      return false;
    }
  }

  /** 计划批准/修订后同步给当前运行；批准后恢复 running，等待模型继续。 */
  setApprovedPlan(plan: AgentPlan | null): void {
    const approved = isApprovedPlan(plan) ? plan : null;
    this.loop?.setApprovedPlan?.(approved);
    if (this.runActive) this.setStatus(approved ? 'running' : 'planReview');
  }

  /**
   * 关闭本运行记录的 agent 标签（仅限记录中的 tabIds）。
   * 用户已在工作区卡片完成二次确认；这里负责持久化清理结果。
   * 删除范围由 `closeAgentWorkspaceTabs` 按分组身份收窄后再签发票据。
   */
  async closeWorkspaceTabs(conversationId: string): Promise<CloseAgentWorkspaceResult | null> {
    try {
      // 先等待在途入组链，确保拿到最新的 groupId/tabIds；随后推进代次，
      // 让之后完成的旧链不再把已清理的 tabIds 回写到 store/IndexedDB。
      const pending = this.workspaceChain[conversationId];
      if (pending) await pending.catch(() => undefined);
      this.workspaceGeneration[conversationId] =
        (this.workspaceGeneration[conversationId] ?? 0) + 1;

      const { rpc, convManager } = await this.deps();
      let record = this.workspaceStore[conversationId];
      if (!record) {
        const conversation = await convManager.get(conversationId);
        record = conversation?.agentWorkspace ?? null;
      }
      if (!record) return null;
      const result = await closeAgentWorkspaceTabs(rpc, record);
      const next = result.record.tabIds.length > 0 ? result.record : null;
      this.workspaceStore[conversationId] = next;
      await this.persistWorkspaceRecord(conversationId, next);
      return result;
    } catch (err) {
      logger.warn('[Workspace] 关闭 agent 标签失败', err);
      return null;
    }
  }

  /** 收起本运行分组；不删除标签，分组不存在或 API 不可用时静默降级。 */
  async collapseWorkspaceGroup(
    conversationId: string,
  ): Promise<CollapseAgentWorkspaceResult | null> {
    try {
      const { rpc, convManager } = await this.deps();
      let record = this.workspaceStore[conversationId];
      if (!record) {
        const conversation = await convManager.get(conversationId);
        record = conversation?.agentWorkspace ?? null;
      }
      if (!record) return null;
      const result = await collapseAgentWorkspaceGroup(rpc, record);
      if (!result.collapsed) return result;
      this.workspaceStore[conversationId] = result.record;
      await this.persistWorkspaceRecord(conversationId, result.record);
      return result;
    } catch (err) {
      logger.warn('[Workspace] 收起分组失败', err);
      return null;
    }
  }

  /**
   * 从持久层恢复工作区：先校验分组与标签仍有效，再交给 UI。
   * 失效记录会从内存与 IndexedDB 中清除，避免刷新后展示可误删的陈旧 tabIds。
   */
  async restoreWorkspace(
    conversationId: string,
    stored?: AgentWorkspaceRecord | null,
  ): Promise<AgentWorkspaceRecord | null> {
    try {
      const { rpc, convManager } = await this.deps();
      const cached = this.workspaceStore[conversationId];
      let candidate: AgentWorkspaceRecord | null;
      if (cached !== undefined) {
        candidate = cached;
      } else if (stored !== undefined) {
        candidate = stored;
      } else {
        const conversation = await convManager.get(conversationId);
        candidate = conversation?.agentWorkspace ?? null;
      }
      if (!candidate) {
        this.workspaceStore[conversationId] = null;
        return null;
      }
      const restored = await restoreAgentWorkspace(rpc, candidate);
      this.workspaceStore[conversationId] = restored;
      if (!restored) {
        await this.persistWorkspaceRecord(conversationId, null);
        return null;
      }
      if (JSON.stringify(restored) !== JSON.stringify(candidate)) {
        await this.persistWorkspaceRecord(conversationId, restored);
      }
      return restored;
    } catch (err) {
      logger.warn('[Workspace] 恢复工作区失败，按无工作区处理', err);
      return null;
    }
  }
}

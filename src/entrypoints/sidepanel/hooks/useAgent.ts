import { useState, useCallback, useRef } from 'react';
import type {
  AgentSettings,
  AgentStatus,
  UIMessage,
  ToolCallDisplay,
  ConfirmRequest,
  TokenUsage,
} from '../types';
import type {
  CitationSource,
  ExpertModeSettings,
  JevSettings,
  ProviderConfig,
  ProviderModelConfig,
  SitePolicy,
  UserPreferences,
  WidgetStatusReason,
} from '@/shared/types';
import type { DataGrantRequest, DataGrantScope, ToolCallRecord } from '@/shared/types/agent';
import type { RunSummary } from '@/shared/types/run-summary';
import type { AgentPlan } from '@/shared/types/plan';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';
import type { HandoverOutcome, HandoverRequest } from '@/shared/types/handover';
import type { ToolApprovalResponse } from '@/agent/tool-loop-adapter';
import type { IAgentRuntime, AgentConfig } from '@/shared/types/agent';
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
import { uid } from '../utils';
import { ConfigStore } from '@/shared/storage';
import { translate } from '@/shared/i18n';
import { normalizeSitePolicy, setSitePolicyDecision } from '@/shared/site-policy';
import { collectBrowserEnv } from '@/shared/browser-env';
import { getAdapter } from '@/adapters';
import { getGrantedPermissions } from '@/shared/permissions';
import { createWebMcpTools } from '@/tools/webmcp/webmcp-tools';
import { buildLowSensitivityContext } from '@/shared/browser-context';
import type { BrowserState, LowSensitivityContext } from '@/shared/types/browser';
import { openCitationSource } from '../source-navigation';
import { getSharedRpc } from '../shared-rpc';

import type { ISkillStore } from '@/shared/types/skill';

/** 运行起点采集一次低敏浏览器上下文；失败时回退空快照。 */
async function collectRunBrowserContext(rpc: IJsonRpcClient): Promise<LowSensitivityContext> {
  try {
    const state = (await rpc.request('browser.getState')) as BrowserState;
    return buildLowSensitivityContext(state);
  } catch (err) {
    console.warn('[BrowserContext] 采集浏览器状态失败，使用空快照', err);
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

interface AgentCallbacks {
  onMessage?: (msg: UIMessage, conversationId: string) => void;
  onConfirm?: (req: ConfirmRequest) => void;
  onDataGrant?: (req: DataGrantRequest) => void;
  /** 接管请求：非 null 时展示接管卡；null 表示接管已结束（完成/取消/超时/中止） */
  onHandover?: (req: HandoverRequest | null) => void;
  onTokenUsage?: (usage: TokenUsage) => void;
  onConversationTitle?: (conversationId: string, title: string) => void;
  /** Agent 工作区更新：null 表示本轮运行开始时已清空上一轮记录 */
  onWorkspace?: (workspace: AgentWorkspaceRecord | null, conversationId: string) => void;
}

interface AgentDeps {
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

let _deps: Promise<AgentDeps> | null = null;

async function getDeps(): Promise<AgentDeps> {
  if (_deps) return _deps;
  _deps = (async () => {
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
      { createSkillTool },
      { SkillStore },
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
      import('@/tools/skill-tool'),
      import('@/shared/storage'),
    ]);

    const db = Database.getInstance();
    const convManager = new ConversationManager(db);
    const rpc = getSharedRpc();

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
          return { success: true, data: result };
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

    // Skill 伪 tool：注册到 ToolRegistry 使 LLM 可通过 function calling 调用。
    // 每次执行都会从 SkillStore 读取最新启用列表，设置变更无需重开面板。
    registry.register(createSkillTool(skillStore));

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
  })();
  return _deps;
}

function recordToDisplay(record: ToolCallRecord): ToolCallDisplay {
  const result = record.result;
  return {
    id: uid(),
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
      ? ((record.result?.data as { plan?: AgentPlan } | undefined)?.plan ?? undefined)
      : undefined;
  return {
    // 计划消息复用计划 ID，与落库的消息 ID 一致，便于批准/修订后更新同一条计划
    id: plan?.id ?? uid(),
    role: 'tool',
    content: record.toolName,
    toolCallDisplay: display,
    ...(plan ? { plan } : {}),
    timestamp: Date.now(),
    status: 'complete',
  };
}

export function useAgent() {
  const [status, setStatus] = useState<AgentStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  /** 最近一次运行的结束原因；仅 idle 转换时供外层悬浮球区分「完成/出错/中止」 */
  const [lastRunOutcome, setLastRunOutcome] = useState<WidgetStatusReason | null>(null);
  const [runningConversationId, setRunningConversationId] = useState<string | null>(null);
  /** 本次运行启动时核验并绑定的网页目标；运行结束后清空，不代表用户当前选择。 */
  const [runPageTarget, setRunPageTarget] = useState<PageTargetBinding | null>(null);
  const cbRef = useRef<AgentCallbacks>({});
  const loopRef = useRef<IAgentRuntime | null>(null);
  const runActiveRef = useRef(false);
  const confirmResolveRef = useRef<((value: ToolApprovalResponse) => void) | null>(null);
  const dataGrantResolveRef = useRef<((value: DataGrantScope) => void) | null>(null);
  /** 结算当前接管请求（完成/取消/中止）；null 表示没有待处理的接管 */
  const handoverSettleRef = useRef<((outcome: HandoverOutcome) => void) | null>(null);
  /** 本页最近一次运行的工作区记录：优先于读库，避免运行中清理拿到旧记录 */
  const workspaceStoreRef = useRef<Record<string, AgentWorkspaceRecord | null>>({});
  /** 每个会话的运行代次：清理/新运行后让在途入组链失效，避免旧 tabIds 回写 */
  const workspaceGenerationRef = useRef<Record<string, number>>({});
  /** 每个会话当前入组链尾：清理前先等待，确保读到最新的分组结果 */
  const workspaceChainRef = useRef<Record<string, Promise<void>>>({});
  /** 工作区持久化串行链：运行中自动保存与用户清理按顺序落库 */
  const workspacePersistChainRef = useRef<Promise<void>>(Promise.resolve());

  const persistWorkspaceRecord = useCallback(
    async (conversationId: string, record: AgentWorkspaceRecord | null): Promise<void> => {
      try {
        const { convManager } = await getDeps();
        const task = workspacePersistChainRef.current
          .then(() =>
            Promise.resolve(convManager.update(conversationId, { agentWorkspace: record })),
          )
          .then(() => undefined)
          .catch((err) => {
            console.warn('[Workspace] 保存 Agent 工作区失败', err);
          });
        workspacePersistChainRef.current = task;
        await task;
      } catch (err) {
        console.warn('[Workspace] 保存 Agent 工作区失败', err);
      }
    },
    [],
  );

  const setCallbacks = useCallback((cb: AgentCallbacks) => {
    cbRef.current = cb;
  }, []);

  const run = useCallback(
    async (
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
    ) => {
      setRunningConversationId(conversationId);
      setRunPageTarget(pageTarget ?? null);
      setError(null);
      runActiveRef.current = true;

      const userMsg: UIMessage = {
        id: uid(),
        role: 'user',
        content: userMessage,
        timestamp: Date.now(),
        status: 'complete',
      };
      cbRef.current.onMessage?.(userMsg, conversationId);

      const assistantMsg: UIMessage = {
        id: uid(),
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        status: 'streaming',
      };
      cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);

      /** 运行层回传的低敏摘要；完成/中止/出错都可能在 run() 返回前写入 */
      let runSummary: RunSummary | undefined;

      try {
        setStatus('streaming');

        const { ToolLoopAdapter, registry, guardrail, convManager, LlmClient, rpc } =
          await getDeps();

        // ── Agent 工作区（F9）：本次运行新建标签的可选分组 ──
        // 分组是附加行为：任何失败都只记录为「未分组」，不影响工具结果与任务推进。
        // 每次新运行先清空上一轮记录并推进代次，避免旧入组链/旧卡片回写。
        const workspaceGeneration = (workspaceGenerationRef.current[conversationId] ?? 0) + 1;
        workspaceGenerationRef.current[conversationId] = workspaceGeneration;
        let workspace: AgentWorkspaceRecord | null = null;
        let workspaceChain: Promise<void> = Promise.resolve();
        const recordedWorkspaceTabIds = new Set<number>();
        workspaceStoreRef.current[conversationId] = null;
        cbRef.current.onWorkspace?.(null, conversationId);
        void persistWorkspaceRecord(conversationId, null);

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
          console.warn('[Workspace] 读取会话标题失败，使用兜底分组标题', workspaceError);
        }

        const publishWorkspace = (next: AgentWorkspaceRecord) => {
          workspace = next;
          workspaceStoreRef.current[conversationId] = next;
          cbRef.current.onWorkspace?.(next, conversationId);
          void persistWorkspaceRecord(conversationId, next);
        };

        const recordOpenedTab = (tab: OpenedAgentTab) => {
          if (workspaceGenerationRef.current[conversationId] !== workspaceGeneration) return;
          if (recordedWorkspaceTabIds.has(tab.tabId)) return;
          recordedWorkspaceTabIds.add(tab.tabId);
          const base = workspace ?? createAgentWorkspaceRecord(workspaceGroupTitle);
          publishWorkspace(withWorkspaceTab(base, tab.tabId));
          workspaceChain = workspaceChain
            .then(async () => {
              if (workspaceGenerationRef.current[conversationId] !== workspaceGeneration) return;
              if (!workspace) return;
              const grouped = await addTabToAgentWorkspace(rpc, workspace, tab);
              // 入组 RPC 期间用户可能已关闭工作区：失效链不再回写旧 tabIds。
              if (workspaceGenerationRef.current[conversationId] !== workspaceGeneration) return;
              publishWorkspace(grouped);
            })
            .catch((workspaceError) => {
              // 入组失败不影响工具结果；标签仍保留在记录里供「关闭 agent 标签」使用。
              console.warn('[Workspace] 自动入组失败，按未分组处理', workspaceError);
            });
          workspaceChainRef.current[conversationId] = workspaceChain;
        };

        const savedAgentSettings =
          await ConfigStore.getInstance().get<AgentSettings>('agentSettings');
        const savedJevSettings = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
        const savedExpertModeSettings =
          await ConfigStore.getInstance().get<ExpertModeSettings>('expertModeSettings');
        const savedPreferences =
          await ConfigStore.getInstance().get<UserPreferences>('preferences');
        const savedSitePolicy = await ConfigStore.getInstance().get<SitePolicy>('sitePolicy');
        const agentConfig: AgentConfig = {
          maxToolRounds: savedAgentSettings?.maxToolRounds ?? 99,
          contextWindowTokens: modelConfig?.limit?.context ?? 128000,
          tokenBudgetMargin: 4096,
          reasoningEffort,
          systemPrompt: savedAgentSettings?.systemPrompt,
          readOnlyMode: savedPreferences?.readOnlyMode === true,
          sitePolicy: savedSitePolicy,
          approvedPlan,
        };
        const generateTitle = () => {
          console.debug('[Title] fire-and-forget 启动', { conversationId, model });
          void convManager
            .generateTitle(conversationId, new LlmClient(providerConfig, model), model)
            .then((title) => {
              if (title) {
                console.debug('[Title] 生成成功, 通知 UI', { conversationId, title });
                cbRef.current.onConversationTitle?.(conversationId, title);
              } else {
                console.debug('[Title] 生成返回空, 可能是非默认标题或条件不满足', {
                  conversationId,
                });
              }
            })
            .catch((titleError) =>
              console.warn('[Conversation] Failed to generate title', titleError),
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
              setStatus('waitingConfirmation');
              confirmResolveRef.current = (decision: ToolApprovalResponse) => {
                // 用户已给出决定：立即离开「等待确认」。
                setStatus('running');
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
                          console.warn('[SitePolicy] 保存站点决定失败', err);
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
                      console.warn('[Policy] 审批票据签发失败', err);
                    }
                  }

                  const alwaysAllowTargets = request.sites ?? (request.site ? [request.site] : []);
                  if (decision === 'allow-always') {
                    for (const target of alwaysAllowTargets) {
                      if (target.sensitive === true) {
                        // 不变量下沉到审批层：敏感站点即使收到 allow-always 也只按本次放行。
                        console.warn('[SitePolicy] 敏感站点不支持始终允许，按仅本次处理');
                        continue;
                      }
                      try {
                        await persistSiteDecision(target, 'allow');
                      } catch (err) {
                        // 保存失败时本次批准仍然有效，但站点不会被记住。
                        console.warn('[SitePolicy] 保存站点决定失败', err);
                      }
                    }
                  }
                  resolve(decision);
                })();
              };
              cbRef.current.onConfirm?.({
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
                console.warn('[PageTarget] 运行中核验目标失败', err);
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
        );
        loopRef.current = adapter;
        const displayedToolCallIds = new Set<string>();
        const browserContext = await collectRunBrowserContext(rpc);

        const output = await adapter.run({
          conversationId,
          userMessage,
          userMessageId: userMsg.id,
          providerConfig,
          model,
          modelConfig,
          reasoningEffort,
          expertModeSettings: savedExpertModeSettings ?? { enabled: false, switches: {} },
          grantedPermissions: await getGrantedPermissions(),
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
            onRunSummary: (summary) => {
              runSummary = summary;
            },
            onRequestDataGrant: (request) =>
              new Promise<DataGrantScope>((resolve) => {
                setStatus('waitingConfirmation');
                dataGrantResolveRef.current = (scope: DataGrantScope) => {
                  setStatus('running');
                  resolve(scope);
                };
                if (!cbRef.current.onDataGrant) {
                  dataGrantResolveRef.current = null;
                  setStatus('running');
                  resolve('deny');
                  return;
                }
                cbRef.current.onDataGrant(request);
              }),
            onRequestHandover: (handover, signal) =>
              new Promise<HandoverOutcome>((resolve) => {
                // 没有 UI 订阅时立即按取消结算：暂停一个无人能恢复的运行没有意义
                if (!cbRef.current.onHandover) {
                  resolve('cancelled');
                  return;
                }
                let settled = false;
                const finish = (outcome: HandoverOutcome) => {
                  if (settled) return;
                  settled = true;
                  signal.removeEventListener('abort', onAbort);
                  handoverSettleRef.current = null;
                  cbRef.current.onHandover?.(null);
                  setStatus(runActiveRef.current ? 'running' : 'idle');
                  resolve(outcome);
                };
                // 超时/运行中止/工具结算都会 abort 该信号：收起卡片并按取消结算
                function onAbort() {
                  finish('cancelled');
                }
                signal.addEventListener('abort', onAbort, { once: true });
                handoverSettleRef.current = finish;
                setStatus('waitingHandover');
                cbRef.current.onHandover(handover);
              }),
            onStreamChunk: (chunk: string) => {
              // 工具执行结束、文本恢复输出：从 running 回到 streaming（思考/生成中）
              setStatus((current) =>
                current === 'streaming' || current === 'idle' || current === 'planReview'
                  ? current
                  : 'streaming',
              );
              // 工具调用后开启新的文本气泡
              if (assistantMsg.status === 'complete') {
                cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);
                assistantMsg.id = uid();
                assistantMsg.content = '';
                assistantMsg.reasoningContent = undefined;
                assistantMsg.toolCallDisplay = undefined;
                assistantMsg.status = 'streaming';
                assistantMsg.timestamp = Date.now();
              }
              assistantMsg.content += chunk;
              cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);
            },
            onReasoningChunk: (chunk: string) => {
              const existing = assistantMsg.reasoningContent ?? '';
              assistantMsg.reasoningContent = existing + chunk;
              cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);
            },
            onToolCall: (record: ToolCallRecord) => {
              // Agent 新建标签自动进入本运行工作区分组；失败静默降级为不分组。
              const openedTab = extractOpenedAgentTab(record);
              if (openedTab) recordOpenedTab(openedTab);
              // 计划提交后进入 planReview，等待用户批准/拒绝；应用层不会暂停循环，
              // 后续变更动作会被 Guardrail 硬门槛拦截，批准后恢复执行
              const submittedPlan =
                record.toolName === TASK_PROPOSE_PLAN_TOOL_NAME
                  ? ((record.result?.data as { plan?: AgentPlan } | undefined)?.plan ?? undefined)
                  : undefined;
              if (submittedPlan?.status === 'proposed') {
                setStatus('planReview');
              } else {
                // 工具即将执行：进入 running（外部映射为 working），直到下一段文本恢复输出
                setStatus('running');
              }
              // 当前 assistant 消息如有内容则先终结，保证思考/文本/工具按时间顺序分格
              if (assistantMsg.content || assistantMsg.reasoningContent) {
                cbRef.current.onMessage?.(
                  { ...assistantMsg, status: 'complete', toolCallDisplay: undefined },
                  conversationId,
                );
              }
              const display = recordToDisplay(record);
              // toolCallId 可选：缺 id 时不登记（否则多条无 id 的调用会互相顶掉，
              // 后置的兼容循环把它们全判为“已展示”而漏掉）
              if (record.toolCallId) displayedToolCallIds.add(record.toolCallId);
              cbRef.current.onMessage?.(createToolMessage(record, display), conversationId);
              // 重置 assistant 消息准备接收下一轮文本
              assistantMsg.id = uid();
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
          const openedTab = extractOpenedAgentTab(record);
          if (openedTab) recordOpenedTab(openedTab);
          const display = recordToDisplay(record);
          cbRef.current.onMessage?.(createToolMessage(record, display), conversationId);
        }

        // 运行末尾的可疑内容汇总：只在有命中时出现一次
        const suspiciousCount = output.toolCalls.filter(
          (record) => record.result?.suspicious?.rules.length,
        ).length;
        if (suspiciousCount > 0) {
          cbRef.current.onMessage?.(
            {
              id: uid(),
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
          cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);
        }
        if (output.tokenUsage) {
          cbRef.current.onTokenUsage?.(output.tokenUsage);
        }
        setRunningConversationId(null);
        setLastRunOutcome('complete');
        runActiveRef.current = false;
        loopRef.current = null;
        setStatus('idle');
        generateTitle();
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          assistantMsg.content += '\n\n*操作已中止*';
          if (runSummary) assistantMsg.runSummary = runSummary;
          assistantMsg.status = 'complete';
          cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);
          setRunningConversationId(null);
          setLastRunOutcome('abort');
          runActiveRef.current = false;
          loopRef.current = null;
          setStatus('idle');
          return;
        }
        assistantMsg.status = 'error';
        assistantMsg.content = `错误: ${(err as Error).message}`;
        if (runSummary) assistantMsg.runSummary = runSummary;
        cbRef.current.onMessage?.({ ...assistantMsg }, conversationId);
        setError((err as Error).message);
        setRunningConversationId(null);
        setLastRunOutcome('error');
        runActiveRef.current = false;
        loopRef.current = null;
        setStatus('idle');
      } finally {
        // 运行绑定只描述本次运行；结束后清空，用户当前选择仍由目标条维护。
        setRunPageTarget(null);
        // 已批准计划只对本次运行生效；结束后标记消费，下一次运行不再复用
        if (approvedPlan) onPlanConsumed?.();
      }
    },
    [],
  );

  const abort = useCallback(() => {
    // 停止时把待确认请求结算为拒绝，避免工具在用户确认后继续执行
    confirmResolveRef.current?.('deny');
    confirmResolveRef.current = null;
    dataGrantResolveRef.current?.('deny');
    dataGrantResolveRef.current = null;
    // 待处理的接管按取消结算，工具结果不会把运行卡在 waitingHandover
    handoverSettleRef.current?.('cancelled');
    handoverSettleRef.current = null;
    loopRef.current?.abort();
  }, []);

  const resolveConfirm = useCallback((decision: ToolApprovalResponse) => {
    confirmResolveRef.current?.(decision);
    confirmResolveRef.current = null;
  }, []);

  const resolveDataGrant = useCallback((scope: DataGrantScope) => {
    dataGrantResolveRef.current?.(scope);
    dataGrantResolveRef.current = null;
  }, []);

  /** 用户对接管卡的决定：完成后恢复 running，取消后由模型决定停止或换路径。 */
  const resolveHandover = useCallback((outcome: HandoverOutcome) => {
    handoverSettleRef.current?.(outcome);
    handoverSettleRef.current = null;
  }, []);

  /**
   * 切换到接管目标标签页：tabs.update + windows.update 都走既有 RPC，
   * 浏览器差异由适配层处理，UI 不做平台判断。失败只记录，不影响接管流程。
   */
  const focusHandoverTab = useCallback(async (request: HandoverRequest): Promise<boolean> => {
    if (request.tabId === undefined) return false;
    try {
      const { rpc } = await getDeps();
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
      console.warn('[Handover] 切换到目标标签页失败', err);
      return false;
    }
  }, []);

  /**
   * 打开来源卡：优先切回来源标签页，标签失效时回退到新标签打开 URL。
   * 失败返回 false，由来源卡给出降级提示。
   */
  const openSource = useCallback(async (source: CitationSource): Promise<boolean> => {
    try {
      const { rpc } = await getDeps();
      return await openCitationSource(rpc, source);
    } catch (err) {
      console.warn('[Sources] 打开来源失败', err);
      return false;
    }
  }, []);

  /** 计划批准/修订后同步给当前运行；批准后恢复 running，等待模型继续。 */
  const setApprovedPlan = useCallback((plan: AgentPlan | null) => {
    loopRef.current?.setApprovedPlan?.(plan);
    if (runActiveRef.current) setStatus(plan ? 'running' : 'planReview');
  }, []);

  /**
   * 关闭本运行记录的 agent 标签（仅限记录中的 tabIds）。
   * 用户已在工作区卡片完成二次确认；这里负责持久化清理结果。
   * 删除范围由 `closeAgentWorkspaceTabs` 按分组身份收窄后再签发票据。
   */
  const closeWorkspaceTabs = useCallback(
    async (conversationId: string): Promise<CloseAgentWorkspaceResult | null> => {
      try {
        // 先等待在途入组链，确保拿到最新的 groupId/tabIds；随后推进代次，
        // 让之后完成的旧链不再把已清理的 tabIds 回写到 store/IndexedDB。
        const pending = workspaceChainRef.current[conversationId];
        if (pending) await pending.catch(() => undefined);
        workspaceGenerationRef.current[conversationId] =
          (workspaceGenerationRef.current[conversationId] ?? 0) + 1;

        const { rpc, convManager } = await getDeps();
        let record = workspaceStoreRef.current[conversationId];
        if (!record) {
          const conversation = await convManager.get(conversationId);
          record = conversation?.agentWorkspace ?? null;
        }
        if (!record) return null;
        const result = await closeAgentWorkspaceTabs(rpc, record);
        const next = result.record.tabIds.length > 0 ? result.record : null;
        workspaceStoreRef.current[conversationId] = next;
        await persistWorkspaceRecord(conversationId, next);
        return result;
      } catch (err) {
        console.warn('[Workspace] 关闭 agent 标签失败', err);
        return null;
      }
    },
    [persistWorkspaceRecord],
  );

  /** 收起本运行分组；不删除标签，分组不存在或 API 不可用时静默降级。 */
  const collapseWorkspaceGroup = useCallback(
    async (conversationId: string): Promise<CollapseAgentWorkspaceResult | null> => {
      try {
        const { rpc, convManager } = await getDeps();
        let record = workspaceStoreRef.current[conversationId];
        if (!record) {
          const conversation = await convManager.get(conversationId);
          record = conversation?.agentWorkspace ?? null;
        }
        if (!record) return null;
        const result = await collapseAgentWorkspaceGroup(rpc, record);
        if (!result.collapsed) return result;
        workspaceStoreRef.current[conversationId] = result.record;
        await persistWorkspaceRecord(conversationId, result.record);
        return result;
      } catch (err) {
        console.warn('[Workspace] 收起分组失败', err);
        return null;
      }
    },
    [persistWorkspaceRecord],
  );

  /**
   * 从持久层恢复工作区：先校验分组与标签仍有效，再交给 UI。
   * 失效记录会从内存与 IndexedDB 中清除，避免刷新后展示可误删的陈旧 tabIds。
   */
  const restoreWorkspace = useCallback(
    async (
      conversationId: string,
      stored?: AgentWorkspaceRecord | null,
    ): Promise<AgentWorkspaceRecord | null> => {
      try {
        const { rpc, convManager } = await getDeps();
        const cached = workspaceStoreRef.current[conversationId];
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
          workspaceStoreRef.current[conversationId] = null;
          return null;
        }
        const restored = await restoreAgentWorkspace(rpc, candidate);
        workspaceStoreRef.current[conversationId] = restored;
        if (!restored) {
          await persistWorkspaceRecord(conversationId, null);
          return null;
        }
        if (JSON.stringify(restored) !== JSON.stringify(candidate)) {
          await persistWorkspaceRecord(conversationId, restored);
        }
        return restored;
      } catch (err) {
        console.warn('[Workspace] 恢复工作区失败，按无工作区处理', err);
        return null;
      }
    },
    [persistWorkspaceRecord],
  );

  return {
    status,
    error,
    lastRunOutcome,
    run,
    abort,
    setCallbacks,
    resolveConfirm,
    resolveDataGrant,
    resolveHandover,
    focusHandoverTab,
    openSource,
    setApprovedPlan,
    closeWorkspaceTabs,
    collapseWorkspaceGroup,
    restoreWorkspace,
    runningConversationId,
    runPageTarget,
  };
}

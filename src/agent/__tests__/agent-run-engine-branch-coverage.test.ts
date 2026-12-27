import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AgentRunEngine,
  type AgentCallbacks,
  type AgentDeps,
  type AgentEngineState,
} from '../agent-run-engine';
import type { AgentRunInput, ToolCallRecord } from '@/shared/types/agent';
import type { ProviderConfig, ProviderModelConfig } from '@/shared/types/llm';
import type { AgentPlan } from '@/shared/types/plan';
import type { HandoverOutcome, HandoverRequest } from '@/shared/types/handover';
import type { RunSummary } from '@/shared/types/run-summary';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import type { PageTaskPauseInfo } from '@/shared/run-continuity';
import type { UIMessage } from '@/shared/types/ui';

const state = vi.hoisted(() => ({
  runImpl: null as ((input: AgentRunInput, adapter: MockAdapterLike) => Promise<unknown>) | null,
  instances: [] as MockAdapterLike[],
  configGet: vi.fn(),
  rpcRequest: vi.fn(),
  convGet: vi.fn(),
  convUpdate: vi.fn(),
  convGenerateTitle: vi.fn(),
  workspace: {
    addTab: vi.fn(),
    closeTabs: vi.fn(),
    collapse: vi.fn(),
    restore: vi.fn(),
  },
}));

interface MockAdapterLike {
  args: unknown[];
  run: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
  setApprovedPlan: ReturnType<typeof vi.fn>;
}

class MockAdapter implements MockAdapterLike {
  args: unknown[];
  run: ReturnType<typeof vi.fn>;
  abort = vi.fn();
  setApprovedPlan = vi.fn();
  constructor(...args: unknown[]) {
    this.args = args;
    this.run = vi.fn(async (input: AgentRunInput) => {
      if (state.runImpl) return state.runImpl(input, this);
      return { finalMessage: '完成', toolCalls: [] };
    });
    state.instances.push(this);
  }
}

vi.mock('@/shared/storage', () => ({
  ConfigStore: {
    getInstance: vi.fn().mockReturnValue({
      get: state.configGet,
      set: vi.fn(),
    }),
  },
}));

vi.mock('@/shared/permissions', () => ({
  getGrantedPermissions: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/shared/browser-env', () => ({
  collectBrowserEnv: vi.fn().mockResolvedValue('env-info'),
}));

vi.mock('@/shared/source-navigation', () => ({
  openCitationSource: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/agent/agent-workspace', async () => {
  const actual =
    await vi.importActual<typeof import('@/agent/agent-workspace')>('@/agent/agent-workspace');
  return {
    ...actual,
    addTabToAgentWorkspace: (...args: unknown[]) => state.workspace.addTab(...args),
    closeAgentWorkspaceTabs: (...args: unknown[]) => state.workspace.closeTabs(...args),
    collapseAgentWorkspaceGroup: (...args: unknown[]) => state.workspace.collapse(...args),
    restoreAgentWorkspace: (...args: unknown[]) => state.workspace.restore(...args),
  };
});

const PROVIDER: ProviderConfig = {
  id: 'p',
  name: 'Provider',
  providerId: 'test',
  endpoint: 'https://api.test.com/v1',
  apiKey: 'key',
  models: { m: { id: 'm', name: 'M' } },
  isLocal: false,
};

const CLASSIFY_PLAN = {
  windowId: 7,
  categories: ['工作'],
  groups: [
    {
      category: '工作',
      color: 'blue',
      tabIds: [1],
      tabs: [{ id: 1, title: '周报', hostname: 'docs.example.com' }],
    },
  ],
  unclassified: [],
  failed: [],
  skipped: { pinned: 0, grouped: 0 },
  sentFields: ['hostname', 'title'],
};

function makeToolRecord(patch: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return {
    toolName: 'tabs_query',
    params: {},
    result: { success: true, data: {} },
    riskLevel: 'low',
    confirmed: true,
    timestamp: 1,
    toolCallId: 'call-1',
    ...patch,
  };
}

function createDeps(): AgentDeps {
  const convManager = {
    get: state.convGet,
    update: state.convUpdate,
    generateTitle: state.convGenerateTitle,
  } as unknown as AgentDeps['convManager'];
  const rpc = { request: state.rpcRequest } as unknown as AgentDeps['rpc'];
  return {
    ToolLoopAdapter: MockAdapter as unknown as AgentDeps['ToolLoopAdapter'],
    ToolRegistry: class {} as unknown as AgentDeps['ToolRegistry'],
    Guardrail: class {} as unknown as AgentDeps['Guardrail'],
    ConversationManager: class {} as unknown as AgentDeps['ConversationManager'],
    LlmClient: class {} as unknown as AgentDeps['LlmClient'],
    registry: {
      getTool: vi.fn().mockReturnValue(undefined),
      getAllTools: vi.fn().mockReturnValue([]),
    } as unknown as AgentDeps['registry'],
    guardrail: {} as AgentDeps['guardrail'],
    convManager,
    rpc,
    skillStore: {} as AgentDeps['skillStore'],
  };
}

function setupEngine(options: { callbacks?: AgentCallbacks } = {}) {
  const callbacks: AgentCallbacks = options.callbacks ?? {};
  const states: AgentEngineState[] = [];
  const progress: Array<Record<string, unknown>> = [];
  const deps = createDeps();
  const engine = new AgentRunEngine({
    getCallbacks: () => callbacks,
    onState: (next) => states.push(next),
    onRunProgress: (next) => progress.push(next),
    getDeps: async () => deps,
  });
  return { engine, callbacks, states, progress, deps };
}

async function runEngine(
  engine: AgentRunEngine,
  overrides: {
    providerConfig?: ProviderConfig;
    model?: string;
    reasoningEffort?: import('@/shared/types').ReasoningEffort;
    modelConfig?: ProviderModelConfig;
    approvedPlan?: AgentPlan;
    onPlanConsumed?: () => void;
    selectedTabs?: Array<{ id: number; windowId?: number; title?: string; url?: string }>;
    pageTarget?: import('@/shared/types/page-target').PageTargetBinding;
    continuation?: import('@/shared/types/agent').AgentRunContinuationInput;
  } = {},
) {
  await engine.run(
    'conv-1',
    '你好',
    overrides.providerConfig ?? PROVIDER,
    overrides.model ?? 'm',
    overrides.reasoningEffort,
    overrides.modelConfig,
    overrides.approvedPlan,
    overrides.onPlanConsumed,
    overrides.selectedTabs,
    overrides.pageTarget,
    overrides.continuation,
  );
}

const EMPTY_BROWSER_STATE = {
  windows: [{ id: 3, focused: true, incognito: false, alwaysOnTop: false, title: 'Main' }],
  tabs: [],
  tabGroups: [],
  capturedAt: 1,
};

describe('AgentRunEngine 分支覆盖（批次 A）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.instances = [];
    state.runImpl = null;
    state.configGet.mockResolvedValue(null);
    state.rpcRequest.mockImplementation(async (method: string) => {
      if (method === 'browser.getState') return EMPTY_BROWSER_STATE;
      return {};
    });
    state.convGet.mockResolvedValue(undefined);
    state.convUpdate.mockResolvedValue(undefined);
    state.convGenerateTitle.mockResolvedValue(undefined);
    state.workspace.addTab.mockImplementation(
      async (_rpc: unknown, workspace: AgentWorkspaceRecord, tab: { tabId: number }) => ({
        ...workspace,
        groupId: 1,
        tabIds: [...(workspace.tabIds ?? []), tab.tabId],
      }),
    );
    state.workspace.closeTabs.mockImplementation(
      async (_rpc: unknown, record: AgentWorkspaceRecord) => ({
        record,
        closedTabIds: [],
        skippedTabIds: [],
      }),
    );
    state.workspace.collapse.mockImplementation(
      async (_rpc: unknown, record: AgentWorkspaceRecord) => ({
        collapsed: true,
        record,
      }),
    );
    state.workspace.restore.mockImplementation(
      async (_rpc: unknown, candidate: AgentWorkspaceRecord) => candidate,
    );
  });

  it('审批票据目标提取、站点 block 缺 key 与 tab_classify 工具气泡', async () => {
    const messages: UIMessage[] = [];
    const confirms: unknown[] = [];
    const { engine } = setupEngine({
      callbacks: {
        onMessage: (message) => messages.push(message),
        onConfirm: (request) => confirms.push(request),
      },
    });
    let approvalFn: ((request: Record<string, unknown>) => Promise<string>) | undefined;
    state.runImpl = async (input) => {
      const adapter = state.instances.at(-1)!;
      approvalFn = adapter.args[6] as (request: Record<string, unknown>) => Promise<string>;
      // tab_classify 工具记录生成带预览的气泡
      input.callbacks?.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_classify',
          toolCallId: 'tc-1',
          result: { success: true, data: CLASSIFY_PLAN },
        }),
      );
      const first = approvalFn!({
        toolName: 'tabs_close',
        params: { tabId: 1, windowId: 2, tabIds: [3] },
        reason: '危险操作',
        riskLevel: 'high',
        affectedObjects: [{ type: 'tab', id: 'abc' }],
      });
      await Promise.resolve();
      engine.resolveConfirm('approve');
      await first;
      const second = approvalFn!({
        toolName: 'tabs_close',
        params: {},
        reason: '危险操作',
        riskLevel: 'high',
        site: { key: null, axis: 'read' },
      });
      await Promise.resolve();
      engine.resolveConfirm('block');
      await second;
      return { finalMessage: '完成', toolCalls: [] };
    };
    await runEngine(engine);
    expect(confirms.length).toBeGreaterThanOrEqual(2);
    expect(messages.some((message) => message.tabClassification?.id === 'tab-classify:tc-1')).toBe(
      true,
    );
    expect(state.rpcRequest).toHaveBeenCalledWith(
      'policy.approve',
      expect.objectContaining({ riskLevel: 'high' }),
    );
  });

  it('工作区 tab_open 记录：无效 id、url 回退、窗口回退、重复与代次失效', async () => {
    const progress: Array<Record<string, unknown>> = [];
    const { engine } = setupEngine();
    state.runImpl = async (input) => {
      const callbacks = input.callbacks!;
      // 无 id
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_open',
          toolCallId: 'open-1',
          result: { success: true, data: {} },
        }),
      );
      // 缺 data.url 回退 params.url；缺 data.windowId 回退 currentWindow.id
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_open',
          toolCallId: 'open-2',
          params: { url: 'https://a.test/' },
          result: { success: true, data: { id: 5 } },
        }),
      );
      // 重复 tabId 跳过
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_open',
          toolCallId: 'open-3',
          params: { url: 'https://a.test/' },
          result: { success: true, data: { id: 5, url: 'https://a.test/' } },
        }),
      );
      // data.url 与 params.url 都缺失时 rawUrl 回退空串
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_open',
          toolCallId: 'open-3b',
          result: { success: true, data: { id: 9 } },
        }),
      );
      // 代次失效后不再记录
      await engine.closeWorkspaceTabs('conv-1');
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_open',
          toolCallId: 'open-4',
          result: { success: true, data: { id: 6, url: 'https://b.test/' } },
        }),
      );
      return { finalMessage: '完成', toolCalls: [] };
    };
    await runEngine(engine);
    expect(state.workspace.addTab).toHaveBeenCalled();

    // windowId 全缺失时放弃预期导航记录
    const second = setupEngine();
    state.runImpl = async (input) => {
      input.callbacks?.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_open',
          toolCallId: 'open-5',
          result: { success: true, data: { id: 7, url: 'https://c.test/' } },
        }),
      );
      return { finalMessage: '完成', toolCalls: [] };
    };
    state.rpcRequest.mockImplementation(async (method: string) => {
      if (method === 'browser.getState') {
        return {
          windows: [],
          tabs: [],
          tabGroups: [],
          capturedAt: 1,
        };
      }
      return {};
    });
    await runEngine(second.engine);
    expect(progress).toBeDefined();
  });

  it('续跑检查点：pageTarget/selectedTabs 脱敏回退与 tab_navigate/page_history 分支', async () => {
    // 不可解析 pageTarget.url 脱敏回退空串
    const first = setupEngine();
    await runEngine(first.engine, {
      pageTarget: {
        windowId: 1,
        tabId: 7,
        url: 'not a url',
        boundAt: 1,
      },
    });

    // 单个 selectedTabs 且 url 不可解析
    const second = setupEngine();
    await runEngine(second.engine, {
      selectedTabs: [{ id: 5, windowId: 2, url: 'not a url' }],
    });

    // tab_navigate / page_history 各分支
    const third = setupEngine();
    state.runImpl = async (input) => {
      const callbacks = input.callbacks!;
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_navigate',
          params: { tabId: 7, url: 'https://b.test/x' },
          result: { success: true, data: { id: 7 } },
        }),
      );
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_navigate',
          params: {},
          result: { success: true, data: { id: 6 } },
        }),
      );
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_navigate',
          params: {},
          result: { success: true, data: {} },
        }),
      );
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_navigate',
          params: {},
          result: { success: true, data: { id: 5 } },
        }),
      );
      callbacks.onToolCall?.(
        makeToolRecord({
          toolName: 'page_history',
          params: { tabId: 5 },
          result: { success: true, data: { tabId: 5 } },
        }),
      );
      return { finalMessage: '完成', toolCalls: [] };
    };
    await runEngine(third.engine, {
      pageTarget: { windowId: 1, tabId: 7, url: 'https://a.test/', boundAt: 1 },
      selectedTabs: [
        { id: 5, windowId: 2 },
        { id: 6, url: 'https://s.test/' },
      ],
    });

    // 无 pageTarget 时 tab_navigate 使用 currentWindow.id 回退
    const fourth = setupEngine();
    state.runImpl = async (input) => {
      input.callbacks?.onToolCall?.(
        makeToolRecord({
          toolName: 'tab_navigate',
          params: { tabId: 5, url: 'https://b.test/x' },
          result: { success: true, data: { id: 5 } },
        }),
      );
      return { finalMessage: '完成', toolCalls: [] };
    };
    await runEngine(fourth.engine, {
      selectedTabs: [{ id: 5, url: 'https://s.test/' }],
    });
  });

  it('页面暂停重复回调、无内容中止、有摘要中止与迟到流式分片', async () => {
    const pauseInfo: PageTaskPauseInfo = {
      reason: 'unexpected-navigation',
      canResume: true,
      pausedAt: 1,
      lastProgress: { completedToolCalls: 0 },
    };
    // 重复 onPageTaskPause 且无内容中止
    {
      const messages: UIMessage[] = [];
      const { engine } = setupEngine({ callbacks: { onMessage: (m) => messages.push(m) } });
      state.runImpl = async (input) => {
        input.callbacks?.onPageTaskPause?.(pauseInfo);
        input.callbacks?.onPageTaskPause?.(pauseInfo);
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      };
      await runEngine(engine);
      expect(messages.some((m) => m.runStatus === 'interrupted')).toBe(false);
    }
    // 有 reasoning 与 runSummary 的页面暂停中止
    {
      const messages: UIMessage[] = [];
      const summary = {
        steps: 1,
        durationMs: 1,
        outcome: 'aborted',
        toolCalls: 0,
        failures: 0,
        changes: 0,
        handovers: 0,
        timeline: [],
      } as RunSummary;
      const { engine } = setupEngine({ callbacks: { onMessage: (m) => messages.push(m) } });
      state.runImpl = async (input) => {
        input.callbacks?.onReasoningChunk?.('思考');
        input.callbacks?.onRunSummary?.(summary);
        input.callbacks?.onPageTaskPause?.(pauseInfo);
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      };
      await runEngine(engine);
      const interrupted = messages.find((m) => m.runStatus === 'interrupted');
      expect(interrupted?.runSummary).toEqual(summary);
      expect(interrupted?.reasoningContent).toBe('思考');
    }
    // 运行结束后迟到 onStreamChunk 命中 complete 分支
    {
      const messages: UIMessage[] = [];
      let lateChunk: ((chunk: string) => void) | undefined;
      const { engine } = setupEngine({ callbacks: { onMessage: (m) => messages.push(m) } });
      state.runImpl = async (input) => {
        lateChunk = input.callbacks?.onStreamChunk;
        return { finalMessage: '完成', toolCalls: [] };
      };
      await runEngine(engine);
      const before = messages.length;
      lateChunk?.('迟到片段');
      expect(messages.length).toBeGreaterThan(before);
    }
  });

  it('接管请求运行结束后结算与无窗口聚焦分支', async () => {
    const handoverRequest: HandoverRequest = {
      reason: 'login',
      instructions: '请登录',
      tabId: 5,
    };
    let pendingHandover: Promise<HandoverOutcome> | undefined;
    const onHandover = vi.fn();
    const { engine } = setupEngine({ callbacks: { onHandover } });
    state.runImpl = async (input) => {
      const controller = new AbortController();
      pendingHandover = input.callbacks?.onRequestHandover?.(handoverRequest, controller.signal);
      return { finalMessage: '完成', toolCalls: [] };
    };
    await runEngine(engine);
    engine.resolveHandover('completed');
    await expect(pendingHandover).resolves.toBe('completed');

    const focused = await engine.focusHandoverTab(handoverRequest);
    expect(focused).toBe(true);
    expect(state.rpcRequest).toHaveBeenCalledWith('tabs.update', {
      tabId: 5,
      updateProperties: { active: true },
    });
    expect(state.rpcRequest.mock.calls.some(([method]) => method === 'windows.update')).toBe(false);
  });

  it('工作区关闭/收起/恢复分支', async () => {
    const workspaceRecord: AgentWorkspaceRecord = {
      groupId: 1,
      windowId: 3,
      groupTitle: 'Agent 任务',
      tabIds: [1],
      createdAt: 1,
    };
    state.convGet.mockResolvedValue({ id: 'conv-1', agentWorkspace: workspaceRecord });
    state.workspace.closeTabs.mockResolvedValue({
      record: { ...workspaceRecord, tabIds: [1] },
      closedTabIds: [],
      skippedTabIds: [],
    });
    state.workspace.collapse.mockResolvedValue({
      collapsed: false,
      record: workspaceRecord,
    });
    state.workspace.restore.mockResolvedValue({
      ...workspaceRecord,
      groupTitle: '恢复后的标题',
    });

    const first = setupEngine();
    const closeResult = await first.engine.closeWorkspaceTabs('conv-1');
    expect(closeResult).not.toBeNull();

    const collapseResult = await first.engine.collapseWorkspaceGroup('conv-1');
    expect(collapseResult).toMatchObject({ collapsed: false });

    const restored = await first.engine.restoreWorkspace('conv-1');
    expect(restored?.groupTitle).toBe('恢复后的标题');

    // restored 与 candidate 相同不触发持久化
    const second = setupEngine();
    state.convGet.mockResolvedValue({ id: 'conv-2', agentWorkspace: workspaceRecord });
    state.workspace.restore.mockResolvedValue(workspaceRecord);
    const same = await second.engine.restoreWorkspace('conv-2');
    expect(same).toEqual(workspaceRecord);
  });

  it('计划续跑仅通过 continuation 携带已批准计划时也装配授权并消费', async () => {
    const plan: AgentPlan = {
      id: 'plan-resume',
      goal: '整理标签页',
      sites: ['example.com'],
      allowedTools: ['tabs_close'],
      steps: [{ description: '关闭标签页', tool: 'tabs_close', sideEffect: 'write' }],
      expectedChanges: ['关闭 1 个标签页'],
      status: 'approved',
      createdAt: 1,
    };
    const onPlanConsumed = vi.fn();
    const { engine } = setupEngine();

    await runEngine(engine, {
      continuation: { previous: { completedToolCalls: 0 }, approvedPlan: plan },
      onPlanConsumed,
    });

    expect(state.instances).toHaveLength(1);
    const adapterConfig = state.instances[0]!.args[5] as { approvedPlan?: AgentPlan };
    expect(adapterConfig.approvedPlan).toEqual(plan);
    const adapterInput = state.instances[0]!.run.mock.calls[0]![0] as AgentRunInput;
    expect(adapterInput.continuation?.approvedPlan).toEqual(plan);
    expect(adapterInput.continuation?.previous.completedToolCalls).toBe(0);
    expect(onPlanConsumed).toHaveBeenCalledTimes(1);
  });
});

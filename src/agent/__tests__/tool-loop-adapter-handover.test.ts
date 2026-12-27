import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ToolLoopAdapter } from '../tool-loop-adapter';
import { DISCOVERY_TOOL_NAME } from '../tool-selection';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';
import {
  HANDOVER_TIMEOUT_MS,
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  type HandoverOutcome,
  type HandoverRequest,
} from '@/shared/types/handover';
import { Guardrail } from '../../guardrail/guardrail';
import type { AgentRunInput } from '@/shared/types/agent';
import type { IToolRegistry, ToolDefinition, ToolResult } from '@/registry/types';
import type { IGuardrail, GuardrailCheck } from '@/shared/types/guardrail';
import type { Conversation, IConversationManager } from '@/shared/types/conversation';
import type { ProviderConfig } from '@/shared/types/llm';

// ==================== Mocks ====================

const mockToolLoopAgentStream = vi.fn();
const mockToolClassifierClassify = vi.hoisted(() => vi.fn());
let capturedToolLoopAgentOptions: Record<string, unknown> | null = null;

vi.mock('ai', async () => {
  const actual = await vi.importActual<typeof import('ai')>('ai');
  return {
    ...actual,
    generateText: vi.fn().mockResolvedValue({ text: '摘要' }),
    ToolLoopAgent: vi.fn().mockImplementation(function (options) {
      capturedToolLoopAgentOptions = options;
      return { stream: mockToolLoopAgentStream };
    }),
  };
});

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: vi.fn().mockReturnValue({
    chatModel: vi.fn().mockReturnValue({}),
  }),
}));

vi.mock('../tool-classifier', () => ({
  ToolClassifier: vi.fn().mockImplementation(function () {
    return { classify: mockToolClassifierClassify, reset: vi.fn() };
  }),
}));

function createMockToolRegistry(tools: ToolDefinition[]): IToolRegistry {
  const map = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    getAllTools: vi.fn().mockReturnValue(tools),
    getTool: vi.fn().mockImplementation((name: string) => map.get(name)),
    register: vi.fn(),
    registerAll: vi.fn(),
    getToolsByCategory: vi.fn().mockReturnValue([]),
    unregisterCategory: vi.fn(),
    get size() {
      return tools.length;
    },
  };
}

function createMockGuardrail(): IGuardrail {
  return {
    check: vi.fn().mockResolvedValue({
      allowed: true,
      riskLevel: 'low',
      requiresPreflight: false,
      reason: '允许执行',
      dataSensitivity: 'low',
    } satisfies GuardrailCheck),
    filterResultForRemote: vi
      .fn()
      .mockImplementation((_tool: { resultSensitivity: string }, result: ToolResult) => result),
  };
}

function createMockConversationManager(): IConversationManager {
  return {
    create: vi.fn(),
    get: vi.fn().mockResolvedValue(undefined as Conversation | undefined),
    list: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    addMessage: vi.fn().mockResolvedValue(undefined),
    addMessages: vi.fn().mockResolvedValue(undefined),
    getRecentMessages: vi.fn().mockResolvedValue([]),
    generateTitle: vi.fn(),
    updateMessagePlan: vi.fn(),
    updateMessageTabClassification: vi.fn(),
    getChatState: vi.fn().mockResolvedValue(undefined),
    saveDraft: vi.fn().mockResolvedValue(true),
    saveReadPosition: vi.fn().mockResolvedValue(true),
    addSiteHint: vi.fn().mockResolvedValue(null),
  };
}

function createMockProviderConfig(): ProviderConfig {
  return {
    id: 'test-provider',
    name: 'Test Provider',
    providerId: 'test',
    endpoint: 'https://api.test.com/v1',
    apiKey: 'test-key',
    isLocal: false,
  };
}

function createMockTool(
  name: string,
  sideEffect: ToolDefinition['sideEffect'] = 'none',
): ToolDefinition {
  return {
    name,
    description: `${name} 工具`,
    category: 'tabs',
    riskLevel: 'low',
    sideEffect,
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: { type: 'object', properties: { tabId: { type: 'number', description: 'ID' } } },
    execute: vi.fn().mockResolvedValue({ success: true, data: { ok: true } } satisfies ToolResult),
  };
}

type ToolMap = Record<
  string,
  { execute: (input: unknown, options: unknown) => Promise<ToolResult> }
>;

function mockDefaultStream(): void {
  mockToolLoopAgentStream.mockResolvedValue({
    stream: (async function* () {})(),
    finalStep: Promise.resolve({ text: '操作完成' }),
    usage: Promise.resolve(undefined),
  });
}

const browserContext = {
  currentWindow: {
    id: 1,
    tabs: [
      {
        id: 5,
        title: '登录页',
        url: 'https://example.com/login',
        active: true,
        pinned: false,
        groupId: -1,
      },
    ],
  },
  allWindows: [],
  tabGroups: [],
  activeTab: { id: 5, title: '登录页', url: 'https://example.com/login', windowId: 1 },
};

const basicInput: AgentRunInput = {
  conversationId: 'conv-1',
  userMessage: '帮我登录',
  providerConfig: createMockProviderConfig(),
  model: 'test-model',
  browserContext,
};

const APPROVED_WRITE_PLAN = {
  id: 'plan-handover',
  goal: '测试',
  sites: [],
  allowedTools: ['bookmark_add'],
  steps: [],
  expectedChanges: [],
  status: 'approved' as const,
  createdAt: 1,
};

describe('ToolLoopAdapter 接管请求', () => {
  let adapter: ToolLoopAdapter;
  let registry: IToolRegistry;
  let guardrail: IGuardrail;
  let conversationManager: IConversationManager;

  beforeEach(() => {
    vi.clearAllMocks();
    capturedToolLoopAgentOptions = null;
    mockToolClassifierClassify.mockResolvedValue(['tabs']);
    mockDefaultStream();
    registry = createMockToolRegistry([
      createMockTool('tab_search'),
      createMockTool('bookmark_add', 'write'),
    ]);
    guardrail = createMockGuardrail();
    conversationManager = createMockConversationManager();
    adapter = new ToolLoopAdapter(
      registry,
      guardrail,
      conversationManager,
      createMockProviderConfig(),
      'test-model',
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function tools(): ToolMap {
    return capturedToolLoopAgentOptions?.['tools'] as ToolMap;
  }

  /** 使用真实 Guardrail 的适配器：验证「接管取消 → 变更工具被拒」的完整闸门。 */
  function createGatedAdapter(): { adapter: ToolLoopAdapter; tools: () => ToolMap } {
    const gatedRegistry = createMockToolRegistry([
      createMockTool('tab_search'),
      createMockTool('bookmark_add', 'write'),
    ]);
    const gatedAdapter = new ToolLoopAdapter(
      gatedRegistry,
      new Guardrail(gatedRegistry),
      conversationManager,
      createMockProviderConfig(),
      'test-model',
    );
    return { adapter: gatedAdapter, tools };
  }

  function activeToolsFromPrepareStep(): Promise<{ activeTools?: string[] }> {
    const prepareStep = capturedToolLoopAgentOptions?.['prepareStep'] as (input: {
      messages: Array<{ role: string; content: string }>;
      stepNumber: number;
      model: unknown;
    }) => Promise<{ activeTools?: string[] }>;
    return prepareStep({
      messages: [{ role: 'user', content: '帮我登录' }],
      stepNumber: 0,
      model: {},
    });
  }

  /** 用一次运行捕获工具表；回调在 run 内注册，所以必须真正跑一轮。 */
  async function runWithHandover(
    handler: (request: HandoverRequest, signal: AbortSignal) => Promise<HandoverOutcome>,
  ): Promise<HandoverRequest[]> {
    const requests: HandoverRequest[] = [];
    await adapter.run({
      ...basicInput,
      callbacks: {
        onRequestHandover: async (request, signal) => {
          requests.push(request);
          return handler(request, signal);
        },
      },
    });
    return requests;
  }

  it('常驻元工具在只读模式下也可用，且不扩大注册表工具集', async () => {
    const readonlyAdapter = new ToolLoopAdapter(
      registry,
      new Guardrail(registry),
      conversationManager,
      createMockProviderConfig(),
      'test-model',
      {
        maxToolRounds: 5,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        readOnlyMode: true,
      },
    );
    await runWithHandoverFor(readonlyAdapter, async () => 'completed');

    expect(Object.keys(tools())).toContain(TASK_REQUEST_HANDOVER_TOOL_NAME);
    const { activeTools } = await activeToolsFromPrepareStep();
    expect(activeTools).toContain(TASK_REQUEST_HANDOVER_TOOL_NAME);
    expect(activeTools).toContain(DISCOVERY_TOOL_NAME);
    expect(activeTools).toContain(TASK_PROPOSE_PLAN_TOOL_NAME);
    // 只读仍过滤写工具
    expect(activeTools).not.toContain('bookmark_add');
  });

  async function runWithHandoverFor(
    target: ToolLoopAdapter,
    handler: (request: HandoverRequest, signal: AbortSignal) => Promise<HandoverOutcome>,
  ): Promise<void> {
    await target.run({
      ...basicInput,
      callbacks: { onRequestHandover: handler },
    });
  }

  it('把模型给的 tabId 解析为运行起点快照中的标签信息', async () => {
    const requests = await runWithHandover(async () => 'completed');

    const result = await tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'login', instructions: '请完成登录', tabId: 5 },
      {},
    );

    expect(result).toEqual({ success: true, data: { status: 'completed' } });
    expect(requests).toEqual([
      {
        reason: 'login',
        instructions: '请完成登录',
        tabId: 5,
        windowId: 1,
        tabTitle: '登录页',
        tabUrl: 'https://example.com/login',
      },
    ]);
  });

  it('未指定 tabId 时落到运行起点绑定的标签页', async () => {
    const requests = await runWithHandover(async () => 'completed');
    await tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'captcha', instructions: '请完成人机验证' },
      {},
    );

    expect(requests[0]).toMatchObject({ tabId: 5, tabTitle: '登录页' });
  });

  it('显式 tabId 指向非活动标签时带上窗口与标题信息', async () => {
    const requests: HandoverRequest[] = [];
    await adapter.run({
      ...basicInput,
      browserContext: {
        currentWindow: {
          id: 3,
          tabs: [
            {
              id: 6,
              title: '后台表单',
              url: 'https://example.com/form',
              active: false,
              pinned: false,
              groupId: -1,
            },
          ],
        },
        allWindows: [],
        tabGroups: [],
        activeTab: { id: 5, title: '登录页', url: 'https://example.com/login', windowId: 3 },
      },
      callbacks: {
        onRequestHandover: async (request) => {
          requests.push(request);
          return 'completed';
        },
      },
    });

    await tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'consent', instructions: '请在表单页确认授权', tabId: 6 },
      {},
    );

    expect(requests[0]).toMatchObject({
      tabId: 6,
      windowId: 3,
      tabTitle: '后台表单',
      tabUrl: 'https://example.com/form',
    });
  });

  it('显式 tabId 不在运行快照时只回传 tabId', async () => {
    const requests = await runWithHandover(async () => 'completed');
    await tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'login', instructions: '请完成登录', tabId: 999 },
      {},
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      reason: 'login',
      instructions: '请完成登录',
      tabId: 999,
    });
  });

  it('没有目标标签信息时不回传任何 tab 字段', async () => {
    const requests: HandoverRequest[] = [];
    const noTabAdapter = new ToolLoopAdapter(
      registry,
      guardrail,
      conversationManager,
      createMockProviderConfig(),
      'test-model',
    );
    await noTabAdapter.run({
      ...basicInput,
      browserContext: { currentWindow: { tabs: [] }, allWindows: [], tabGroups: [] },
      callbacks: {
        onRequestHandover: async (request) => {
          requests.push(request);
          return 'completed';
        },
      },
    });

    await tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'other', instructions: '请手动完成' },
      {},
    );

    expect(requests[0]).toEqual({ reason: 'other', instructions: '请手动完成' });
  });

  it('用户完成后只返回 completed，不产生任何批准状态', async () => {
    await runWithHandover(async () => 'completed');

    await tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'login', instructions: '请完成登录' },
      {},
    );

    // 后续写工具仍按 Guardrail 正常审批（接管不是批准）
    await tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    expect(guardrail.check).toHaveBeenLastCalledWith(
      'bookmark_add',
      { tabId: 5 },
      expect.not.objectContaining({ handoverCancelled: true }),
    );
  });

  it('接管取消状态只影响当前运行，不泄漏到下一轮运行', async () => {
    const gated = createGatedAdapter();
    await runWithHandoverFor(gated.adapter, async () => 'cancelled');
    gated.adapter.setApprovedPlan(APPROVED_WRITE_PLAN);
    await gated
      .tools()
      [TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute({ reason: '2fa', instructions: '请完成验证' }, {});
    const blocked = await gated.tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    expect(blocked.success).toBe(false);

    await runWithHandoverFor(gated.adapter, async () => 'completed');
    gated.adapter.setApprovedPlan(APPROVED_WRITE_PLAN);
    const allowed = await gated.tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    expect(allowed.success).toBe(true);
  });

  it('用户取消后返回结构化失败，并拒绝后续变更类工具', async () => {
    const gated = createGatedAdapter();
    await runWithHandoverFor(gated.adapter, async () => 'cancelled');
    gated.adapter.setApprovedPlan(APPROVED_WRITE_PLAN);

    const result = await gated
      .tools()
      [TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
        { reason: '2fa', instructions: '请完成双因素验证' },
        {},
      );
    expect(result.data).toEqual({ status: 'failed', reason: 'cancelled' });

    const write = await gated.tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    expect(write.success).toBe(false);
    expect(write.error).toContain('接管');

    // 只读工具仍可继续，让模型收尾
    const read = await gated.tools()['tab_search']!.execute({}, {});
    expect(read.success).toBe(true);
  });

  it('10 分钟超时同样返回结构化失败，并关闭变更类工具', async () => {
    vi.useFakeTimers();
    const gated = createGatedAdapter();
    await runWithHandoverFor(gated.adapter, () => new Promise<HandoverOutcome>(() => {}));
    gated.adapter.setApprovedPlan(APPROVED_WRITE_PLAN);

    const pending = gated
      .tools()
      [TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
        { reason: 'payment', instructions: '请确认支付' },
        {},
      );
    await vi.advanceTimersByTimeAsync(HANDOVER_TIMEOUT_MS);
    const result = await pending;

    expect(result.data).toEqual({ status: 'failed', reason: 'timeout' });
    const write = await gated.tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    expect(write.success).toBe(false);
    expect(write.error).toContain('接管');
  });

  it('新一轮运行重置接管失败闸门', async () => {
    const gated = createGatedAdapter();
    await runWithHandoverFor(gated.adapter, async () => 'cancelled');
    gated.adapter.setApprovedPlan(APPROVED_WRITE_PLAN);
    await gated
      .tools()
      [TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
        { reason: 'login', instructions: '请完成登录' },
        {},
      );

    mockDefaultStream();
    await runWithHandoverFor(gated.adapter, async () => 'completed');
    gated.adapter.setApprovedPlan(APPROVED_WRITE_PLAN);

    const write = await gated.tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    expect(write.success).toBe(true);
  });

  it('常驻元工具不经过风险审批；注册表工具仍进入 Guardrail', async () => {
    await runWithHandover(async () => 'completed');
    const approval = capturedToolLoopAgentOptions?.['toolApproval'] as (opts: {
      toolCall: { toolName: string; input: Record<string, unknown> };
    }) => Promise<{ type: string; reason?: string }>;

    await expect(
      approval({ toolCall: { toolName: TASK_REQUEST_HANDOVER_TOOL_NAME, input: {} } }),
    ).resolves.toEqual({ type: 'approved' });
    await expect(
      approval({ toolCall: { toolName: TASK_PROPOSE_PLAN_TOOL_NAME, input: {} } }),
    ).resolves.toEqual({ type: 'approved' });

    guardrail.check = vi.fn().mockResolvedValue({
      allowed: false,
      riskLevel: 'low',
      requiresPreflight: false,
      reason: '被拒绝',
      dataSensitivity: 'low',
    } satisfies GuardrailCheck);
    await expect(approval({ toolCall: { toolName: 'bookmark_add', input: {} } })).resolves.toEqual({
      type: 'denied',
      reason: '被拒绝',
    });
  });

  it('接管工具在工具表中存在且名称固定', async () => {
    await runWithHandover(async () => 'completed');
    expect(Object.keys(tools())).toContain(TASK_REQUEST_HANDOVER_TOOL_NAME);
  });

  it('运行中途 abort 会让接管等待以 AbortError 结束', async () => {
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockToolLoopAgentStream.mockImplementationOnce(async () => ({
      stream: (async function* () {
        started();
        await new Promise<void>(() => {});
      })(),
      finalStep: new Promise(() => {}),
      usage: Promise.resolve(undefined),
    }));

    const runPromise = adapter.run({
      ...basicInput,
      callbacks: { onRequestHandover: () => new Promise<HandoverOutcome>(() => {}) },
    });
    await startedPromise;

    const pending = tools()[TASK_REQUEST_HANDOVER_TOOL_NAME]!.execute(
      { reason: 'login', instructions: '请完成登录' },
      {},
    );
    adapter.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    // 模拟流不会自行结束；这里只验证接管中断语义
    void runPromise;
  });

  it('空闲时 abort 不抛错', () => {
    expect(() => adapter.abort()).not.toThrow();
  });

  it('清空已批准计划会移除运行级授权', async () => {
    await runWithHandover(async () => 'completed');
    adapter.setApprovedPlan(APPROVED_WRITE_PLAN);
    await tools()['bookmark_add']!.execute({ tabId: 5 }, {});
    adapter.setApprovedPlan(null);
    await tools()['bookmark_add']!.execute({ tabId: 5 }, {});

    expect(guardrail.check).toHaveBeenLastCalledWith(
      'bookmark_add',
      { tabId: 5 },
      expect.objectContaining({ approvedPlan: null }),
    );
  });
});

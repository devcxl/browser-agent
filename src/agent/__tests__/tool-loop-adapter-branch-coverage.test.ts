import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ToolLoopAdapter } from '../tool-loop-adapter';
import type { AgentConfig, AgentRunInput } from '@/shared/types/agent';
import type { IToolRegistry, ToolDefinition, ToolResult } from '@/registry/types';
import type { IGuardrail, GuardrailCheck } from '@/shared/types/guardrail';
import type {
  Conversation,
  IConversationManager,
  StoredMessage,
} from '@/shared/types/conversation';
import type { ProviderConfig } from '@/shared/types/llm';
import type { SitePolicy } from '@/shared/types/site-policy';
import type { Skill } from '@/shared/types/skill';
import type { HandoverRequest } from '@/shared/types/handover';
import type { LowSensitivityContext } from '@/shared/types/browser';
import {
  buildPermissionFingerprint,
  createExpectedNavigation,
  isProviderModelValid,
} from '@/shared/run-continuity';

const mockState = vi.hoisted(() => ({
  stream: vi.fn(),
  generateText: vi.fn(),
  classify: vi.fn(),
  captured: null as Record<string, unknown> | null,
}));

vi.mock('ai', async () => {
  const actual = await vi.importActual<typeof import('ai')>('ai');
  class MockToolLoopAgent {
    constructor(options: Record<string, unknown>) {
      mockState.captured = options;
    }
    stream(options: unknown) {
      return mockState.stream(options);
    }
  }
  return {
    ...actual,
    generateText: mockState.generateText,
    ToolLoopAgent: MockToolLoopAgent,
  };
});

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: vi.fn().mockReturnValue({
    chatModel: vi.fn().mockReturnValue({}),
  }),
}));

vi.mock('../tool-classifier', () => ({
  ToolClassifier: class {
    classify(...args: unknown[]) {
      return mockState.classify(...args);
    }
    reset() {}
  },
}));

function createMockToolRegistry(
  tools: ToolDefinition[],
  options: { setTool?: boolean; removeTool?: boolean; initial?: ToolDefinition[] } = {},
): IToolRegistry {
  const map = new Map(tools.map((tool) => [tool.name, tool]));
  for (const tool of options.initial ?? []) map.set(tool.name, tool);
  const registry: Record<string, unknown> = {
    getAllTools: vi.fn().mockImplementation(() => Array.from(map.values())),
    getTool: vi.fn().mockImplementation((name: string) => map.get(name)),
    register: vi.fn().mockImplementation((tool: ToolDefinition) => {
      map.set(tool.name, tool);
    }),
    registerAll: vi.fn().mockImplementation((list: ToolDefinition[]) => {
      for (const tool of list) map.set(tool.name, tool);
    }),
    getToolsByCategory: vi.fn().mockReturnValue([]),
    unregisterCategory: vi.fn(),
    get size() {
      return map.size;
    },
  };
  if (options.setTool !== false) {
    registry.setTool = vi.fn().mockImplementation((tool: ToolDefinition) => {
      map.set(tool.name, tool);
    });
  }
  if (options.removeTool !== false) {
    registry.removeTool = vi.fn().mockImplementation((name: string) => {
      map.delete(name);
    });
  }
  return registry as unknown as IToolRegistry;
}

function createMockGuardrail(allowed = true): IGuardrail & { check: ReturnType<typeof vi.fn> } {
  return {
    check: vi.fn().mockResolvedValue({
      allowed,
      riskLevel: 'low',
      requiresPreflight: false,
      reason: allowed ? '允许执行' : '被拒绝',
      dataSensitivity: 'low',
    } satisfies GuardrailCheck),
    filterResultForRemote: vi
      .fn()
      .mockImplementation((_tool: { resultSensitivity: string }, result: ToolResult) => result),
  };
}

function createMockConversationManager(): IConversationManager {
  const storedMessages: StoredMessage[] = [];
  return {
    create: vi.fn(),
    get: vi.fn().mockResolvedValue(undefined),
    list: vi.fn(),
    update: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn(),
    addMessage: vi.fn().mockImplementation((_convId: string, msg: StoredMessage) => {
      storedMessages.push(msg);
    }),
    addMessages: vi.fn().mockImplementation((_convId: string, messages: StoredMessage[]) => {
      storedMessages.push(...messages);
    }),
    getRecentMessages: vi.fn().mockImplementation(() => Promise.resolve([...storedMessages])),
    generateTitle: vi.fn(),
    updateMessagePlan: vi.fn(),
    updateMessageTabClassification: vi.fn(),
    getChatState: vi.fn().mockResolvedValue(undefined),
    saveDraft: vi.fn().mockResolvedValue(true),
    saveReadPosition: vi.fn().mockResolvedValue(true),
    addSiteHint: vi.fn().mockResolvedValue(null),
  };
}

const PROVIDER: ProviderConfig = {
  id: 'test-provider',
  name: 'Test Provider',
  providerId: 'test',
  endpoint: 'https://api.test.com/v1',
  apiKey: 'test-key',
  isLocal: false,
};

function createMockTool(
  name: string,
  options: {
    category?: ToolDefinition['category'];
    sideEffect?: ToolDefinition['sideEffect'];
    siteScoped?: boolean;
    executeResult?: ToolResult;
    schema?: ToolDefinition['schema'];
  } = {},
): ToolDefinition {
  const {
    category = 'tabs',
    sideEffect = 'none',
    siteScoped = false,
    executeResult = { success: true, data: { ok: true } },
    schema = {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ID' },
        tabId: { type: 'number' },
        tabIds: { type: 'array' },
        url: { type: 'string' },
        ref: { type: 'string' },
      },
    },
  } = options;
  return {
    name,
    description: `${name} 工具`,
    category,
    riskLevel: 'low',
    sideEffect,
    siteScoped,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema,
    execute: vi.fn().mockImplementation(async (input: unknown) => {
      const override = (input as { __result?: ToolResult } | undefined)?.__result;
      return override ?? executeResult;
    }),
  };
}

function mockSuccessStream(finalStep: Record<string, unknown> = {}) {
  mockState.stream.mockResolvedValue({
    stream: (async function* () {})(),
    finalStep: Promise.resolve({
      text: '操作完成',
      usage: { inputTokens: 100, outputTokens: 50 },
      ...finalStep,
    }),
    usage: Promise.resolve({ inputTokens: 100, outputTokens: 50 }),
  });
}

const basicInput: AgentRunInput = {
  conversationId: 'conv-1',
  userMessage: 'Hello',
  providerConfig: PROVIDER,
  model: 'test-model',
  browserContext: { currentWindow: { tabs: [] }, allWindows: [], tabGroups: [] },
};

type ToolMap = Record<
  string,
  { execute: (input: unknown, options?: unknown) => Promise<ToolResult> }
>;

function capturedTools(): ToolMap {
  return (mockState.captured?.['tools'] ?? {}) as ToolMap;
}

function capturedPrepareStep() {
  return mockState.captured?.['prepareStep'] as (args: {
    messages: Array<{ role: string; content: string }>;
    stepNumber: number;
    model: unknown;
  }) => Promise<{ activeTools?: string[]; messages?: unknown[] }>;
}

function makeAdapter(
  options: {
    tools?: ToolDefinition[];
    registry?: IToolRegistry;
    guardrail?: IGuardrail;
    manager?: IConversationManager;
    config?: AgentConfig;
    providerConfig?: ProviderConfig;
    onRequestApproval?: import('../tool-loop-types').OnRequestApproval;
    jevSettings?: import('@/shared/types/storage').JevSettings;
    loadSitePolicy?: () => Promise<SitePolicy>;
    pageTargetRuntime?: import('../page-target-guard').PageTargetRuntime;
    skillStore?: import('@/tools/skill-tool').SkillToolStore;
    rpc?: import('@/shared/types').IJsonRpcClient;
    loadJevSettings?: () => Promise<import('@/shared/types/storage').JevSettings>;
  } = {},
) {
  const registry =
    options.registry ??
    createMockToolRegistry(
      options.tools ?? [
        createMockTool('tabs_query'),
        createMockTool('tabs_remove', { sideEffect: 'write' }),
      ],
    );
  const guardrail = options.guardrail ?? createMockGuardrail();
  const manager = options.manager ?? createMockConversationManager();
  const providerConfig = options.providerConfig ?? PROVIDER;
  const adapter = new ToolLoopAdapter(
    registry,
    guardrail,
    manager,
    providerConfig,
    'test-model',
    options.config ?? {
      maxToolRounds: 99,
      contextWindowTokens: 128000,
      tokenBudgetMargin: 4096,
    },
    options.onRequestApproval,
    options.jevSettings ?? { enabled: false, apiKey: '' },
    options.loadSitePolicy,
    options.pageTargetRuntime,
    options.skillStore,
    options.rpc,
    options.loadJevSettings,
  );
  return { adapter, registry, guardrail, manager, providerConfig };
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1',
    title: 'test',
    titleGenerated: true,
    createdAt: 1,
    updatedAt: 1,
    messages: [],
    sensitiveDataGrants: {},
    ...overrides,
  };
}

function makeLongConversation(): Conversation {
  return makeConversation({
    messages: Array.from({ length: 16 }, (_, index) => [
      {
        id: `user-${index}`,
        role: 'user' as const,
        content: `请求-${index}-${'x'.repeat(1_500)}`,
      },
      {
        id: `assistant-${index}`,
        role: 'assistant' as const,
        content: `回答-${index}-${'y'.repeat(1_500)}`,
      },
    ]).flat(),
  });
}

const PAGE_TARGET = {
  windowId: 1,
  tabId: 7,
  url: 'https://a.test/page',
  title: 'A',
  boundAt: 1,
};

const ALLOW_POLICY: SitePolicy = {
  version: 1,
  sites: {
    'a.test': { read: 'allow', act: 'ask', updatedAt: 1 },
    'b.test': { read: 'allow', act: 'ask', updatedAt: 1 },
    'c.test': { read: 'allow', act: 'ask', updatedAt: 1 },
  },
};

function ctxTab(
  id: number,
  url: string,
  title = '',
): LowSensitivityContext['currentWindow']['tabs'][number] {
  return { id, title, url, active: false, pinned: false, groupId: -1 };
}

function ctxActive(
  id: number,
  url: string,
  title = '',
): NonNullable<LowSensitivityContext['activeTab']> {
  return { id, title, url, windowId: 1 };
}

describe('ToolLoopAdapter 分支覆盖（批次 A）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.captured = null;
    mockState.classify.mockResolvedValue(['tabs', 'page']);
    mockState.generateText.mockResolvedValue({ text: '压缩摘要' });
    mockSuccessStream();
  });

  it('页面与站点解析：显式目标标题、选中标签、多目标与来源分支', async () => {
    const tools = [
      createMockTool('page_read', { category: 'page', siteScoped: true }),
      createMockTool('page_read_many', { category: 'page', siteScoped: true }),
      createMockTool('tabs_meta', { category: 'tabs', siteScoped: true }),
      createMockTool('plain', { category: 'tabs', siteScoped: false }),
    ];
    const { adapter } = makeAdapter({ tools });
    await adapter.run({
      ...basicInput,
      pageTarget: PAGE_TARGET,
      selectedTabs: [{ tabId: 8, url: 'https://b.test/' }],
      browserContext: {
        currentWindow: {
          id: 1,
          tabs: [ctxTab(7, 'https://a.test/page', 'A'), ctxTab(8, 'https://b.test/', 'B')],
        },
        allWindows: [],
        tabGroups: [],
        activeTab: ctxActive(9, 'https://active.test/', 'Active'),
      },
    });

    const map = capturedTools();
    const single = await map.page_read!.execute({ tabId: 7 });
    expect(single.success).toBe(true);
    const selected = await map.page_read!.execute({ tabId: 8 });
    expect(selected.success).toBe(true);
    const directUrl = await map.page_read!.execute({ url: 'https://direct.test/' });
    expect(directUrl.success).toBe(true);
    const many = await map.page_read_many!.execute({ tabIds: [7, 8, 999, 'bad', NaN] });
    expect(many.success).toBe(true);
    // bound tab 命中上下文标签
    await map.tabs_meta!.execute({});
    await map.tabs_meta!.execute({ tabId: 8 });
    await map.tabs_meta!.execute({ tabIds: [7, 999] });
    await map.plain!.execute({ id: 'x' });
  });

  it('无上下文与绑定标签缺失时站点解析回退分支', async () => {
    const tools = [
      createMockTool('tabs_meta', { category: 'tabs', siteScoped: true }),
      createMockTool('page_read', { category: 'page', siteScoped: true }),
    ];
    const { adapter } = makeAdapter({ tools });
    await adapter.run({
      ...basicInput,
      pageTarget: { ...PAGE_TARGET, tabId: 99 },
      browserContext: {
        currentWindow: { id: 1, tabs: [ctxTab(7, 'https://a.test/page')] },
        allWindows: [],
        tabGroups: [],
        activeTab: ctxActive(5, 'https://active.test/'),
      },
    });
    const map = capturedTools();
    // boundTabId=99 不在上下文：回退 activeTab
    await map.tabs_meta!.execute({});
    // page 工具显式 tabId 不在可证明目标中
    await map.page_read!.execute({ tabId: 99 });

    // browserContext 缺失时 resolveTabForTool 直接返回 undefined
    const { adapter: noContextAdapter } = makeAdapter({ tools });
    await noContextAdapter.run({
      ...basicInput,
      browserContext: undefined as unknown as AgentRunInput['browserContext'],
    });
    await capturedTools().tabs_meta!.execute({});
    await capturedTools().tabs_meta!.execute({ tabIds: [7] });
  });

  it('tab_open / tab_navigate / page_navigate / page_history 记录预期导航分支', async () => {
    const tools = [
      createMockTool('tab_open', { sideEffect: 'navigation' }),
      createMockTool('tab_navigate', { sideEffect: 'navigation' }),
      createMockTool('page_navigate', { category: 'page', sideEffect: 'navigation' }),
      createMockTool('page_history', { category: 'page', sideEffect: 'navigation' }),
    ];
    const baseInput = {
      ...basicInput,
      pageTarget: PAGE_TARGET,
      selectedTabs: [{ tabId: 8, url: 'https://b.test/' }],
      browserContext: {
        currentWindow: { id: 1, tabs: [ctxTab(7, 'https://a.test/page')] },
        allWindows: [],
        tabGroups: [],
        activeTab: ctxActive(7, 'https://a.test/page'),
      },
    } as AgentRunInput;
    async function runOne(
      toolName: string,
      params: Record<string, unknown>,
      input: Partial<AgentRunInput> = {},
    ) {
      const { adapter } = makeAdapter({ tools });
      await adapter.run({ ...baseInput, ...input });
      return capturedTools()[toolName]!.execute(params);
    }

    // tab_open：结果 url 存在 / 缺 url 回退 params.url / 都缺
    await runOne('tab_open', {
      url: 'https://open.test/',
      __result: { success: true, data: { id: 11, url: 'https://open.test/' } },
    });
    await runOne('tab_open', {
      url: 'https://open2.test/',
      __result: { success: true, data: { id: 12 } },
    });
    await runOne('tab_open', { __result: { success: true, data: { id: 13 } } });

    // tab_navigate：selected 无 windowId 时使用结果 windowId
    await runOne('tab_navigate', {
      tabId: 8,
      url: 'https://c.test/x',
      __result: { success: true, data: { id: 8, windowId: 5 } },
    });
    // tab_navigate：结果缺窗口、选中标签缺窗口、无 pageTarget/currentWindow.id → 放弃记录
    await runOne(
      'tab_navigate',
      { tabId: 8, url: 'https://b.test/x', __result: { success: true, data: { id: 8 } } },
      {
        pageTarget: undefined,
        selectedTabs: [{ tabId: 8, url: 'https://a.test/' }],
        browserContext: { currentWindow: { tabs: [] }, allWindows: [], tabGroups: [] },
      },
    );
    // tab_navigate：params.url 非字符串回退空串
    await runOne('tab_navigate', { tabId: 7, __result: { success: true, data: { id: 7 } } });
    // page_navigate：缺 url 回退空串
    await runOne('page_navigate', {
      tabId: 7,
      __result: { success: true, data: { tabId: 7, url: 'https://b.test/' } },
    });
    // page_history：结果与目标都无 url
    await runOne(
      'page_history',
      { tabId: 8, __result: { success: true, data: { tabId: 8 } } },
      {
        pageTarget: undefined,
        selectedTabs: [{ tabId: 8 }],
        browserContext: { currentWindow: { tabs: [] }, allWindows: [], tabGroups: [] },
      },
    );
  });

  it('运行摘要目标解析覆盖 source/params/activeTab/窗口标签各分支', async () => {
    const tools = [
      createMockTool('tabs_query'),
      createMockTool('tabs_close', { sideEffect: 'write' }),
    ];
    const { adapter } = makeAdapter({ tools });
    mockState.stream.mockImplementationOnce(
      async (streamOptions: { onStepFinish: (step: unknown) => void }) => {
        streamOptions.onStepFinish({
          toolCalls: [
            { toolCallId: 'call-1', toolName: 'tabs_query', input: { tabId: 9 } },
            { toolCallId: 'call-2', toolName: 'tabs_query', input: { tabId: 10 } },
            {
              toolCallId: 'call-3',
              toolName: 'tabs_query',
              input: { tabId: 11 },
            },
            { toolCallId: 'call-4', toolName: 'tabs_query', input: {} },
            { toolCallId: 'call-5', toolName: 'tabs_query', input: {} },
          ],
          toolResults: [
            { toolCallId: 'call-1', output: { success: true, data: {} } },
            { toolCallId: 'call-2', output: { success: true, data: {} } },
            {
              toolCallId: 'call-3',
              output: {
                success: true,
                data: {},
                source: { url: 'https://source.test/', tabId: 11, fetchedAt: 1 },
              },
            },
            {
              toolCallId: 'call-4',
              output: {
                success: true,
                data: {},
                source: { title: 'SourceTitle', url: '', fetchedAt: 1 },
              },
            },
            { toolCallId: 'call-5', output: { success: true, data: {} } },
          ],
        });
        return {
          stream: (async function* () {})(),
          finalStep: Promise.resolve({
            text: '完成',
            usage: { inputTokens: 10, outputTokens: 5 },
          }),
          usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
        };
      },
    );
    await adapter.run({
      ...basicInput,
      browserContext: {
        currentWindow: {
          id: 1,
          tabs: [
            ctxTab(10, 'https://window.test/', 'WindowTab'),
            ctxTab(11, 'https://window11.test/'),
          ],
        },
        allWindows: [],
        tabGroups: [],
        activeTab: ctxActive(9, 'https://active.test/', 'Active'),
      },
    });
    expect(mockState.stream).toHaveBeenCalledTimes(1);
  });

  it('运行摘要时间线缺 toolCallId 与摘要目标缺失分支', async () => {
    const tools = [createMockTool('tabs_query')];
    const { adapter } = makeAdapter({ tools });
    mockState.stream.mockImplementationOnce(
      async (streamOptions: { onStepFinish: (step: unknown) => void }) => {
        streamOptions.onStepFinish({
          toolCalls: [{ toolCallId: undefined, toolName: 'tabs_query', input: {} }],
          toolResults: [{ toolCallId: undefined, output: { success: true, data: {} } }],
        });
        return {
          stream: (async function* () {})(),
          finalStep: Promise.resolve({
            text: '完成',
            usage: { inputTokens: 1, outputTokens: 1 },
          }),
          usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
        };
      },
    );
    const result = await adapter.run(basicInput);
    expect(result.runSummary?.toolCalls).toBe(1);
  });

  it('stream 非 error part、非 Error error part、停止提示与 usage 缺省字段', async () => {
    const config: AgentConfig = {
      maxToolRounds: 99,
      contextWindowTokens: 128000,
      tokenBudgetMargin: 4096,
      maxRunDurationMs: 0,
    };
    const { adapter } = makeAdapter({ config });
    const chunks: string[] = [];
    mockState.stream.mockImplementationOnce(async () => {
      const stopWhen = mockState.captured?.['stopWhen'] as Array<
        (input: { steps: unknown[] }) => boolean
      >;
      expect(stopWhen.some((condition) => condition({ steps: [] }))).toBe(true);
      return {
        stream: (async function* () {
          yield { type: 'start' };
          yield { type: 'text-delta', text: '已有文本' };
        })(),
        finalStep: Promise.resolve({ text: '', usage: {} }),
        usage: Promise.resolve(undefined),
      };
    });
    const result = await adapter.run({
      ...basicInput,
      callbacks: { onStreamChunk: (chunk) => chunks.push(chunk) },
    });
    expect(result.stopReason).toBe('interrupted');
    expect(result.tokenUsage).toEqual({ prompt: 0, completion: 0 });
    expect(chunks.some((chunk) => chunk.includes('\n\n'))).toBe(true);

    const { adapter: errorAdapter } = makeAdapter();
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {
        yield { type: 'error', error: 'plain error' };
      })(),
      finalStep: Promise.resolve({ text: 'never' }),
      usage: Promise.resolve(undefined),
    });
    await expect(errorAdapter.run(basicInput)).rejects.toThrow('plain error');
  });

  it('onStepFinish 缺省字段分支', async () => {
    const { adapter } = makeAdapter();
    mockState.stream.mockImplementationOnce(
      async (streamOptions: { onStepFinish: (step: unknown) => void }) => {
        streamOptions.onStepFinish({});
        return {
          stream: (async function* () {})(),
          finalStep: Promise.resolve({ text: '完成', usage: { inputTokens: 1, outputTokens: 1 } }),
          usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
        };
      },
    );
    const result = await adapter.run(basicInput);
    expect(result.finalMessage).toBe('完成');
  });

  it('只读续跑 prepareStep 在 activeTools 存在时按只读工具集二次过滤', async () => {
    const tools = [
      createMockTool('tabs_query'),
      createMockTool('tabs_remove', { sideEffect: 'write' }),
    ];
    const { adapter } = makeAdapter({ tools });
    await adapter.run({
      ...basicInput,
      continuation: { previous: { completedToolCalls: 1 } },
    });
    const agentTools = capturedTools();
    expect(agentTools.tabs_remove).toBeUndefined();
    expect(agentTools.tabs_query).toBeDefined();
    const prepared = await capturedPrepareStep()({
      messages: [{ role: 'user', content: '继续' }],
      stepNumber: 0,
      model: {},
    });
    expect(prepared.activeTools).toContain('tabs_query');
    expect(prepared.activeTools).not.toContain('tabs_remove');
  });

  it('数据外发：YOLO 直接放行与缺少授权回调时拒绝', async () => {
    const sensitiveConversation = makeConversation({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'page_read', params: {} }],
        },
        {
          id: 't1',
          role: 'tool',
          toolCallId: 'c1',
          content: JSON.stringify({ success: true, data: { text: 'secret' } }),
          sensitivity: 'sensitive',
        },
      ],
    });
    const yoloManager = createMockConversationManager();
    vi.mocked(yoloManager.get).mockResolvedValue(sensitiveConversation);
    const { adapter: yoloAdapter } = makeAdapter({
      manager: yoloManager,
      config: {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        yoloMode: true,
      },
    });
    const onRequestDataGrant = vi.fn().mockResolvedValue('deny');
    await yoloAdapter.run({ ...basicInput, callbacks: { onRequestDataGrant } });
    expect(onRequestDataGrant).not.toHaveBeenCalled();

    const manager = createMockConversationManager();
    vi.mocked(manager.get).mockResolvedValue(sensitiveConversation);
    const { adapter: noCallbackAdapter } = makeAdapter({ manager });
    await expect(noCallbackAdapter.run(basicInput)).rejects.toThrow(
      '敏感数据需会话授权才能发送给远程 Provider',
    );
  });

  it('摘要缺省 summaryUpToIndex 时按 0 提取保留技能', async () => {
    const manager = createMockConversationManager();
    vi.mocked(manager.get).mockResolvedValue(
      makeConversation({
        summary: '已有摘要',
        summarySensitivity: 'low',
        messages: [
          {
            id: 'u1',
            role: 'user',
            content: '激活技能',
          },
        ],
      }),
    );
    const { adapter } = makeAdapter({ manager });
    const result = await adapter.run(basicInput);
    expect(result.finalMessage).toBe('操作完成');
  });

  it('并发压缩命中 pending；只读续跑压缩与 cutoff=null 与摘要非 Error 失败', async () => {
    const longConv = makeLongConversation();
    const managerA = createMockConversationManager();
    const managerB = createMockConversationManager();
    vi.mocked(managerA.get).mockResolvedValue(longConv);
    vi.mocked(managerB.get).mockResolvedValue(longConv);
    let releaseSummary: (value: { text: string }) => void = () => {};
    const pendingSummary = new Promise<{ text: string }>((resolve) => {
      releaseSummary = resolve;
    });
    mockState.generateText.mockReturnValueOnce(pendingSummary);
    const config: AgentConfig = {
      maxToolRounds: 99,
      contextWindowTokens: 10_000,
      tokenBudgetMargin: 100,
    };
    const { adapter: adapterA } = makeAdapter({ manager: managerA, config });
    const { adapter: adapterB } = makeAdapter({ manager: managerB, config });
    const runA = adapterA.run(basicInput);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const runB = adapterB.run(basicInput);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockState.generateText).toHaveBeenCalledTimes(1);
    releaseSummary({ text: '摘要' });
    await Promise.all([runA, runB]);

    // 只读续跑 + readOnlyMode 的压缩固定消息分支
    const managerC = createMockConversationManager();
    vi.mocked(managerC.get).mockResolvedValue(makeLongConversation());
    const { adapter: adapterC } = makeAdapter({
      manager: managerC,
      config: { ...config, readOnlyMode: true },
    });
    await adapterC.run({
      ...basicInput,
      continuation: { previous: { completedToolCalls: 0 } },
    });
    expect(mockState.generateText).toHaveBeenCalled();

    // 触发压缩但历史为空，selectSummaryCutoff 返回 null
    const emptyManager = createMockConversationManager();
    vi.mocked(emptyManager.get).mockResolvedValue(makeConversation({ messages: [] }));
    const { adapter: cutoffAdapter } = makeAdapter({ manager: emptyManager, config });
    const before = mockState.generateText.mock.calls.length;
    await cutoffAdapter.run({ ...basicInput, userMessage: 'x'.repeat(50_000) });
    expect(mockState.generateText.mock.calls.length).toBe(before);

    // generateText 抛出非 Error
    const failManager = createMockConversationManager();
    vi.mocked(failManager.get).mockResolvedValue(makeLongConversation());
    mockState.generateText.mockRejectedValueOnce('string failure');
    const { adapter: failAdapter } = makeAdapter({ manager: failManager, config });
    const failed = await failAdapter.run(basicInput);
    expect(failed.finalMessage).toBe('操作完成');
  });

  it('Jev 配置为空、tab_classify 注册回退与技能工具注册分支', async () => {
    // loadJevSettings 返回空值不覆盖旧配置
    const { adapter: jevAdapter } = makeAdapter({
      loadJevSettings: async () =>
        undefined as unknown as import('@/shared/types/storage').JevSettings,
    });
    await jevAdapter.run(basicInput);

    // 注册表无 setTool：先 register tab_classify，再在已有工具时跳过 register
    const registryNoSet = createMockToolRegistry([createMockTool('tabs_query')], {
      setTool: false,
    });
    const rpc = {
      request: vi.fn(),
      notify: vi.fn(),
    } as unknown as import('@/shared/types').IJsonRpcClient;
    const { adapter: classifyAdapter } = makeAdapter({
      registry: registryNoSet,
      rpc,
      jevSettings: { enabled: true, apiKey: 'key' },
    });
    await classifyAdapter.run(basicInput);
    await classifyAdapter.run(basicInput);
    expect(vi.mocked(registryNoSet.register)).toHaveBeenCalled();

    // 技能存储：已有 skill_run 时跳过 register；无 removeTool 时禁用技能不调用 removeTool
    const skillRunExisting = createMockTool('skill_run');
    const codeRunExisting = createMockTool('code_run');
    const registryNoSetNoRemove = createMockToolRegistry([createMockTool('tabs_query')], {
      setTool: false,
      removeTool: false,
      initial: [skillRunExisting, codeRunExisting],
    });
    const skillStore = {
      getEnabled: vi.fn().mockResolvedValue([]),
    } as unknown as import('@/tools/skill-tool').SkillToolStore;
    const { adapter: skillAdapter } = makeAdapter({
      registry: registryNoSetNoRemove,
      skillStore,
    });
    await skillAdapter.run(basicInput);
    expect(vi.mocked(registryNoSetNoRemove.register)).not.toHaveBeenCalled();

    // 已有 skill 工具时 setTool 缺失走 else-if 跳过注册
    const skillExisting = createMockTool('skill');
    const registryNoSet2 = createMockToolRegistry([createMockTool('tabs_query')], {
      setTool: false,
      initial: [skillRunExisting, skillExisting, codeRunExisting],
    });
    const skillStore2 = {
      getEnabled: vi.fn().mockResolvedValue([
        {
          id: 's1',
          name: 'demo',
          description: 'demo',
          prompt: 'demo',
          enabled: true,
          source: 'builtin:test',
          createdAt: 1,
          updatedAt: 1,
        } as Skill,
      ]),
    } as unknown as import('@/tools/skill-tool').SkillToolStore;
    const { adapter: skillAdapter2 } = makeAdapter({
      registry: registryNoSet2,
      skillStore: skillStore2,
    });
    await skillAdapter2.run(basicInput);
    expect(vi.mocked(registryNoSet2.register)).not.toHaveBeenCalled();
  });

  it('运行起点批准计划与接管目标缺省字段分支', async () => {
    const approvedPlan = {
      id: 'plan-1',
      goal: '整理',
      sites: [],
      allowedTools: ['tabs_query'],
      steps: [],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };
    const guardrail = createMockGuardrail();
    const { adapter } = makeAdapter({
      guardrail,
      config: {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        approvedPlan,
      },
    });
    const captured: HandoverRequest[] = [];
    await adapter.run({
      ...basicInput,
      browserContext: {
        currentWindow: { tabs: [ctxTab(5, '')] },
        allWindows: [],
        tabGroups: [],
      },
      callbacks: {
        onRequestHandover: async (request) => {
          captured.push(request);
          return 'completed';
        },
      },
    });
    await capturedTools().tabs_query!.execute({ id: 'x' });
    expect(guardrail.check).toHaveBeenCalledWith(
      'tabs_query',
      expect.any(Object),
      expect.objectContaining({ approvedPlan }),
    );
    const result = await capturedTools().task_request_handover!.execute({
      reason: 'login',
      instructions: '请登录',
      tabId: 5,
    });
    expect(result.success).toBe(true);
    expect(captured[0]).toMatchObject({ tabId: 5 });
    expect(captured[0]).not.toHaveProperty('windowId');
    expect(captured[0]).not.toHaveProperty('tabTitle');
    expect(captured[0]).not.toHaveProperty('tabUrl');
  });

  it('跨站续跑核验：YOLO 放行、来源地址不可解析与核验通过/失败分支', async () => {
    const runtime = {
      verifyTarget: vi.fn().mockResolvedValue({
        status: 'valid',
        binding: PAGE_TARGET,
        tab: {
          tabId: 8,
          windowId: 1,
          url: 'https://b.test/x',
          title: 'B',
          active: true,
          operable: true,
        },
      }),
      verifyTabs: vi.fn().mockResolvedValue({
        tabs: [
          {
            tabId: 8,
            status: 'valid',
            page: {
              tabId: 8,
              windowId: 1,
              url: 'https://b.test/x',
              title: 'B',
              active: true,
              operable: true,
            },
          },
        ],
      }),
    };
    const tools = [
      createMockTool('tab_navigate', { sideEffect: 'navigation' }),
      createMockTool('page_read', { category: 'page', siteScoped: true }),
    ];
    const { adapter } = makeAdapter({
      tools,
      pageTargetRuntime: runtime,
      config: {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        yoloMode: true,
        sitePolicy: ALLOW_POLICY,
      },
    });
    await adapter.run({
      ...basicInput,
      selectedTabs: [{ tabId: 8, url: 'not a url' }],
      browserContext: {
        currentWindow: { id: 1, tabs: [] },
        allWindows: [],
        tabGroups: [],
      },
    });
    // 记录一个来源地址不可解析的预期导航
    await capturedTools().tab_navigate!.execute({
      tabId: 8,
      url: 'https://b.test/x',
      __result: { success: true, data: { id: 8, windowId: 1 } },
    });
    const read = await capturedTools().page_read!.execute({ tabId: 8 });
    expect(read.success).toBe(true);
  });

  it('页面目标核验：schema 无 properties 与跨站续跑通过/只读拒绝分支', async () => {
    const expectedNavigation = createExpectedNavigation({
      tabId: 7,
      windowId: 1,
      fromUrl: 'https://a.test/page',
      toUrl: 'https://b.test/item',
      toolName: 'tab_navigate',
      requestedAt: 1,
    })!;
    const livePage = {
      tabId: 7,
      windowId: 1,
      url: 'https://b.test/item',
      title: 'B',
      active: true,
      operable: true,
    };
    const runtime = {
      verifyTarget: vi.fn().mockResolvedValue({
        status: 'navigated',
        binding: PAGE_TARGET,
        tab: livePage,
      }),
      verifyTabs: vi.fn().mockResolvedValue({
        tabs: [{ tabId: 7, status: 'valid', page: livePage }],
      }),
    };
    const config: AgentConfig = {
      maxToolRounds: 99,
      contextWindowTokens: 128000,
      tokenBudgetMargin: 4096,
      yoloMode: true,
      sitePolicy: ALLOW_POLICY,
    };
    const permissionFingerprint = buildPermissionFingerprint({
      readOnlyMode: false,
      yoloMode: true,
      sitePolicy: ALLOW_POLICY,
      expertModeEnabled: false,
      expertSwitches: {},
      providerId: PROVIDER.id,
      providerIsLocal: PROVIDER.isLocal === true,
      providerEndpoint: PROVIDER.endpoint,
      modelAvailable: isProviderModelValid(PROVIDER, 'test-model'),
      grantedPermissions: [],
      model: 'test-model',
    });
    const continuationInput: AgentRunInput = {
      ...basicInput,
      pageTarget: PAGE_TARGET,
      continuation: {
        previous: {
          completedToolCalls: 0,
          lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
          expectedNavigation,
          permissionFingerprint,
        },
      },
    };
    // 通过：只读下一步在跨站核验通过后放行
    const { adapter: readAdapter } = makeAdapter({
      tools: [createMockTool('page_read', { category: 'page', siteScoped: true })],
      pageTargetRuntime: runtime,
      config,
    });
    await readAdapter.run(continuationInput);
    const readResult = await capturedTools().page_read!.execute({ tabId: 7 });
    expect(readResult.success).toBe(true);

    // 失败：权限指纹变化时跨站核验暂停并返回拒绝
    const { adapter: deniedAdapter } = makeAdapter({
      tools: [createMockTool('page_read', { category: 'page', siteScoped: true })],
      pageTargetRuntime: runtime,
      config,
    });
    await deniedAdapter.run({
      ...continuationInput,
      continuation: {
        previous: {
          ...continuationInput.continuation!.previous,
          permissionFingerprint: 'stale-fingerprint',
        },
      },
    });
    const deniedResult = await capturedTools().page_read!.execute({ tabId: 7 });
    expect(deniedResult.success).toBe(false);
    expect(deniedResult.error).toContain('已暂停页面任务');

    // schema 无 properties 的页面工具：tabIds 为空且不要求 tabId 时直接放行
    const noPropsRuntime = {
      verifyTarget: vi.fn(),
      verifyTabs: vi.fn().mockResolvedValue({ tabs: [] }),
    };
    const noPropsTool = {
      ...createMockTool('page_no_props', { category: 'page' }),
      schema: { type: 'object' } as unknown as ToolDefinition['schema'],
    };
    const { adapter: noPropsAdapter } = makeAdapter({
      tools: [noPropsTool],
      pageTargetRuntime: noPropsRuntime,
    });
    await noPropsAdapter.run(basicInput);
    const noPropsResult = await capturedTools().page_no_props!.execute({});
    expect(noPropsResult.success).toBe(true);
  });

  it('页面目标失效暂停：选中标签无窗口与 pageTarget 缺窗口分支', async () => {
    const missingRuntime = {
      verifyTarget: vi.fn().mockResolvedValue({ status: 'missing', binding: PAGE_TARGET }),
      verifyTabs: vi.fn().mockResolvedValue({
        tabs: [{ tabId: 8, status: 'missing' }],
      }),
    };
    const { adapter } = makeAdapter({
      tools: [createMockTool('page_read', { category: 'page', siteScoped: true })],
      pageTargetRuntime: missingRuntime,
    });
    await adapter.run({
      ...basicInput,
      selectedTabs: [{ tabId: 8, url: 'https://a.test/' }],
    });
    const result = await capturedTools().page_read!.execute({ tabId: 8 });
    expect(result.success).toBe(false);

    const weirdTargetRuntime = {
      verifyTarget: vi.fn().mockResolvedValue({
        status: 'missing',
        binding: { ...PAGE_TARGET, tabId: 8, windowId: undefined },
      }),
      verifyTabs: vi.fn().mockResolvedValue({ tabs: [] }),
    };
    const { adapter: weirdAdapter } = makeAdapter({
      tools: [createMockTool('page_read', { category: 'page', siteScoped: true })],
      pageTargetRuntime: weirdTargetRuntime,
    });
    await weirdAdapter.run({
      ...basicInput,
      pageTarget: {
        ...PAGE_TARGET,
        tabId: 8,
        windowId: undefined as unknown as number,
      },
    });
    const weirdResult = await capturedTools().page_read!.execute({ tabId: 8 });
    expect(weirdResult.success).toBe(false);
  });

  it('createModel 会话为空时不传 sessionId 分支', async () => {
    const { adapter } = makeAdapter();
    const result = await adapter.run({ ...basicInput, conversationId: '' });
    expect(result.finalMessage).toBe('操作完成');
  });
});

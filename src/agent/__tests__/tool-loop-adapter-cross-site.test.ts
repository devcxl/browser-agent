import { describe, expect, it, vi } from 'vitest';
import { ToolLoopAdapter } from '../tool-loop-adapter';
import type { AgentRunInput } from '@/shared/types/agent';
import type { IToolRegistry, ToolDefinition, ToolResult } from '@/registry/types';
import type { IGuardrail, GuardrailCheck } from '@/shared/types/guardrail';
import type { IConversationManager, StoredMessage } from '@/shared/types/conversation';
import type { ProviderConfig } from '@/shared/types/llm';
import type { SitePolicy } from '@/shared/types/site-policy';
import { createExpectedNavigation } from '@/shared/run-continuity';
import { Guardrail } from '@/guardrail/guardrail';

/**
 * 说明：ToolLoopAdapter 的主测试文件依赖完整的 ai/ToolClassifier mock，
 * 这里用轻量替身验证跨站续跑新增的进度追踪、目标核验分支与续跑输入行为。
 * vi.mock 必须提升，因此把 ai mock 放在模块顶部并用独立的状态对象捕获参数。
 */

const mockState = vi.hoisted(() => ({
  stream: vi.fn(),
  capturedOptions: null as Record<string, unknown> | null,
}));

vi.mock('ai', async () => {
  const actual = await vi.importActual<typeof import('ai')>('ai');
  return {
    ...actual,
    generateText: vi.fn(),
    ToolLoopAgent: vi.fn().mockImplementation(function (options) {
      mockState.capturedOptions = options;
      return { stream: mockState.stream };
    }),
  };
});

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: vi.fn().mockReturnValue({ chatModel: vi.fn().mockReturnValue({}) }),
}));

vi.mock('../tool-classifier', () => ({
  ToolClassifier: vi.fn().mockImplementation(function () {
    return { classify: vi.fn().mockResolvedValue(['tabs', 'page']), reset: vi.fn() };
  }),
}));

function createMockToolRegistry(tools: ToolDefinition[]): IToolRegistry {
  const map = new Map(tools.map((t) => [t.name, t]));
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

function createMockGuardrail(allowed = true): IGuardrail {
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
    update: vi.fn(),
    delete: vi.fn(),
    addMessage: vi.fn().mockImplementation((_convId: string, msg: StoredMessage) => {
      storedMessages.push(msg);
    }),
    addMessages: vi.fn().mockImplementation((_convId: string, messages: StoredMessage[]) => {
      storedMessages.push(...messages);
    }),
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
  executeResult: ToolResult = { success: true, data: { ok: true } },
  sideEffect: ToolDefinition['sideEffect'] = 'none',
  siteScoped = false,
): ToolDefinition {
  return {
    name,
    description: `${name} 工具`,
    category: 'tabs',
    riskLevel: 'low',
    sideEffect,
    siteScoped,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: { type: 'object', properties: {} },
    execute: vi.fn().mockResolvedValue(executeResult),
  };
}

const basicInput: AgentRunInput = {
  conversationId: 'conv-1',
  userMessage: 'Hello',
  providerConfig: PROVIDER,
  model: 'test-model',
  browserContext: { currentWindow: { tabs: [] }, allWindows: [], tabGroups: [] },
};

const OLD_BINDING = {
  windowId: 1,
  tabId: 7,
  url: 'https://shop-a.test/',
  title: 'A',
  boundAt: 1,
};
const PAGE_B = {
  tabId: 7,
  windowId: 1,
  title: 'B',
  url: 'https://shop-b.test/item',
  active: true,
  operable: true,
};
const ALLOW_POLICY: SitePolicy = {
  version: 1,
  sites: {
    'shop-a.test': { read: 'allow', act: 'ask', updatedAt: 1 },
    'shop-b.test': { read: 'allow', act: 'ask', updatedAt: 1 },
  },
};

function pageRead() {
  return {
    ...createMockTool('page_read', { success: true, data: { ok: true } }, 'none', true),
    category: 'page' as const,
    schema: {
      type: 'object' as const,
      properties: {
        tabId: { type: 'number' },
        tabIds: { type: 'array' },
        ref: { type: 'string' },
      },
    },
  };
}

function makeRuntime() {
  return {
    verifyTarget: vi.fn().mockResolvedValue({ status: 'valid', binding: OLD_BINDING, tab: PAGE_B }),
    verifyTabs: vi.fn().mockResolvedValue({
      tabs: [{ tabId: 7, status: 'valid', page: PAGE_B }],
    }),
  };
}

async function makeAdapter(
  tools: ToolDefinition[] = [pageRead()],
  extraInput: Partial<AgentRunInput> = {},
  runtime = makeRuntime(),
) {
  const adapter = new ToolLoopAdapter(
    createMockToolRegistry(tools),
    createMockGuardrail(),
    createMockConversationManager(),
    PROVIDER,
    'test-model',
    {
      maxToolRounds: 99,
      contextWindowTokens: 128000,
      tokenBudgetMargin: 4096,
      readOnlyMode: false,
      sitePolicy: ALLOW_POLICY,
    },
    undefined,
    undefined,
    undefined,
    runtime,
  );
  mockState.stream.mockResolvedValue({
    stream: (async function* () {})(),
    finalStep: Promise.resolve({ text: '完成', usage: { inputTokens: 1, outputTokens: 1 } }),
    usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
  });
  await adapter.run({ ...basicInput, ...extraInput });
  return { adapter, runtime };
}

function toolsOf() {
  return mockState.capturedOptions?.['tools'] as Record<
    string,
    { execute: (input: Record<string, unknown>) => Promise<ToolResult> }
  >;
}

describe('ToolLoopAdapter 跨站续跑分支（#449）', () => {
  it('补齐进度追踪与续跑提示分支', async () => {
    const { adapter } = await makeAdapter();
    const internal = adapter as unknown as {
      recordToolCompleted: (
        name: string,
        effect: ToolDefinition['sideEffect'],
        result: ToolResult | undefined,
        params: Record<string, unknown>,
      ) => void;
      openedTabs: Map<number, { windowId?: number; url: string; title?: string }>;
      expectedNavigation?: unknown;
      selectedTabs: Array<{ tabId: number; windowId?: number; title?: string; url?: string }>;
      currentBrowserContext?: { currentWindow?: { id?: number } };
      pageTarget?: typeof OLD_BINDING;
    };

    internal.recordToolCompleted('tab_open', 'navigation', undefined, {});
    internal.recordToolCompleted('tab_open', 'navigation', { success: false }, {});
    internal.recordToolCompleted('tab_open', 'navigation', { success: true, data: {} }, {});
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 11, url: 'https://shop-b.test/item' } },
      {},
    );
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      {
        success: true,
        data: { id: 12, windowId: 1, title: 'T', url: 'https://shop-b.test/item' },
      },
      {},
    );
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 13, url: '' } },
      { url: 'https://shop-b.test/other' },
    );
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 14, windowId: 1, url: 'not a url' } },
      {},
    );
    internal.pageTarget = undefined;
    internal.currentBrowserContext = { currentWindow: {} };
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 15, url: 'https://shop-b.test/x' } },
      {},
    );
    internal.pageTarget = OLD_BINDING;
    internal.currentBrowserContext = { currentWindow: { id: 1 } };
    // data 无 url 时回退 params.url；data 无 windowId 时回退 pageTarget/currentWindow
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 16 } },
      { url: 'https://shop-b.test/fallback' },
    );
    internal.pageTarget = undefined;
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 17, windowId: 1, title: 'X', url: 'https://shop-b.test/17' } },
      {},
    );
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 18, url: 'https://shop-b.test/18' } },
      {},
    );
    internal.pageTarget = OLD_BINDING;
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: false },
      { url: 'https://x.test' },
    );
    internal.recordToolCompleted('tab_navigate', 'navigation', { success: true, data: {} }, {});
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: {} },
      { tabId: 7, url: 'https://shop-b.test/item' },
    );
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 999, url: 'https://shop-b.test/item' } },
      { tabId: 999, url: 'https://shop-b.test/item' },
    );
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 7 } },
      { tabId: 7, url: 'chrome://settings' },
    );
    internal.pageTarget = undefined;
    internal.selectedTabs = [{ tabId: 8, url: 'https://shop-a.test/' }];
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 8 } },
      { tabId: 8, url: 'https://shop-b.test/item' },
    );
    expect(internal.expectedNavigation).toMatchObject({ tabId: 8, windowId: 1 });
    internal.selectedTabs = [{ tabId: 9, windowId: 1, url: 'https://shop-a.test/', title: 'Old' }];
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 9 } },
      { tabId: 9, url: 'https://shop-b.test/item' },
    );
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 9 } },
      { tabId: 9, url: 'not a url' },
    );
    internal.recordToolCompleted('tab_navigate', 'navigation', { success: true, data: {} }, {});
    // 选中标签缺少 windowId/url/title 时回退 pageTarget/currentWindow 与空 fromUrl
    internal.pageTarget = OLD_BINDING;
    internal.selectedTabs = [{ tabId: 30 }];
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 30 } },
      { tabId: 30, url: 'https://shop-b.test/30' },
    );
    internal.pageTarget = undefined;
    internal.currentBrowserContext = { currentWindow: { id: 3 } };
    internal.selectedTabs = [{ tabId: 31 }];
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 31 } },
      { tabId: 31, url: 'https://shop-b.test/31' },
    );
    expect(internal.openedTabs.size).toBeGreaterThan(0);

    // tab_open 记录 + 最小续跑输入（无进度/预期导航/新页面状态）
    internal.currentBrowserContext = { currentWindow: { id: 1 } };
    internal.pageTarget = undefined;
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      {
        success: true,
        data: { id: 20, windowId: 1, url: 'https://shop-b.test/item', title: 'B' },
      },
      { url: 'https://shop-b.test/item' },
    );
    expect(internal.openedTabs.get(20)).toMatchObject({
      windowId: 1,
      url: 'https://shop-b.test/item',
      title: 'B',
    });
    internal.recordToolCompleted(
      'tab_open',
      'navigation',
      { success: true, data: { id: 21, url: 'https://shop-b.test/item' } },
      { active: false },
    );
    expect(internal.openedTabs.get(21)?.url).toBe('https://shop-b.test/item');

    const continuationAdapter = new ToolLoopAdapter(
      createMockToolRegistry([pageRead()]),
      createMockGuardrail(),
      createMockConversationManager(),
      PROVIDER,
      'test-model',
    );
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {})(),
      finalStep: Promise.resolve({ text: '继续', usage: { inputTokens: 1, outputTokens: 1 } }),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    });
    await continuationAdapter.run({
      ...basicInput,
      continuation: { previous: { completedToolCalls: 0 } },
    });
    const streamOptions = mockState.stream.mock.calls.at(-1)?.[0] as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const msg = streamOptions.messages.find(
      (m) => m.role === 'system' && String(m.content).includes('任务只读续跑'),
    );
    expect(String(msg?.content)).toContain('最后完成步骤：未知');
    expect(String(msg?.content)).toContain('预期导航目标（脱敏）：未知');
  });

  it('page_navigate/page_history 记录预期导航并失效旧快照', async () => {
    const { adapter } = await makeAdapter([pageRead()], { pageTarget: OLD_BINDING });
    const internal = adapter as unknown as {
      recordToolCompleted: (
        name: string,
        effect: ToolDefinition['sideEffect'],
        result: ToolResult | undefined,
        params: Record<string, unknown>,
      ) => void;
      expectedNavigation?: {
        tabId: number;
        windowId: number;
        toolName: string;
        toDisplayUrl: string;
      };
      pageDocumentDirty: boolean;
      freshSnapshotReady: boolean;
      crossSiteContinuationActive: boolean;
      selectedTabs: Array<{ tabId: number; windowId?: number; title?: string; url?: string }>;
      pageTarget?: typeof OLD_BINDING;
      currentBrowserContext?: { currentWindow?: { id?: number } };
    };

    internal.freshSnapshotReady = true;
    internal.pageDocumentDirty = false;
    internal.crossSiteContinuationActive = true;
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7, url: 'https://shop-b.test/item', title: 'B' } },
      { tabId: 7, url: 'https://shop-b.test/item' },
    );
    expect(internal.expectedNavigation).toMatchObject({
      tabId: 7,
      windowId: 1,
      toolName: 'page_navigate',
      toDisplayUrl: 'https://shop-b.test/item',
    });
    expect(internal.pageDocumentDirty).toBe(true);
    expect(internal.freshSnapshotReady).toBe(false);
    expect(internal.crossSiteContinuationActive).toBe(false);

    // page_history back 使用结果里的实际 URL；data 缺 url 时回退 expected.url
    internal.recordToolCompleted(
      'page_history',
      'navigation',
      { success: true, data: { tabId: 7, url: 'https://shop-a.test/' } },
      { tabId: 7, action: 'back' },
    );
    expect(internal.expectedNavigation).toMatchObject({
      tabId: 7,
      toolName: 'page_history',
      toDisplayUrl: 'https://shop-a.test',
    });
    internal.recordToolCompleted(
      'page_history',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { tabId: 7, action: 'reload' },
    );
    expect(internal.expectedNavigation?.toolName).toBe('page_history');

    // 失败/缺结果/无有效 tab/无目标/空 URL/非法 URL 不记录
    const before = internal.expectedNavigation;
    internal.recordToolCompleted('page_navigate', 'navigation', undefined, {});
    internal.recordToolCompleted('page_navigate', 'navigation', { success: false }, {});
    internal.pageTarget = undefined;
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { url: 'https://shop-b.test/item' },
    );
    internal.currentBrowserContext = { currentWindow: {} };
    internal.selectedTabs = [{ tabId: 7, windowId: 1, url: 'https://shop-a.test/' }];
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { url: '' },
    );
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { url: 'not a url' },
    );
    // selected 缺少 windowId 且 currentWindow 无 id 时无法记录
    internal.selectedTabs = [{ tabId: 7 }];
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { url: 'https://shop-b.test/item' },
    );
    // 有效 selected 目标且无 pageTarget 时回退到 selected 并记录 windowId
    internal.selectedTabs = [{ tabId: 7, windowId: 1, url: 'https://shop-a.test/' }];
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { url: 'https://shop-b.test/new' },
    );
    expect(internal.expectedNavigation).toMatchObject({
      tabId: 7,
      toolName: 'page_navigate',
      toDisplayUrl: 'https://shop-b.test/new',
    });

    // 补充边界：data 缺失（可选链）、无 pageTarget 且无 tabId、params.url 非字符串、
    // selected 无 windowId 时回退 currentWindow、expected.url 缺失时 fromUrl 省略
    internal.pageTarget = OLD_BINDING;
    internal.currentBrowserContext = { currentWindow: { id: 1 } };
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true },
      { tabId: 7, url: 'https://shop-b.test/data-missing' },
    );
    expect(internal.expectedNavigation).toMatchObject({
      toDisplayUrl: 'https://shop-b.test/data-missing',
    });

    internal.pageTarget = undefined;
    internal.selectedTabs = [];
    internal.recordToolCompleted('page_navigate', 'navigation', { success: true, data: {} }, {});
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      {},
    );

    internal.selectedTabs = [{ tabId: 7, url: 'https://shop-a.test/' }];
    internal.recordToolCompleted(
      'page_navigate',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { url: 'https://shop-b.test/no-window' },
    );
    expect(internal.expectedNavigation).toMatchObject({ windowId: 1 });

    internal.selectedTabs = [{ tabId: 7 }];
    internal.recordToolCompleted(
      'page_history',
      'navigation',
      { success: true, data: { tabId: 7 } },
      { action: 'back' },
    );
    internal.recordToolCompleted(
      'page_history',
      'navigation',
      { success: true, data: { tabId: 7, url: 'https://shop-b.test/no-from' } },
      { action: 'back' },
    );
    expect(internal.expectedNavigation).toMatchObject({
      toDisplayUrl: 'https://shop-b.test/no-from',
      fromDisplayUrl: '',
    });
    void before;
  });

  it('补齐目标核验失败状态与暂停回调分支', async () => {
    const runtime = makeRuntime();
    const { adapter } = await makeAdapter([pageRead()], { pageTarget: OLD_BINDING }, runtime);
    const internal = adapter as unknown as {
      verifyPageToolTargets: (
        tool: ToolDefinition,
        params: Record<string, unknown>,
      ) => Promise<{ valid: boolean; reason?: string }>;
      pageTargetRuntime?: typeof runtime;
      pageTarget?: typeof OLD_BINDING;
      selectedTabs: Array<{ tabId: number; windowId?: number; title?: string; url?: string }>;
      runCallbacks?: {
        onPageTaskPause?: (info: { reason: string }) => void;
        onPageTargetUpdated?: (binding: unknown) => void;
      };
      pauseForInvalidPageTarget: (tabId: number, reason: string) => void;
      verifyCrossSitePageContinuation: (
        tool: ToolDefinition,
        params: Record<string, unknown>,
        tabId: number,
        page: { tabId: number; windowId: number; url: string; title?: string },
      ) => Promise<{ valid: boolean; reason?: string }>;
      applyVerifiedPageNavigation: (tabId: number, url: string, title?: string) => void;
      expectedNavigation?: unknown;
      openedTabs: Map<number, { windowId?: number; url: string; title?: string }>;
    };
    const pauses: string[] = [];
    internal.runCallbacks = { onPageTaskPause: (info) => pauses.push(info.reason) };

    await expect(
      internal.verifyPageToolTargets({ ...pageRead(), category: 'tabs' }, {}),
    ).resolves.toEqual({ valid: true });
    const savedRuntime = internal.pageTargetRuntime!;
    internal.pageTargetRuntime = undefined;
    await expect(
      internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never),
    ).resolves.toEqual({ valid: true });
    internal.pageTargetRuntime = savedRuntime;
    await expect(
      internal.verifyPageToolTargets(
        { ...pageRead(), schema: { type: 'object', properties: {} } },
        {},
      ),
    ).resolves.toEqual({ valid: true });
    const savedTarget = internal.pageTarget;
    internal.pageTarget = undefined;
    await expect(
      internal.verifyPageToolTargets(
        { ...pageRead(), schema: { type: 'object', properties: { tabId: { type: 'number' } } } },
        {},
      ),
    ).resolves.toEqual({ valid: false, reason: '未选定网页操作目标' });
    internal.pageTarget = savedTarget;

    runtime.verifyTabs.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce('boom');
    expect(
      (await internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never)).reason,
    ).toContain('无法核验页面标签');
    expect(
      (await internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never)).reason,
    ).toContain('通信失败');
    runtime.verifyTabs.mockResolvedValue({ tabs: [{ tabId: 7, status: 'valid', page: PAGE_B }] });
    expect(
      (await internal.verifyPageToolTargets(pageRead(), { tabId: 999 } as never)).reason,
    ).toContain('不在本轮显式目标');

    for (const status of ['missing', 'moved', 'restricted', 'untrustedWindow'] as const) {
      runtime.verifyTarget.mockResolvedValueOnce({ status, binding: OLD_BINDING, tab: PAGE_B });
      const res = await internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never);
      expect(res.valid).toBe(false);
    }
    runtime.verifyTarget.mockRejectedValueOnce(new Error('rpc down'));
    expect((await internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never)).valid).toBe(
      false,
    );
    runtime.verifyTarget.mockRejectedValueOnce('string failure');
    expect(
      (await internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never)).reason,
    ).toContain('通信失败');
    runtime.verifyTarget.mockResolvedValue({ status: 'valid', binding: OLD_BINDING, tab: PAGE_B });

    const items = [
      [],
      [{ tabId: 7, status: 'missing' }],
      [{ tabId: 7, status: 'untrustedWindow' }],
      [{ tabId: 7, status: 'restricted', page: PAGE_B }],
      [{ tabId: 7, status: 'valid' }],
      [{ tabId: 7, status: 'valid', page: { ...PAGE_B, windowId: 9 } }],
    ];
    for (const tabs of items) {
      runtime.verifyTabs.mockResolvedValueOnce({ tabs } as never);
      const res = await internal.verifyPageToolTargets(pageRead(), { tabIds: [7] } as never);
      expect(res.valid).toBe(false);
    }
    runtime.verifyTabs.mockResolvedValueOnce({
      tabs: [{ tabId: 7, status: 'valid', page: { ...PAGE_B, url: '' } }],
    } as never);
    const badUrl = await internal.verifyPageToolTargets(pageRead(), { tabId: 7 } as never);
    expect(badUrl.valid).toBe(false);
    expect(pauses.at(-1)).toBe('unexpected-navigation');

    const pageFor9 = { ...PAGE_B, tabId: 9 };
    await expect(
      internal.verifyCrossSitePageContinuation(pageRead(), {}, 999, pageFor9),
    ).resolves.toMatchObject({ valid: false });
    internal.pauseForInvalidPageTarget(999, 'target-missing');
    expect(pauses.at(-1)).toBe('target-missing');
    internal.selectedTabs = [];
    internal.expectedNavigation = createExpectedNavigation({
      tabId: 7,
      windowId: 1,
      toUrl: 'https://shop-b.test/item',
      toolName: 'tab_navigate',
      requestedAt: 1,
    });
    internal.pauseForInvalidPageTarget(7, 'restricted-page');

    internal.selectedTabs = [{ tabId: 7, windowId: 1, url: 'https://a.test', title: 'A' }];
    internal.openedTabs.set(7, { windowId: 1, url: 'https://a.test', title: 'A' });
    const updatedSpy = vi.fn();
    internal.runCallbacks = {
      onPageTaskPause: (info) => pauses.push(info.reason),
      onPageTargetUpdated: updatedSpy,
    };
    internal.applyVerifiedPageNavigation(7, 'https://shop-b.test/item', 'B');
    expect(internal.selectedTabs[0]?.url).toBe('https://shop-b.test/item');
    expect(internal.openedTabs.get(7)?.title).toBe('B');
    expect(updatedSpy).toHaveBeenCalled();
    internal.pageTarget = OLD_BINDING;
    internal.applyVerifiedPageNavigation(7, 'https://shop-b.test/item', undefined);
    internal.pageTarget = undefined;
    internal.selectedTabs = [{ tabId: 8, windowId: 1, url: 'https://a.test' }];
    internal.openedTabs.set(8, { url: 'https://a.test' });
    internal.applyVerifiedPageNavigation(8, 'https://shop-b.test/item', undefined);
    expect(internal.selectedTabs[0]?.url).toBe('https://shop-b.test/item');

    // 跨站核验：目标缺 windowId/url/title、live URL 无法解析站点、无标题页
    internal.selectedTabs = [{ tabId: 30 }];
    internal.expectedNavigation = createExpectedNavigation({
      tabId: 30,
      windowId: 5,
      fromUrl: 'https://a.test',
      toUrl: 'https://shop-b.test/item',
      toolName: 'tab_navigate',
      requestedAt: 1,
    });
    await internal.verifyCrossSitePageContinuation(pageRead(), {}, 30, {
      tabId: 30,
      windowId: 5,
      url: 'https://shop-b.test/item',
    });
    await internal.verifyCrossSitePageContinuation(pageRead(), {}, 30, {
      tabId: 30,
      windowId: 5,
      url: '',
    });
    internal.selectedTabs = [{ tabId: 32, url: '' }];
    internal.expectedNavigation = createExpectedNavigation({
      tabId: 32,
      windowId: 1,
      fromUrl: 'https://a.test',
      toUrl: 'https://shop-b.test/item',
      toolName: 'tab_navigate',
      requestedAt: 1,
    });
    internal.pauseForInvalidPageTarget(32, 'restricted-page');
    runtime.verifyTabs.mockResolvedValueOnce({
      tabs: [
        {
          tabId: 32,
          status: 'valid',
          page: { ...PAGE_B, tabId: 32, url: 'https://shop-b.test/item' },
        },
      ],
    } as never);
    await expect(
      internal.verifyPageToolTargets(pageRead(), { tabId: 32 } as never),
    ).resolves.toMatchObject({ valid: false });
  });

  it('已选标签上的预期跨站导航可继续并更新 URL；tab_open 记录打开标签', async () => {
    const selected = { tabId: 9, windowId: 1, title: 'Old', url: 'https://shop-a.test/' };
    const read = pageRead();
    const nav = {
      ...createMockTool(
        'tab_navigate',
        { success: true, data: { id: 9, windowId: 1, url: PAGE_B.url } },
        'navigation',
        false,
      ),
      schema: {
        type: 'object' as const,
        properties: { tabId: { type: 'number' }, url: { type: 'string' } },
      },
    };
    const runtime = makeRuntime();
    runtime.verifyTarget = vi.fn();
    runtime.verifyTabs = vi.fn(async () => ({
      tabs: [{ tabId: 9, status: 'valid', page: { ...PAGE_B, tabId: 9, title: 'New' } }],
    }));
    const adapter = new ToolLoopAdapter(
      createMockToolRegistry([read, nav]),
      createMockGuardrail(),
      createMockConversationManager(),
      PROVIDER,
      'test-model',
      {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        readOnlyMode: false,
        sitePolicy: ALLOW_POLICY,
      },
      undefined,
      undefined,
      undefined,
      runtime,
    );
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {})(),
      finalStep: Promise.resolve({ text: '完成', usage: { inputTokens: 1, outputTokens: 1 } }),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    });
    await adapter.run({ ...basicInput, selectedTabs: [selected] });
    const tools = toolsOf();
    await tools['tab_navigate']!.execute({ tabId: 9, url: PAGE_B.url });
    const result = await tools['page_read']!.execute({ tabId: 9 });
    expect(result.success).toBe(true);
    expect(read.execute).toHaveBeenCalledTimes(1);
    expect(selected.url).toBe(PAGE_B.url);
  });
});

describe('安全加固（#449 复审）', () => {
  it('旧 ref 在续跑/导航后全部受限，重新 page_snapshot 后才可用；同站改道暂停', async () => {
    const runtime = makeRuntime();
    const { adapter } = await makeAdapter([pageRead()], { pageTarget: OLD_BINDING }, runtime);
    const internal = adapter as unknown as {
      verifyExpectedNavigationForTool: (
        tool: ToolDefinition,
        params: Record<string, unknown>,
      ) => Promise<{ valid: boolean; reason?: string }>;
      recordToolCompleted: (
        name: string,
        effect: ToolDefinition['sideEffect'],
        result: ToolResult | undefined,
        params: Record<string, unknown>,
      ) => void;
      runCallbacks?: { onPageTaskPause?: (info: { reason: string }) => void };
      freshSnapshotReady: boolean;
      pageDocumentDirty: boolean;
      expectedNavigation?: unknown;
    };
    const pauses: string[] = [];
    internal.runCallbacks = { onPageTaskPause: (info) => pauses.push(info.reason) };
    internal.pageDocumentDirty = true;
    internal.freshSnapshotReady = false;
    const blocked = await internal.verifyExpectedNavigationForTool(pageRead(), { ref: 's1:0' });
    expect(blocked.valid).toBe(false);
    expect(blocked.reason).toContain('旧页面快照');

    internal.recordToolCompleted('page_snapshot', 'none', { success: true, data: {} }, {});
    expect(await internal.verifyExpectedNavigationForTool(pageRead(), { ref: 's1:0' })).toEqual({
      valid: true,
    });

    // 导航完成后旧快照 ref 再次失效
    internal.recordToolCompleted(
      'tab_navigate',
      'navigation',
      { success: true, data: { id: 7 } },
      { tabId: 7, url: PAGE_B.url },
    );
    const blockedAfterNav = await internal.verifyExpectedNavigationForTool(pageRead(), {
      ref: 's1:0',
    });
    expect(blockedAfterNav.valid).toBe(false);

    // 同站改道/异常重定向同样按预期目标完整摘要核验并暂停
    internal.freshSnapshotReady = true;
    internal.pageDocumentDirty = false;
    runtime.verifyTabs.mockResolvedValue({
      tabs: [
        {
          tabId: 7,
          status: 'valid',
          page: { ...PAGE_B, url: 'https://shop-b.test/elsewhere' },
        },
      ],
    });
    const detour = await internal.verifyExpectedNavigationForTool(pageRead(), {});
    expect(detour.valid).toBe(false);
    expect(pauses.at(-1)).toBe('unexpected-navigation');
  });

  it('跨站核验时站点策略读取失败：保守暂停且不启用后续放行', async () => {
    const runtime = makeRuntime();
    const registry = createMockToolRegistry([pageRead()]);
    const guardrail = createMockGuardrail();
    const adapter = new ToolLoopAdapter(
      registry,
      guardrail,
      createMockConversationManager(),
      PROVIDER,
      'test-model',
      {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        readOnlyMode: false,
        sitePolicy: ALLOW_POLICY,
      },
      undefined,
      undefined,
      async () => {
        throw new Error('site policy storage down');
      },
      runtime,
    );
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {})(),
      finalStep: Promise.resolve({ text: '完成', usage: { inputTokens: 1, outputTokens: 1 } }),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    });
    await adapter.run({ ...basicInput, pageTarget: OLD_BINDING });
    const internal = adapter as unknown as {
      expectedNavigation?: unknown;
      runCallbacks?: { onPageTaskPause?: (info: { reason: string }) => void };
      continuationOnlyReadOnly: boolean;
      permissionFingerprint?: string;
      verifyCrossSitePageContinuation: (
        tool: ToolDefinition,
        params: Record<string, unknown>,
        tabId: number,
        page: { tabId: number; windowId: number; url: string; title?: string },
      ) => Promise<{ valid: boolean; reason?: string }>;
    };
    const pauses: string[] = [];
    internal.runCallbacks = { onPageTaskPause: (info) => pauses.push(info.reason) };
    internal.expectedNavigation = createExpectedNavigation({
      tabId: 7,
      windowId: 1,
      fromUrl: OLD_BINDING.url,
      toUrl: PAGE_B.url,
      toolName: 'tab_navigate',
      requestedAt: 1,
    });
    const result = await internal.verifyCrossSitePageContinuation(pageRead(), {}, 7, PAGE_B);
    expect(result.valid).toBe(false);
    expect(pauses.at(-1)).toBe('permission-required');
    expect(internal.continuationOnlyReadOnly).toBe(false);
  });

  it('跨站成功后剩余步骤仅只读：真实 Guardrail 拒绝导航/写，步骤工具集也过滤', async () => {
    const read = pageRead();
    const write = {
      ...createMockTool('page_write', { success: true, data: { ok: true } }, 'write', true),
      category: 'page' as const,
      schema: {
        type: 'object' as const,
        properties: { tabId: { type: 'number' } },
      },
    };
    const nav = {
      ...createMockTool(
        'tab_navigate',
        { success: true, data: { id: 7, windowId: 1, url: PAGE_B.url } },
        'navigation',
        false,
      ),
      schema: {
        type: 'object' as const,
        properties: { tabId: { type: 'number' }, url: { type: 'string' } },
      },
    };
    const registry = createMockToolRegistry([read, write, nav]);
    const guardrail = new Guardrail(registry);
    const runtime = makeRuntime();
    const adapter = new ToolLoopAdapter(
      registry,
      guardrail,
      createMockConversationManager(),
      PROVIDER,
      'test-model',
      {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        readOnlyMode: false,
        sitePolicy: ALLOW_POLICY,
      },
      undefined,
      undefined,
      undefined,
      runtime,
    );
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {})(),
      finalStep: Promise.resolve({ text: '完成', usage: { inputTokens: 1, outputTokens: 1 } }),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    });
    await adapter.run({ ...basicInput, pageTarget: OLD_BINDING });
    const tools = toolsOf();
    const navResult = await tools['tab_navigate']!.execute({ tabId: 7, url: PAGE_B.url });
    expect(navResult.success).toBe(true);
    const readResult = await tools['page_read']!.execute({ tabId: 7 });
    expect(readResult.success).toBe(true);

    const writeResult = await tools['page_write']!.execute({ tabId: 7 });
    expect(writeResult.success).toBe(false);
    expect(writeResult.error).toContain('只读续跑');
    const secondNav = await tools['tab_navigate']!.execute({ tabId: 7, url: PAGE_B.url });
    expect(secondNav.success).toBe(false);
    expect(secondNav.error).toContain('只读续跑');

    const prepareStep = mockState.capturedOptions?.['prepareStep'] as (args: {
      messages: Array<{ role: string; content: string }>;
      stepNumber: number;
      model: unknown;
    }) => Promise<{ activeTools?: string[] }>;
    const prepared = await prepareStep({
      messages: [{ role: 'user', content: '继续读取' }],
      stepNumber: 0,
      model: {},
    });
    expect(prepared.activeTools).toContain('page_read');
    expect(prepared.activeTools).not.toContain('page_write');
    expect(prepared.activeTools).not.toContain('tab_navigate');
  });

  it('页面暂停 AbortError 收尾不写普通错误最终消息覆盖草稿', async () => {
    const registry = createMockToolRegistry([pageRead()]);
    const guardrail = createMockGuardrail();
    const conversationManager = createMockConversationManager();
    const adapter = new ToolLoopAdapter(
      registry,
      guardrail,
      conversationManager,
      PROVIDER,
      'test-model',
      {
        maxToolRounds: 99,
        contextWindowTokens: 128000,
        tokenBudgetMargin: 4096,
        readOnlyMode: false,
        sitePolicy: ALLOW_POLICY,
      },
    );
    const internal = adapter as unknown as {
      notifyPageTaskPause: (info: {
        reason: 'unexpected-navigation';
        canResume: boolean;
        pausedAt: number;
        lastProgress: { completedToolCalls: number };
      }) => void;
    };
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {
        internal.notifyPageTaskPause({
          reason: 'unexpected-navigation',
          canResume: true,
          pausedAt: 1,
          lastProgress: { completedToolCalls: 0 },
        });
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      })(),
      finalStep: Promise.resolve({ text: '', usage: { inputTokens: 1, outputTokens: 1 } }),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    });
    await expect(adapter.run({ ...basicInput })).rejects.toMatchObject({ name: 'AbortError' });
    const calls = vi.mocked(conversationManager.addMessage).mock.calls as Array<
      [string, StoredMessage]
    >;
    expect(calls.some(([, msg]) => msg.role === 'assistant')).toBe(false);
  });
});

describe('运行级预期导航核验分支（#449 复审）', () => {
  it('无 runtime/查询失败/目标缺失/移窗/受限/不可核对状态分别暂停', async () => {
    const runtime = makeRuntime();
    const { adapter } = await makeAdapter([pageRead()], { pageTarget: OLD_BINDING }, runtime);
    const internal = adapter as unknown as {
      verifyExpectedNavigationForTool: (
        tool: ToolDefinition,
        params: Record<string, unknown>,
      ) => Promise<{ valid: boolean; reason?: string }>;
      expectedNavigation?: unknown;
      pageTargetRuntime?: typeof runtime;
      freshSnapshotReady: boolean;
      pageDocumentDirty: boolean;
      runCallbacks?: { onPageTaskPause?: (info: { reason: string }) => void };
    };
    const pauses: string[] = [];
    internal.runCallbacks = { onPageTaskPause: (info) => pauses.push(info.reason) };
    internal.freshSnapshotReady = true;
    internal.pageDocumentDirty = false;
    internal.expectedNavigation = createExpectedNavigation({
      tabId: 7,
      windowId: 1,
      fromUrl: OLD_BINDING.url,
      toUrl: PAGE_B.url,
      toolName: 'tab_navigate',
      requestedAt: 1,
    });

    const savedRuntime = internal.pageTargetRuntime!;
    internal.pageTargetRuntime = undefined;
    expect((await internal.verifyExpectedNavigationForTool(pageRead(), {})).valid).toBe(false);
    expect(pauses.at(-1)).toBe('target-unverified');
    internal.pageTargetRuntime = savedRuntime;

    runtime.verifyTabs.mockRejectedValueOnce(new Error('rpc down'));
    const err = await internal.verifyExpectedNavigationForTool(pageRead(), {});
    expect(err.valid).toBe(false);
    expect(err.reason).toContain('rpc down');
    runtime.verifyTabs.mockRejectedValueOnce('boom');
    const strErr = await internal.verifyExpectedNavigationForTool(pageRead(), {});
    expect(strErr.reason).toContain('通信失败');

    runtime.verifyTabs.mockResolvedValueOnce({ tabs: [] } as never);
    expect((await internal.verifyExpectedNavigationForTool(pageRead(), {})).valid).toBe(false);
    expect(pauses.at(-1)).toBe('target-missing');

    runtime.verifyTabs.mockResolvedValueOnce({
      tabs: [{ tabId: 7, status: 'untrustedWindow', page: PAGE_B }],
    } as never);
    expect((await internal.verifyExpectedNavigationForTool(pageRead(), {})).valid).toBe(false);
    expect(pauses.at(-1)).toBe('target-unverified');

    runtime.verifyTabs.mockResolvedValueOnce({
      tabs: [{ tabId: 7, status: 'restricted', page: PAGE_B }],
    } as never);
    expect((await internal.verifyExpectedNavigationForTool(pageRead(), {})).valid).toBe(false);
    expect(pauses.at(-1)).toBe('restricted-page');

    runtime.verifyTabs.mockResolvedValueOnce({
      tabs: [{ tabId: 7, status: 'valid', page: { ...PAGE_B, windowId: 9 } }],
    } as never);
    expect((await internal.verifyExpectedNavigationForTool(pageRead(), {})).valid).toBe(false);
    expect(pauses.at(-1)).toBe('target-moved');

    // 同站目标匹配且无跨站：核验通过
    internal.expectedNavigation = createExpectedNavigation({
      tabId: 7,
      windowId: 1,
      fromUrl: PAGE_B.url,
      toUrl: PAGE_B.url,
      toolName: 'tab_navigate',
      requestedAt: 1,
    });
    runtime.verifyTabs.mockResolvedValue({
      tabs: [{ tabId: 7, status: 'valid', page: PAGE_B }],
    });
    expect(await internal.verifyExpectedNavigationForTool(pageRead(), {})).toEqual({
      valid: true,
    });
  });

  it('续跑提示展示低敏最后步骤与脱敏目标，不注入页面正文', async () => {
    const adapter = new ToolLoopAdapter(
      createMockToolRegistry([pageRead()]),
      createMockGuardrail(),
      createMockConversationManager(),
      PROVIDER,
      'test-model',
    );
    mockState.stream.mockResolvedValueOnce({
      stream: (async function* () {})(),
      finalStep: Promise.resolve({ text: '继续', usage: { inputTokens: 1, outputTokens: 1 } }),
      usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    });
    const expected = createExpectedNavigation({
      tabId: 7,
      windowId: 1,
      fromUrl: 'https://shop-a.test/private?token=old',
      toUrl: 'https://shop-b.test/item?token=secret',
      toolName: 'tab_navigate',
      requestedAt: 1,
    })!;
    await adapter.run({
      ...basicInput,
      continuation: {
        previous: {
          completedToolCalls: 1,
          lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
          expectedNavigation: expected,
        },
      },
    });
    const streamOptions = mockState.stream.mock.calls.at(-1)?.[0] as {
      messages: Array<{ role: string; content: unknown }>;
    };
    const msg = streamOptions.messages.find(
      (m) => m.role === 'system' && String(m.content).includes('任务只读续跑'),
    );
    expect(String(msg?.content)).toContain('最后完成步骤：tab_navigate（navigation）');
    expect(String(msg?.content)).toContain('预期导航目标（脱敏）：https://shop-b.test/item');
    expect(String(msg?.content)).not.toContain('secret');
    expect(String(msg?.content)).not.toContain('token');
    expect(String(msg?.content)).toContain('page_snapshot');
  });
});

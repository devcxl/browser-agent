import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AgentPlan, ProviderConfig } from '@/shared/types';

// 计划批准后应自动续跑：不要求用户再发一条“已批准”，也不新增用户消息。

const holders = vi.hoisted(() => {
  const store = { get: vi.fn(), set: vi.fn() };
  return {
    store,
    chat: {
      create: vi.fn(),
      activeId: 'conv-1' as string | null,
      list: [{ id: 'conv-1', title: '会话 1', updatedAt: 1 }],
    },
    agent: {
      run: vi.fn(async () => {}),
      status: 'idle' as string,
      runningConversationId: null as string | null,
      hasControl: true,
      attachedConversationId: 'conv-1' as string | null | undefined,
    },
    updatePlan: vi.fn(async () => 'conv-1' as string | null),
    markPlanConsumed: vi.fn(),
    messages: [] as Array<Record<string, unknown>>,
    browser: {
      local: { get: vi.fn(), set: vi.fn(), remove: vi.fn(), clear: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      storage: {} as Record<string, unknown>,
    },
  };
});

vi.mock('@/shared/storage', () => ({
  ConfigStore: {
    getInstance: vi.fn(() => ({
      get: holders.store.get,
      set: holders.store.set,
      onChange: vi.fn(() => () => {}),
    })),
    resetInstance: vi.fn(),
  },
  SkillStore: {
    getInstance: vi.fn(() => ({
      getAll: vi.fn().mockResolvedValue([]),
      getEnabled: vi.fn().mockResolvedValue([]),
      loadReady: vi.fn().mockResolvedValue([]),
      getSubscriptions: vi.fn().mockResolvedValue([]),
      onChange: vi.fn(() => () => {}),
    })),
    resetInstance: vi.fn(),
  },
  SkillSubscriptionStore: {
    getInstance: vi.fn(() => ({
      getAll: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue(undefined),
      add: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(undefined),
      onChange: vi.fn(() => () => {}),
    })),
    resetInstance: vi.fn(),
  },
}));

vi.mock('@/provider/provider-catalog', () => ({
  ProviderCatalog: {
    getInstance: vi.fn(() => ({
      migrateProviderConfig: vi.fn((p: ProviderConfig) => p),
      getProviderList: vi.fn().mockResolvedValue([]),
      getProvider: vi.fn().mockResolvedValue(null),
    })),
  },
}));

vi.mock('@/provider/language-model', () => ({
  createLanguageModel: vi.fn().mockResolvedValue({}),
}));

vi.mock('../theme', () => ({ applyTheme: vi.fn() }));

vi.mock('../hooks/usePageTarget', () => ({
  usePageTarget: () => ({
    currentPage: null,
    target: null,
    verification: null,
    candidates: [],
    loading: false,
    errorKey: null,
    refresh: vi.fn(),
    selectTab: vi.fn(),
    useCurrentPage: vi.fn(),
    locate: vi.fn(),
    clearTarget: vi.fn(),
    resolveForRun: vi.fn(async () => null),
    adoptTarget: vi.fn(async () => true),
    reportError: vi.fn(),
    promoteDraftTarget: vi.fn(),
  }),
}));

vi.mock('../hooks/useSplitHandoff', () => ({
  useSplitHandoff: () => ({
    handoff: null,
    pair: null,
    canReturn: false,
    busy: false,
    pending: false,
    noticeKey: null,
    pendingInput: null,
    returnToWidget: vi.fn(async () => true),
    dismiss: vi.fn(),
  }),
}));

vi.mock('../hooks/useWidgetSplitExpand', () => ({
  useWidgetSplitExpand: () => ({
    capability: { supported: true },
    canExpand: true,
    busy: false,
    noticeKey: null,
    expand: vi.fn(async () => true),
    dismiss: vi.fn(),
  }),
}));

vi.mock('../ChatContext', async () => {
  const actual = await vi.importActual<typeof import('../ChatContext')>('../ChatContext');
  return {
    ...actual,
    useChat: vi.fn(() => ({
      conversations: {
        list: holders.chat.list,
        activeId: holders.chat.activeId,
        loading: false,
        error: null,
        create: holders.chat.create,
        select: vi.fn(),
        remove: vi.fn(),
        rename: vi.fn(),
        refresh: vi.fn(),
        recordSiteHint: vi.fn(),
      },
      agent: {
        status: holders.agent.status,
        error: null,
        run: holders.agent.run,
        abort: vi.fn(),
        takeControl: vi.fn(async () => true),
        hasControl: holders.agent.hasControl,
        setCallbacks: vi.fn(),
        resolveConfirm: vi.fn(),
        resolveDataGrant: vi.fn(),
        resolveHandover: vi.fn(),
        focusHandoverTab: vi.fn().mockResolvedValue(true),
        openSource: vi.fn().mockResolvedValue(true),
        setApprovedPlan: vi.fn(),
        closeWorkspaceTabs: vi.fn().mockResolvedValue(null),
        collapseWorkspaceGroup: vi.fn().mockResolvedValue(null),
        restoreWorkspace: vi.fn().mockResolvedValue(null),
        runningConversationId: holders.agent.runningConversationId,
        lastRunOutcome: undefined,
        runPageTarget: null,
        attachedConversationId: holders.agent.attachedConversationId,
        historyRevision: 0,
      },
      messages: holders.messages,
      messagesLoading: false,
      messagesError: null,
      tokenUsage: { prompt: 0, completion: 0 },
      confirmRequest: null,
      dataGrantRequest: null,
      handoverRequest: null,
      workspace: null,
      conversationStatuses: {},
      addMessage: vi.fn(),
      resolveConfirm: vi.fn(),
      resolveDataGrant: vi.fn(),
      resolveHandover: vi.fn(),
      focusHandoverTab: vi.fn(),
      closeWorkspaceTabs: vi.fn(),
      collapseWorkspaceGroup: vi.fn(),
      openSource: vi.fn(),
      updatePlan: holders.updatePlan,
      markPlanConsumed: holders.markPlanConsumed,
      resolveUsableApprovedPlan: vi.fn(async () => undefined),
      applyTabClassification: vi.fn(),
      dismissTabClassification: vi.fn(),
    })),
  };
});

import App from '../App';
import { createI18nMock } from '@/test/i18n-mock';

function completeProvider(): ProviderConfig {
  return {
    id: 'p-complete',
    name: 'Test Provider',
    api: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    npm: '@ai-sdk/openai-compatible',
    isLocal: false,
    models: {
      m1: {
        id: 'm1',
        name: 'Model 1',
        limit: { context: 32768, output: 8192 },
        defaults: { maxOutputTokens: 4096 },
        tool_call: true,
        reasoning: false,
      },
    },
    defaultModelId: 'm1',
  };
}

function makePlan(overrides: Partial<AgentPlan> = {}): AgentPlan {
  return {
    id: 'plan-1',
    goal: '整理标签页',
    sites: ['example.com'],
    allowedTools: ['tabs_close'],
    steps: [{ description: '关闭多余标签页', tool: 'tabs_close', sideEffect: 'write' }],
    expectedChanges: ['关闭 2 个标签页'],
    status: 'proposed',
    createdAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState(null, '', '/');
  holders.chat.activeId = 'conv-1';
  holders.chat.list = [{ id: 'conv-1', title: '会话 1', updatedAt: 1 }];
  holders.agent.status = 'idle';
  holders.agent.runningConversationId = null;
  holders.agent.hasControl = true;
  holders.agent.attachedConversationId = 'conv-1';
  holders.agent.run = vi.fn(async () => {});
  holders.updatePlan = vi.fn(async () => 'conv-1');
  holders.markPlanConsumed = vi.fn();
  holders.messages = [
    {
      id: 'plan-1',
      role: 'tool',
      content: 'task_propose_plan',
      timestamp: 1,
      status: 'complete',
      plan: makePlan(),
    },
  ];
  holders.browser.storage = {
    providers: [completeProvider()],
    agentSettings: { maxToolRounds: 10, contextWindowTokens: 128000, systemPrompt: '' },
    expertModeSettings: { enabled: false, switches: {} },
    jevSettings: { enabled: false, apiKey: '' },
    webmcpSettings: { enabled: false, allowedOrigins: [] },
    sitePolicy: { version: 1, sites: {} },
    preferences: { theme: 'system', readOnlyMode: false },
  };
  holders.store.get.mockImplementation(async (key: string) => holders.browser.storage[key]);
  holders.store.set.mockImplementation(async (key: string, value: unknown) => {
    holders.browser.storage[key] = value;
  });
  holders.browser.local.get.mockImplementation(
    async (keys: string | string[] | Record<string, unknown> | null) => {
      if (keys === null) return { ...holders.browser.storage };
      const list = Array.isArray(keys) ? keys : [keys as string];
      return Object.fromEntries(
        list
          .filter((key) => key in holders.browser.storage)
          .map((key) => [key, holders.browser.storage[key]]),
      );
    },
  );
  holders.browser.local.set.mockImplementation(async (items: Record<string, unknown>) => {
    Object.assign(holders.browser.storage, items);
  });
  vi.stubGlobal('browser', {
    storage: { local: holders.browser.local, onChanged: holders.browser.onChanged },
    i18n: createI18nMock('zh-CN'),
  });
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('计划批准后自动续跑', () => {
  it('空闲时批准计划自动启动续跑：不新增用户消息并携带已批准计划', async () => {
    const user = userEvent.setup();
    render(<App />);
    const approve = await screen.findByTestId('plan-approve');

    await user.click(approve);

    await waitFor(() => expect(holders.agent.run).toHaveBeenCalledTimes(1));
    const args = holders.agent.run.mock.calls[0] as unknown[];
    const approvedPlan = expect.objectContaining({
      id: 'plan-1',
      status: 'approved',
    });
    expect(args[0]).toBe('conv-1');
    expect(args[1]).toBe('');
    expect(args[6]).toEqual(approvedPlan);
    expect(args[10]).toEqual({
      previous: { completedToolCalls: 0 },
      approvedPlan: expect.objectContaining({ id: 'plan-1', status: 'approved' }),
    });

    // 运行结束时通过回调标记计划已消费
    (args[7] as () => void)();
    expect(holders.markPlanConsumed).toHaveBeenCalledWith('plan-1');
  });

  it('活动运行中批准先同步计划，运行结束后补发续跑', async () => {
    holders.agent.status = 'running';
    holders.agent.runningConversationId = 'conv-1';
    const user = userEvent.setup();
    const { rerender } = render(<App />);
    const approve = await screen.findByTestId('plan-approve');

    await user.click(approve);

    await waitFor(() => expect(holders.updatePlan).toHaveBeenCalledTimes(1));
    expect(holders.agent.run).not.toHaveBeenCalled();

    // 当前运行结束：补发计划续跑，避免计划被提前消费或漏跑
    holders.agent.status = 'idle';
    holders.agent.runningConversationId = null;
    rerender(<App />);

    await waitFor(() => expect(holders.agent.run).toHaveBeenCalledTimes(1));
    const args = holders.agent.run.mock.calls[0] as unknown[];
    expect(args[1]).toBe('');
    expect(args[10]).toEqual({
      previous: { completedToolCalls: 0 },
      approvedPlan: expect.objectContaining({ id: 'plan-1', status: 'approved' }),
    });
  });

  it('非操作端不触发自动续跑', async () => {
    holders.agent.hasControl = false;
    render(<App />);

    // 非操作端不提供计划操作入口
    await waitFor(() => expect(screen.queryByTestId('plan-approve')).toBeNull());
    expect(holders.updatePlan).not.toHaveBeenCalled();
    expect(holders.agent.run).not.toHaveBeenCalled();
  });
});

import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '@/shared/types';
import type { PageTargetBinding } from '@/shared/types/page-target';

// 经过真实 ChatLayout/App 的操作端交接与队列/派发控制权回归测试。

const holders = vi.hoisted(() => {
  const store = { get: vi.fn(), set: vi.fn() };
  return {
    store,
    resolveForRun: vi.fn(async (_conversationId: string) => null as PageTargetBinding | null),
    pageTargetVerifying: false,
    chat: {
      activeId: 'conv-1' as string | null,
      list: [] as Array<{ id: string; title: string; updatedAt: number }>,
      create: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
      rename: vi.fn(),
      refresh: vi.fn(),
    },
    agent: {
      status: 'running' as 'idle' | 'running',
      error: null as string | null,
      run: vi.fn(),
      abort: vi.fn(),
      takeControl: vi.fn(),
      hasControl: false,
      runningConversationId: 'conv-1' as string | null,
      lastRunOutcome: undefined,
    },
    messages: [] as Array<{ id: string; role: 'user' | 'assistant'; content: string }>,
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
    verifying: holders.pageTargetVerifying,
    errorKey: null,
    refresh: vi.fn(),
    selectTab: vi.fn(),
    useCurrentPage: vi.fn(),
    locate: vi.fn(),
    clearTarget: vi.fn(),
    resolveForRun: holders.resolveForRun,
    reportError: vi.fn(),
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
        select: holders.chat.select,
        remove: holders.chat.remove,
        rename: holders.chat.rename,
        refresh: holders.chat.refresh,
        recordSiteHint: vi.fn(),
      },
      agent: {
        status: holders.agent.status,
        error: holders.agent.error,
        run: holders.agent.run,
        abort: holders.agent.abort,
        takeControl: holders.agent.takeControl,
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
        runningConversationId: holders.agent.runningConversationId,
        lastRunOutcome: holders.agent.lastRunOutcome,
        runPageTarget: null,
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
      updatePlan: vi.fn(),
      markPlanConsumed: vi.fn(),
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  holders.chat.activeId = 'conv-1';
  holders.chat.list = [{ id: 'conv-1', title: '会话 1', updatedAt: 1 }];
  holders.agent.status = 'running';
  holders.agent.runningConversationId = 'conv-1';
  holders.agent.hasControl = false;
  holders.pageTargetVerifying = false;
  holders.agent.takeControl = vi.fn(async () => {
    holders.agent.hasControl = true;
    return true;
  });
  holders.messages = [{ id: 'm1', role: 'user', content: '先看这个任务' }];
  holders.resolveForRun = vi.fn(async () => null);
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
    i18n: createI18nMock('en-US'),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderChat() {
  render(<App />);
  return screen.findByTestId('message-input');
}

describe('App 操作端交接与派发控制', () => {
  it('非操作端点击「在此接管操作」会实际调用 takeControl 并恢复可操作', async () => {
    const input = await renderChat();
    const button = await screen.findByTestId('take-control-button');
    expect(button).toBeEnabled();
    expect(input).toBeDisabled();

    await userEvent.click(button);

    await waitFor(() => expect(holders.agent.takeControl).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('take-control-button')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('message-input')).not.toBeDisabled());
  });

  it('嵌入浮窗失权时在单行头部下方展示接管横幅，点击后恢复控制权', async () => {
    window.history.replaceState(null, '', '/?embedded=1');
    try {
      const input = await renderChat();
      const header = await screen.findByTestId('embedded-header');
      const banner = await screen.findByTestId('embedded-control-banner');
      expect(header.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByTestId('chat-header')).toBeNull();
      const button = screen.getByTestId('take-control-button');
      expect(button).toBeEnabled();
      expect(input).toBeDisabled();

      await userEvent.click(button);
      await waitFor(() => expect(holders.agent.takeControl).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByTestId('embedded-control-banner')).toBeNull());
      await waitFor(() => expect(screen.getByTestId('message-input')).not.toBeDisabled());
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('失权时暂停保留排队消息，恢复控制权后才出队派发', async () => {
    holders.agent.hasControl = true;
    const input = await renderChat();
    await userEvent.type(input, '排队消息{Enter}');
    await waitFor(() => expect(screen.getByTestId('queued-messages-chip')).toBeInTheDocument());
    expect(holders.agent.run).not.toHaveBeenCalled();

    // 运行结束且控制权已转走：触发重渲染后队列仍保留、不自动派发
    holders.agent.status = 'idle';
    holders.agent.runningConversationId = null;
    holders.agent.hasControl = false;
    await userEvent.click(screen.getByTestId('export-button'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(holders.agent.run).not.toHaveBeenCalled();
    expect(screen.getByTestId('queued-messages-chip')).toBeInTheDocument();

    // 恢复控制权后重新出队
    holders.agent.hasControl = true;
    await userEvent.click(screen.getByTestId('export-button'));
    await waitFor(() => expect(holders.agent.run).toHaveBeenCalledTimes(1));
    expect(holders.agent.run.mock.calls[0]?.[1]).toBe('排队消息');
  });

  it('目标核验期间禁用输入，阻止使用旧目标发起新运行', async () => {
    holders.agent.status = 'idle';
    holders.agent.runningConversationId = null;
    holders.agent.hasControl = true;
    holders.pageTargetVerifying = true;
    const input = await renderChat();
    expect(input).toBeDisabled();
    expect(holders.resolveForRun).not.toHaveBeenCalled();

    holders.pageTargetVerifying = false;
    await userEvent.click(screen.getByTestId('export-button'));
    await waitFor(() => expect(screen.getByTestId('message-input')).not.toBeDisabled());
  });

  it('异步目标核验完成后失权则不再调用 agent.run', async () => {
    holders.agent.status = 'idle';
    holders.agent.runningConversationId = null;
    holders.agent.hasControl = true;
    const target = deferred<PageTargetBinding | null>();
    holders.resolveForRun = vi.fn(async () => target.promise);
    const input = await renderChat();
    await userEvent.type(input, '发送{Enter}');
    await waitFor(() => expect(holders.resolveForRun).toHaveBeenCalled());

    // 核验期间失权，触发重渲染更新最新控制权
    holders.agent.hasControl = false;
    await userEvent.click(screen.getByTestId('export-button'));
    await act(async () => {
      target.resolve(null);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(holders.agent.run).not.toHaveBeenCalled();
  });
});

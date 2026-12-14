import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '@/shared/types';

// 首次发送、尚无 activeId：App 必须先创建会话再派发。
// 创建失败时输入框必须保留草稿（及 @ 选择），创建成功后才清空。

const holders = vi.hoisted(() => {
  const store = { get: vi.fn(), set: vi.fn() };
  return {
    store,
    chat: {
      create: vi.fn(),
      activeId: null as string | null,
    },
    agent: {
      run: vi.fn(),
      status: 'idle' as 'idle' | 'running',
      runningConversationId: null as string | null,
    },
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

vi.mock('../ChatContext', async () => {
  const actual = await vi.importActual<typeof import('../ChatContext')>('../ChatContext');
  return {
    ...actual,
    useChat: vi.fn(() => ({
      conversations: {
        list: [],
        activeId: holders.chat.activeId,
        loading: false,
        error: null,
        create: holders.chat.create,
        select: vi.fn(),
        remove: vi.fn(),
        rename: vi.fn(),
        refresh: vi.fn(),
      },
      agent: {
        status: holders.agent.status,
        error: null,
        run: holders.agent.run,
        abort: vi.fn(),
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
        lastRunOutcome: undefined,
      },
      messages: [],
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
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function inputValue(): string {
  return (screen.getByTestId('message-input') as HTMLTextAreaElement).value;
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  holders.chat.activeId = null;
  holders.agent.status = 'idle';
  holders.agent.runningConversationId = null;
  holders.browser.storage = {
    providers: [completeProvider()],
    agentSettings: { maxToolRounds: 10, contextWindowTokens: 128000, systemPrompt: '' },
    expertModeSettings: { enabled: false, switches: {} },
    preferences: { theme: 'system', sidebarExpanded: true, readOnlyMode: false },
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

async function renderAndType(text: string) {
  render(<App />);
  const input = await screen.findByTestId('message-input');
  await userEvent.type(input, text);
  return input;
}

describe('首次发送（尚无会话）', () => {
  it('创建失败时保留草稿，不产生未处理的 rejection', async () => {
    const pending = deferred<string>();
    holders.chat.create.mockReturnValue(pending.promise);

    await renderAndType('首条问题');
    await userEvent.click(screen.getByTestId('send-button'));

    // 等待受理期间不清空
    expect(inputValue()).toBe('首条问题');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => {
      pending.reject(new Error('db unavailable'));
    });
    await waitFor(() => expect(warn).toHaveBeenCalled());
    warn.mockRestore();

    expect(inputValue()).toBe('首条问题');
  });

  it('创建成功后才清空草稿', async () => {
    const pending = deferred<string>();
    holders.chat.create.mockReturnValue(pending.promise);

    await renderAndType('首条问题');
    await userEvent.click(screen.getByTestId('send-button'));
    expect(inputValue()).toBe('首条问题');

    await act(async () => {
      pending.resolve('conv-new');
    });

    await waitFor(() => expect(inputValue()).toBe(''));
  });
  it('快速双击首次发送只创建一个会话并只派发一次', async () => {
    const pending = deferred<string>();
    holders.chat.create.mockReturnValue(pending.promise);

    await renderAndType('首条问题');
    await userEvent.dblClick(screen.getByTestId('send-button'));

    expect(holders.chat.create).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve('conv-new');
    });
    await waitFor(() => expect(holders.agent.run).toHaveBeenCalledTimes(1));
    expect(inputValue()).toBe('');
  });

  it('已有会话运行中发送进入排队而不是丢弃', async () => {
    holders.chat.activeId = 'conv-existing';
    holders.agent.status = 'running';
    holders.agent.runningConversationId = 'conv-existing';

    const input = await renderAndType('追问');
    await userEvent.type(input, '{Enter}');

    expect(holders.agent.run).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('queued-messages-chip')).toBeInTheDocument());
  });
});

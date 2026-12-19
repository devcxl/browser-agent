import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '@/shared/types';

const holders = vi.hoisted(() => {
  const store = { get: vi.fn(), set: vi.fn() };
  return {
    store,
    resolveForRun: vi.fn(async () => null),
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
      status: 'idle' as string,
      error: null as string | null,
      run: vi.fn(),
      abort: vi.fn(),
      takeControl: vi.fn(async () => true),
      hasControl: true,
      runningConversationId: null as string | null,
      lastRunOutcome: undefined,
      attachedConversationId: 'conv-1' as string | null | undefined,
    },
    messages: [] as Array<{ id: string; role: 'user' | 'assistant'; content: string }>,
    confirmRequest: null as Record<string, unknown> | null,
    dataGrantRequest: null as Record<string, unknown> | null,
    handoverRequest: null as Record<string, unknown> | null,
    resolveConfirm: vi.fn(),
    resolveDataGrant: vi.fn(),
    resolveHandover: vi.fn(),
    widgetExpand: {
      capability: { supported: true } as { supported: boolean } | null,
      canExpand: true,
      busy: false,
      noticeKey: null as string | null,
      expand: vi.fn(async () => true),
      dismiss: vi.fn(),
    },
    splitHandoff: {
      handoff: null as Record<string, unknown> | null,
      pair: null as Record<string, unknown> | null,
      canReturn: false,
      busy: false,
      pending: false,
      noticeKey: null as string | null,
      pendingInput: null as Record<string, unknown> | null,
      returnToWidget: vi.fn(async () => true),
      dismiss: vi.fn(),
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
    resolveForRun: holders.resolveForRun,
    adoptTarget: vi.fn(async () => true),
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
        resolveConfirm: holders.resolveConfirm,
        resolveDataGrant: holders.resolveDataGrant,
        resolveHandover: holders.resolveHandover,
        focusHandoverTab: vi.fn().mockResolvedValue(true),
        openSource: vi.fn().mockResolvedValue(true),
        setApprovedPlan: vi.fn(),
        closeWorkspaceTabs: vi.fn().mockResolvedValue(null),
        collapseWorkspaceGroup: vi.fn().mockResolvedValue(null),
        runningConversationId: holders.agent.runningConversationId,
        lastRunOutcome: holders.agent.lastRunOutcome,
        runPageTarget: null,
        attachedConversationId: holders.agent.attachedConversationId,
      },
      messages: holders.messages,
      messagesLoading: false,
      messagesError: null,
      tokenUsage: { prompt: 0, completion: 0 },
      confirmRequest: holders.confirmRequest,
      dataGrantRequest: holders.dataGrantRequest,
      handoverRequest: holders.handoverRequest,
      workspace: null,
      conversationStatuses: {},
      addMessage: vi.fn(),
      resolveConfirm: holders.resolveConfirm,
      resolveDataGrant: holders.resolveDataGrant,
      resolveHandover: holders.resolveHandover,
      focusHandoverTab: vi.fn(),
      closeWorkspaceTabs: vi.fn(),
      collapseWorkspaceGroup: vi.fn(),
      openSource: vi.fn(),
      updatePlan: vi.fn(),
      markPlanConsumed: vi.fn(),
      resolveUsableApprovedPlan: vi.fn(async () => undefined),
    })),
  };
});

vi.mock('../components/SettingsPanel', () => ({
  SettingsPanel: (props: {
    onProviderDraftChange?: (hasDraft: boolean) => void;
    leaveBlocked?: string | null;
  }) => (
    <div data-testid="mock-settings-panel">
      <button
        type="button"
        data-testid="mock-provider-draft"
        onClick={() => props.onProviderDraftChange?.(true)}
      >
        draft
      </button>
      <button
        type="button"
        data-testid="mock-provider-clear"
        onClick={() => props.onProviderDraftChange?.(false)}
      >
        clear
      </button>
      <span data-testid="mock-leave-blocked">{props.leaveBlocked ?? ''}</span>
    </div>
  ),
}));

vi.mock('../hooks/useWidgetSplitExpand', () => ({
  useWidgetSplitExpand: () => holders.widgetExpand,
}));

vi.mock('../hooks/useSplitHandoff', () => ({
  useSplitHandoff: () => holders.splitHandoff,
}));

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
  holders.messages = [];
  holders.confirmRequest = null;
  holders.dataGrantRequest = null;
  holders.handoverRequest = null;
  holders.resolveConfirm = vi.fn();
  holders.resolveDataGrant = vi.fn();
  holders.resolveHandover = vi.fn();
  holders.widgetExpand.capability = { supported: true };
  holders.widgetExpand.canExpand = true;
  holders.widgetExpand.busy = false;
  holders.widgetExpand.noticeKey = null;
  holders.widgetExpand.expand = vi.fn(async () => true);
  holders.splitHandoff.handoff = null;
  holders.splitHandoff.pair = null;
  holders.splitHandoff.canReturn = false;
  holders.splitHandoff.busy = false;
  holders.splitHandoff.pending = false;
  holders.splitHandoff.noticeKey = null;
  holders.splitHandoff.pendingInput = null;
  holders.splitHandoff.returnToWidget = vi.fn(async () => true);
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

describe('App 分屏交接与审批弹窗协作（#450 审查修复）', () => {
  it('审批弹窗中的显式交接入口只触发交接，不批准/拒绝当前请求', async () => {
    window.history.replaceState(null, '', '/?embedded=1&ws=tok');
    holders.agent.status = 'running';
    holders.agent.runningConversationId = 'conv-1';
    holders.agent.hasControl = true;
    holders.confirmRequest = {
      toolName: 'tabs_remove',
      params: {},
      affectedObjects: [],
      warnings: [],
      pendingRequestId: 'pending-1',
    };
    const user = userEvent.setup();
    render(<App />);
    const action = await screen.findByTestId('confirm-handoff-action');
    expect(action).toHaveTextContent('展开到主界面');
    await user.click(action);
    await waitFor(() => expect(holders.widgetExpand.expand).toHaveBeenCalledTimes(1));
    expect(holders.resolveConfirm).not.toHaveBeenCalled();
    expect(holders.widgetExpand.expand).toHaveBeenCalledWith('conv-1', undefined);
    // 交接成功后旧浮窗视图暂停，不产生第二个可操作端
    expect(await screen.findByTestId('widget-handed-off-to-main')).toBeDefined();
  });

  it('主界面数据授权弹窗中的返回悬浮聊天入口不授权/拒绝当前请求', async () => {
    holders.splitHandoff.canReturn = true;
    holders.agent.status = 'running';
    holders.agent.runningConversationId = 'conv-1';
    holders.dataGrantRequest = {
      providerId: 'p1',
      providerName: 'Remote',
      sensitivity: 'sensitive',
      reason: '需授权',
      purpose: 'tool',
      pendingRequestId: 'grant-1',
    };
    const user = userEvent.setup();
    render(<App />);
    const action = await screen.findByTestId('data-grant-handoff-action');
    expect(action).toHaveTextContent('返回悬浮聊天');
    await user.click(action);
    await waitFor(() => expect(holders.splitHandoff.returnToWidget).toHaveBeenCalledTimes(1));
    expect(holders.resolveDataGrant).not.toHaveBeenCalled();
    expect(screen.getByTestId('data-grant-dialog')).toBeDefined();
  });

  it('主界面恢复交接临时输入：首页/会话草稿进入输入框，排队消息按 ID 恢复且保持排队', async () => {
    holders.agent.status = 'running';
    holders.agent.runningConversationId = 'conv-1';
    holders.messages = [{ id: 'm1', role: 'user', content: '历史' }];
    holders.splitHandoff.pendingInput = {
      homeDraft: { conversationId: 'conv-1', text: '交接草稿' },
      queue: [{ id: 'q-restored', conversationId: 'conv-1', text: '交接排队消息' }],
    };
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('message-input')).toHaveValue('交接草稿'));
    await waitFor(() =>
      expect(screen.getByTestId('queued-messages-chip')).toHaveTextContent('1'),
    );
  });

  it('浮窗设置页存在未保存 Provider 草稿时，离开设置前被离开校验阻止并保留界面', async () => {
    window.history.replaceState(null, '', '/?embedded=1&ws=tok');
    const user = userEvent.setup();
    render(<App />);
    // 嵌入模式锁定抽屉：先打开抽屉再进入设置
    await user.click(await screen.findByTestId('drawer-toggle'));
    await user.click(await screen.findByTestId('settings-button'));
    expect(await screen.findByTestId('mock-settings-panel')).toBeDefined();
    // 设置模式单行头部保留分类标题与保存操作，隐藏展开按钮
    expect(screen.getByTestId('embedded-title')).toHaveTextContent('外观');
    expect(screen.queryByTestId('embedded-expand-button')).toBeNull();

    await user.click(screen.getByTestId('mock-provider-draft'));
    await user.click(screen.getByTestId('settings-return-button'));
    await waitFor(() =>
      expect(screen.getByTestId('mock-leave-blocked').textContent).toBe('providerDraft'),
    );
    expect(screen.getByTestId('mock-settings-panel')).toBeDefined();

    await user.click(screen.getByTestId('mock-provider-clear'));
    await user.click(screen.getByTestId('settings-return-button'));
    await waitFor(() => expect(screen.queryByTestId('mock-settings-panel')).toBeNull());
  });
});

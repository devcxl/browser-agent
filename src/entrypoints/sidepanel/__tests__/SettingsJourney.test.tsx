import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '@/shared/types';
import { Database } from '@/shared/db/database';
import { ConversationManager } from '@/conversation';
import { createI18nMock } from '@/test/i18n-mock';

// 设置与聊天共处一个扩展视图：进入设置不得卸载聊天、重选会话、取消运行，
// 返回后仍停在原会话、草稿与阅读位置所在的消息流。

const holders = vi.hoisted(() => {
  const store = { get: vi.fn(), set: vi.fn() };
  return {
    store,
    chat: {
      activeId: null as string | null,
      select: vi.fn(),
      list: [] as Array<{ id: string; title: string; updatedAt: number }>,
    },
    agent: {
      status: 'idle' as 'idle' | 'running',
      runningConversationId: null as string | null,
      abort: vi.fn(),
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
        create: vi.fn(),
        select: holders.chat.select,
        remove: vi.fn(),
        rename: vi.fn(),
        refresh: vi.fn(),
      },
      agent: {
        status: holders.agent.status,
        error: null,
        run: vi.fn(),
        abort: holders.agent.abort,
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
      messages: holders.messages,
      messagesLoading: false,
      messagesError: null,
      tokenUsage: { prompt: 1200, completion: 300 },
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

const db = Database.getInstance();
const manager = new ConversationManager(db);
const createdIds: string[] = [];

function inputValue(): string {
  return (screen.getByTestId('message-input') as HTMLTextAreaElement).value;
}

beforeEach(async () => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  holders.chat.select.mockClear();
  holders.agent.abort.mockClear();
  holders.agent.status = 'idle';
  holders.agent.runningConversationId = null;

  const conversation = await manager.create('挑选相机');
  createdIds.push(conversation.id);
  holders.chat.activeId = conversation.id;
  holders.chat.list = [{ id: conversation.id, title: '挑选相机', updatedAt: Date.now() }];
  holders.messages = [
    { id: 'm1', role: 'user', content: '这两台相机怎么选？' },
    { id: 'm2', role: 'assistant', content: '先看传感器尺寸和机身重量。' },
  ];

  holders.browser.storage = {
    providers: [completeProvider()],
    agentSettings: { maxToolRounds: 10, contextWindowTokens: 128000, systemPrompt: '' },
    expertModeSettings: { enabled: false, switches: {} },
    jevSettings: { enabled: false, apiKey: '' },
    webmcpSettings: { enabled: false, allowedOrigins: [] },
    sitePolicy: { version: 1, sites: {} },
    preferences: { theme: 'system', language: 'zh-CN', readOnlyMode: false },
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
    i18n: createI18nMock(),
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(createdIds.splice(0).map((id) => manager.delete(id)));
});

async function renderChatWithDraft() {
  render(<App />);
  const input = await screen.findByTestId('message-input');
  await waitFor(() => expect(input).not.toBeDisabled());
  await userEvent.type(input, '帮我比一下重量');
  expect(inputValue()).toBe('帮我比一下重量');
  return input;
}

async function openSettings() {
  await userEvent.click(screen.getByTestId('settings-button'));
  await screen.findByTestId('settings-panel');
}

describe('设置与聊天共用主界面', () => {
  it('进入设置保留原会话、草稿与消息流，返回后仍可继续编辑', async () => {
    await renderChatWithDraft();
    const conversationId = holders.chat.activeId;

    await openSettings();

    // 左栏换成四组十项，底部返回会话；中栏为外观分类
    expect(screen.getByTestId('settings-nav')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^settings-.*-tab$/)).toHaveLength(10);
    expect(screen.getByTestId('settings-return-button')).toHaveTextContent('返回会话');
    expect(screen.getByTestId('chat-header-title')).toHaveTextContent('外观');

    // 聊天区没有卸载：消息流、输入框与草稿仍在 DOM 中，仅被设置覆盖并 inert
    expect(screen.getByTestId('chat-scroll-container')).toBeInTheDocument();
    expect(screen.getByText('这两台相机怎么选？')).toBeInTheDocument();
    expect(inputValue()).toBe('帮我比一下重量');

    // 切换分类只换中栏内容，不改变会话
    await userEvent.click(screen.getByTestId('settings-data-tab'));
    await waitFor(() => expect(screen.getByTestId('export-all-button')).toBeInTheDocument());
    expect(holders.chat.activeId).toBe(conversationId);
    expect(holders.chat.select).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('settings-return-button'));
    await waitFor(() => expect(screen.queryByTestId('settings-panel')).toBeNull());

    expect(holders.chat.activeId).toBe(conversationId);
    expect(holders.chat.select).not.toHaveBeenCalled();
    expect(holders.agent.abort).not.toHaveBeenCalled();
    expect(inputValue()).toBe('帮我比一下重量');
    expect(screen.getByText('先看传感器尺寸和机身重量。')).toBeInTheDocument();
  });

  it('在设置中保存只读/YOLO 后，聊天头部明确显示当前插件状态', async () => {
    await renderChatWithDraft();
    expect(screen.getByTestId('mode-status-standard')).toHaveTextContent('标准模式');

    await openSettings();
    await userEvent.click(screen.getByTestId('settings-agent-tab'));
    const readOnlySwitch = await screen.findByTestId('read-only-mode-switch');
    await userEvent.click(readOnlySwitch);
    await userEvent.click(screen.getByTestId('yolo-mode-switch'));
    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );

    await userEvent.click(screen.getByTestId('settings-return-button'));
    await waitFor(() => expect(screen.queryByTestId('settings-panel')).toBeNull());
    expect(screen.getByTestId('mode-status-read-only')).toHaveTextContent('只读模式');
    expect(screen.getByTestId('mode-status-yolo')).toHaveTextContent('YOLO 模式');
    expect(screen.queryByTestId('mode-status-standard')).toBeNull();
    expect(screen.queryByTestId('read-only-toggle')).toBeNull();
  });

  it('输入区单一语音入口与语音对话面板互斥', async () => {
    const instances: Array<{ start: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn> }> =
      [];
    class FakeSpeechRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      processLocally = false;
      onresult = null;
      onerror = null;
      onend = null;
      start = vi.fn();
      stop = vi.fn();
      abort = vi.fn();
      constructor() {
        instances.push(this as unknown as (typeof instances)[number]);
      }
    }
    vi.stubGlobal('webkitSpeechRecognition', FakeSpeechRecognition);
    const user = userEvent.setup();
    await renderChatWithDraft();

    // 头栏不再提供麦克风入口，语音入口只在输入区
    expect(screen.queryByTestId('voice-mode-button')).toBeNull();

    // 开始听写：浏览器识别会话启动
    await user.click(screen.getByTestId('mic-button'));
    await waitFor(() => expect(instances.length).toBeGreaterThan(0));
    expect(instances[0]!.start).toHaveBeenCalled();

    // 从语音菜单打开「语音对话」：取消进行中的听写，面板保持空闲不自动开麦
    await user.click(screen.getByTestId('voice-menu-button'));
    await user.click(screen.getByTestId('voice-conversation-option'));
    await waitFor(() => expect(screen.getByTestId('voice-mode-panel')).toBeInTheDocument());
    expect(instances[0]!.abort).toHaveBeenCalled();
    expect(screen.getByTestId('voice-mode-state')).toHaveTextContent('空闲');

    // 点击主麦克风开始听写：关闭语音对话面板
    await user.click(screen.getByTestId('mic-button'));
    await waitFor(() => expect(screen.queryByTestId('voice-mode-panel')).toBeNull());
    expect(instances.length).toBeGreaterThan(1);
  });

  it('运行中进入设置不取消运行，也不占用审批入口', async () => {
    holders.agent.status = 'running';
    holders.agent.runningConversationId = holders.chat.activeId;
    await renderChatWithDraft();

    await openSettings();
    expect(holders.agent.abort).not.toHaveBeenCalled();
    // 审批弹窗由外层独立渲染，设置只覆盖聊天区，不接收或代替确认动作
    expect(screen.getByTestId('settings-panel')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('settings-return-button'));
    await waitFor(() => expect(screen.queryByTestId('settings-panel')).toBeNull());
    expect(holders.agent.abort).not.toHaveBeenCalled();
  });

  it('嵌入浮窗即使宽度足够也锁定抽屉导航，Esc 只关抽屉不关浮窗，设置分类流程正常', async () => {
    window.history.replaceState(null, '', '/?embedded=1');
    try {
      await renderChatWithDraft();

      // 即使 jsdom 视口 1024px 也保持抽屉，不渲染常驻侧栏与第二行桌面头部
      expect(screen.getByTestId('embedded-header')).toBeInTheDocument();
      expect(screen.queryByTestId('chat-header')).toBeNull();
      expect(screen.queryByTestId('context-usage-ring')).toBeNull();
      expect(screen.queryByTestId('export-button')).toBeNull();
      expect(screen.queryByTestId('mode-status-standard')).toBeNull();
      const conversationNav = screen.getByTestId('conversation-nav');
      expect(conversationNav).toHaveAttribute('data-mode', 'drawer');
      expect(conversationNav).toHaveAttribute('aria-hidden', 'true');

      // 打开抽屉；Esc 只收起抽屉，浮窗聊天仍在
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      expect(conversationNav).not.toHaveAttribute('aria-hidden', 'true');
      await userEvent.keyboard('{Escape}');
      expect(conversationNav).toHaveAttribute('aria-hidden', 'true');
      expect(screen.getByTestId('message-input')).toBeInTheDocument();

      // 抽屉内进入设置：原地切换为设置分类列表，抽屉保持打开
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      await openSettings();
      expect(screen.getByTestId('settings-nav-shell')).toHaveAttribute('data-mode', 'drawer');
      expect(screen.getByTestId('settings-nav-shell')).not.toHaveAttribute('aria-hidden', 'true');
      // 设置模式单行头部：分类标题 + 保存操作，隐藏域名与展开按钮
      expect(screen.getByTestId('embedded-title')).toHaveTextContent('外观');
      expect(screen.queryByTestId('embedded-page')).toBeNull();
      expect(screen.queryByTestId('embedded-expand-button')).toBeNull();
      expect(screen.getByTestId('settings-save-button')).toBeInTheDocument();

      // 选择分类后抽屉收起，头部标题切到新分类
      await userEvent.click(screen.getByTestId('settings-agent-tab'));
      await waitFor(() =>
        expect(screen.getByTestId('settings-nav-shell')).toHaveAttribute('aria-hidden', 'true'),
      );
      expect(screen.getByTestId('embedded-title')).toHaveTextContent('Agent');

      // 再打开抽屉返回聊天：设置关闭、抽屉收起
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      await userEvent.click(screen.getByTestId('settings-return-button'));
      await waitFor(() => expect(screen.queryByTestId('settings-panel')).toBeNull());
      expect(screen.queryByTestId('settings-nav-shell')).toBeNull();
      expect(screen.getByTestId('conversation-nav')).toHaveAttribute('aria-hidden', 'true');
      expect(screen.getByTestId('embedded-title')).toHaveTextContent('挑选相机');

      // 选择会话后抽屉收起
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      expect(screen.getByTestId('conversation-nav')).not.toHaveAttribute('aria-hidden', 'true');
      await userEvent.click(screen.getByTestId('conversation-item'));
      await waitFor(() =>
        expect(screen.getByTestId('conversation-nav')).toHaveAttribute('aria-hidden', 'true'),
      );
      // 新建会话后抽屉收起
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      await userEvent.click(screen.getByTestId('new-conversation-button'));
      await waitFor(() =>
        expect(screen.getByTestId('conversation-nav')).toHaveAttribute('aria-hidden', 'true'),
      );
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('抽屉布局下从抽屉进入设置分类，返回会话后聊天继续可用', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 420 });
    try {
      await renderChatWithDraft();

      // 窄视图默认抽屉收起：先打开抽屉，再从底部进入设置
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      await openSettings();
      expect(screen.getByTestId('settings-nav-shell')).toHaveAttribute('data-mode', 'drawer');
      expect(screen.getByTestId('settings-detail')).toBeInTheDocument();

      // 选择分类后抽屉收起，中栏内容可见
      await userEvent.click(screen.getByTestId('settings-agent-tab'));
      await waitFor(() =>
        expect(screen.getByTestId('agent-system-prompt-input')).toBeInTheDocument(),
      );
      expect(screen.getByTestId('settings-nav-shell')).toHaveAttribute('aria-hidden', 'true');

      // 重新打开抽屉仍停在当前分类，底部可返回会话
      await userEvent.click(screen.getByTestId('drawer-toggle'));
      expect(screen.getByTestId('settings-agent-tab')).toHaveAttribute('aria-current', 'page');
      await userEvent.click(screen.getByTestId('settings-return-button'));

      await waitFor(() => expect(screen.queryByTestId('settings-panel')).toBeNull());
      expect(inputValue()).toBe('帮我比一下重量');
      expect(screen.getByTestId('conversation-item')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    }
  });
});

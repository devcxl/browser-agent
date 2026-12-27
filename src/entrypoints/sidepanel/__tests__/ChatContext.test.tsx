import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── Module-level mocks (vi.mock is hoisted above imports) ──

const mockConfigStore = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue(undefined),
  set: vi.fn().mockResolvedValue(undefined),
  getAll: vi.fn().mockResolvedValue({}),
  patch: vi.fn(),
  onChange: vi.fn(),
  clear: vi.fn(),
  getDefaults: vi.fn(),
}));

const mockConversationManager = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn().mockResolvedValue([]),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  addMessage: vi.fn(),
  getRecentMessages: vi.fn(),
  updateMessagePlan: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/shared/storage', () => ({
  ConfigStore: {
    getInstance: vi.fn(() => mockConfigStore),
    resetInstance: vi.fn(),
  },
}));

vi.mock('@/conversation', () => ({
  ConversationManager: vi.fn(function () {
    return mockConversationManager;
  }),
}));

// ── useAgent mock：捕获 ChatProvider 注册的回调（onTokenUsage 等），供回归测试驱动 ──

const mockAgent = vi.hoisted(() => {
  const callbacks: {
    onMessage?: (msg: unknown, conversationId: string) => void;
    onConfirm?: (req: unknown) => void;
    onHandover?: (req: unknown) => void;
    onTokenUsage?: (usage: { prompt: number; completion: number }) => void;
    onConversationTitle?: (conversationId: string, title: string) => void;
    onWorkspace?: (workspace: unknown, conversationId: string) => void;
  } = {};
  return {
    status: 'idle',
    error: null,
    runningConversationId: null as string | null,
    historyRevision: 0,
    attachConversation: vi.fn(),
    callbacks,
    setCallbacks: (cb: typeof callbacks) => {
      Object.assign(callbacks, cb);
    },
    hasControl: true,
    run: vi.fn(),
    abort: vi.fn(),
    resolveConfirm: vi.fn(),
    resolveHandover: vi.fn(),
    resolveDataGrant: vi.fn(),
    focusHandoverTab: vi.fn().mockResolvedValue(true),
    openSource: vi.fn().mockResolvedValue(true),
    setApprovedPlan: vi.fn(),
    closeWorkspaceTabs: vi.fn().mockResolvedValue(null),
    collapseWorkspaceGroup: vi.fn().mockResolvedValue(null),
    restoreWorkspace: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('../hooks/useAgent', () => ({
  useAgent: () => mockAgent,
}));

import { ChatProvider, useChat } from '../ChatContext';

function PlanResolveInspector({ conversationId = 'conv-A' }: { conversationId?: string }) {
  const chat = useChat();
  const [resolved, setResolved] = React.useState('(none)');
  return (
    <div>
      <div data-testid="resolved-plan">{resolved}</div>
      <button
        type="button"
        data-testid="resolve-for-run"
        onClick={() => {
          void chat.resolveUsableApprovedPlan(conversationId).then((plan) => {
            setResolved(plan ? `${plan.id}:${plan.consumedAt ?? 'fresh'}` : '(none)');
          });
        }}
      >
        resolve
      </button>
    </div>
  );
}

function ContextInspector() {
  const chat = useChat();
  return (
    <div>
      <div data-testid="messages-count">{chat.messages.length}</div>
      <div data-testid="messages-loading">{String(chat.messagesLoading)}</div>
      <div data-testid="messages-error">{chat.messagesError ?? '(none)'}</div>
      <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
      <div data-testid="conv-loading">{String(chat.conversations.loading)}</div>
    </div>
  );
}

function PlanInspector() {
  const chat = useChat();
  const plan = {
    id: 'plan-1',
    goal: '整理',
    sites: [],
    allowedTools: [],
    steps: [{ description: '步骤', sideEffect: 'none' as const }],
    expectedChanges: [],
    status: 'proposed' as const,
    createdAt: 1,
  };
  const approved = { ...plan, status: 'approved' as const };
  return (
    <>
      <div data-testid="plan-status">
        {chat.messages.find((message) => message.id === 'plan-1')?.plan?.status ?? '(none)'}
      </div>
      <button
        type="button"
        data-testid="register-plan"
        onClick={() =>
          chat.addMessage(
            { id: 'plan-1', role: 'tool', content: 'task_propose_plan', plan, timestamp: 1 },
            'conv-A',
          )
        }
      >
        register
      </button>
      <button
        type="button"
        data-testid="approve-plan"
        onClick={() => chat.updatePlan('plan-1', approved)}
      >
        approve
      </button>
      <button
        type="button"
        data-testid="consume-plan"
        onClick={() => chat.markPlanConsumed('plan-1')}
      >
        consume
      </button>
    </>
  );
}

function QuickMessageStarter() {
  const chat = useChat();
  const sendQuickMessage = async () => {
    const conversationId = await chat.conversations.create();
    chat.addMessage(
      { id: 'quick-message', role: 'user', content: 'Quick action', timestamp: Date.now() },
      conversationId,
    );
  };
  return (
    <button type="button" data-testid="quick-message" onClick={sendQuickMessage}>
      Send
    </button>
  );
}

function HandoverInspector() {
  const chat = useChat();
  return (
    <div>
      <div data-testid="handover-reason">{chat.handoverRequest?.reason ?? '(none)'}</div>
      <button
        type="button"
        data-testid="open-handover"
        onClick={() =>
          mockAgent.callbacks.onHandover?.({
            reason: 'login',
            instructions: '请完成登录',
            tabId: 3,
          })
        }
      >
        open
      </button>
      <button
        type="button"
        data-testid="complete-handover"
        onClick={() => chat.resolveHandover('completed')}
      >
        complete
      </button>
      <button
        type="button"
        data-testid="focus-handover"
        onClick={() => {
          if (chat.handoverRequest) void chat.focusHandoverTab(chat.handoverRequest);
        }}
      >
        focus
      </button>
    </div>
  );
}

function WorkspaceInspector() {
  const chat = useChat();
  return (
    <div>
      <div data-testid="workspace-active-id">{chat.conversations.activeId ?? '(none)'}</div>
      <div data-testid="workspace-count">{chat.workspace?.tabIds.length ?? '(none)'}</div>
      <div data-testid="workspace-group">{chat.workspace?.groupTitle ?? '(none)'}</div>
      <button
        type="button"
        data-testid="close-workspace"
        onClick={() => void chat.closeWorkspaceTabs()}
      >
        close
      </button>
      <button
        type="button"
        data-testid="collapse-workspace"
        onClick={() => void chat.collapseWorkspaceGroup()}
      >
        collapse
      </button>
    </div>
  );
}

describe('ChatContext message loading', () => {
  it('把接管请求转成卡片状态，完成时清空并结算给运行层', async () => {
    const user = userEvent.setup();
    mockConversationManager.list.mockResolvedValue([]);
    mockConversationManager.get.mockResolvedValue(undefined);

    render(
      <ChatProvider>
        <HandoverInspector />
      </ChatProvider>,
    );

    expect(screen.getByTestId('handover-reason').textContent).toBe('(none)');
    await user.click(screen.getByTestId('open-handover'));
    expect(screen.getByTestId('handover-reason').textContent).toBe('login');

    await user.click(screen.getByTestId('focus-handover'));
    expect(mockAgent.focusHandoverTab).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'login', tabId: 3 }),
    );

    await user.click(screen.getByTestId('complete-handover'));
    expect(mockAgent.resolveHandover).toHaveBeenCalledWith('completed', expect.any(String));
    expect(screen.getByTestId('handover-reason').textContent).toBe('(none)');
  });

  it('加载会话时恢复持久化的 Agent 工作区，供刷新后继续操作', async () => {
    const conv = {
      id: 'conv-A',
      title: '会话 A',
      titleGenerated: true,
      createdAt: 1,
      updatedAt: 2,
      messages: [],
      agentWorkspace: {
        groupTitle: 'Agent · 会话 A',
        tabIds: [1, 2],
        groupId: 5,
        createdAt: 1,
      },
    };
    mockConversationManager.list.mockResolvedValue([conv]);
    mockConversationManager.get.mockResolvedValue(conv);
    mockAgent.restoreWorkspace.mockResolvedValue(conv.agentWorkspace);

    render(
      <ChatProvider>
        <WorkspaceInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('workspace-count').textContent).toBe('2');
    });
    expect(screen.getByTestId('workspace-group').textContent).toBe('Agent · 会话 A');
  });

  it('恢复时校验失败的工作区不展示，也不暴露清理按钮', async () => {
    const conv = {
      id: 'conv-A',
      title: '会话 A',
      titleGenerated: true,
      createdAt: 1,
      updatedAt: 2,
      messages: [],
      agentWorkspace: {
        groupTitle: 'Agent · 会话 A',
        tabIds: [1],
        groupId: 5,
        createdAt: 1,
      },
    };
    mockConversationManager.list.mockResolvedValue([conv]);
    mockConversationManager.get.mockResolvedValue(conv);
    mockAgent.restoreWorkspace.mockResolvedValue(null);

    render(
      <ChatProvider>
        <WorkspaceInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('workspace-active-id').textContent).toBe('conv-A');
    });
    expect(screen.getByTestId('workspace-count').textContent).toBe('(none)');
  });

  it('onWorkspace 只更新当前查看会话，切走后的会话不污染卡片', async () => {
    const conv = {
      id: 'conv-A',
      title: '会话 A',
      titleGenerated: true,
      createdAt: 1,
      updatedAt: 2,
      messages: [],
    };
    mockConversationManager.list.mockResolvedValue([conv]);
    mockConversationManager.get.mockResolvedValue(conv);

    render(
      <ChatProvider>
        <WorkspaceInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('workspace-count').textContent).toBe('(none)');
    });
    await waitFor(() => {
      expect(screen.getByTestId('workspace-active-id').textContent).toBe('conv-A');
    });

    act(() => {
      mockAgent.callbacks.onWorkspace?.(
        { groupTitle: 'Agent · 会话 A', tabIds: [7, 8], createdAt: 1 },
        'conv-A',
      );
    });
    expect(screen.getByTestId('workspace-count').textContent).toBe('2');

    act(() => {
      mockAgent.callbacks.onWorkspace?.(
        { groupTitle: 'Agent · 其他会话', tabIds: [9], createdAt: 1 },
        'conv-B',
      );
    });
    expect(screen.getByTestId('workspace-count').textContent).toBe('2');
    expect(screen.getByTestId('workspace-group').textContent).toBe('Agent · 会话 A');

    // 新运行开始时运行层发送 null：当前会话卡片立即清空
    act(() => {
      mockAgent.callbacks.onWorkspace?.(null, 'conv-A');
    });
    expect(screen.getByTestId('workspace-count').textContent).toBe('(none)');
  });

  it('关闭 agent 标签与收起分组委托给运行层并更新卡片记录', async () => {
    const user = userEvent.setup();
    const conv = {
      id: 'conv-A',
      title: '会话 A',
      titleGenerated: true,
      createdAt: 1,
      updatedAt: 2,
      messages: [],
      agentWorkspace: {
        groupTitle: 'Agent · 会话 A',
        tabIds: [1],
        groupId: 5,
        createdAt: 1,
      },
    };
    mockConversationManager.list.mockResolvedValue([conv]);
    mockConversationManager.get.mockResolvedValue(conv);
    mockAgent.restoreWorkspace.mockResolvedValue(conv.agentWorkspace);
    mockAgent.closeWorkspaceTabs.mockResolvedValue({
      record: {
        groupTitle: 'Agent · 会话 A',
        tabIds: [],
        groupId: 5,
        createdAt: 1,
      },
      closedTabIds: [1],
    });
    mockAgent.collapseWorkspaceGroup.mockResolvedValue({
      record: {
        groupTitle: 'Agent · 会话 A',
        tabIds: [1],
        groupId: 5,
        createdAt: 1,
      },
      collapsed: true,
    });

    render(
      <ChatProvider>
        <WorkspaceInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('workspace-count').textContent).toBe('1');
    });

    await user.click(screen.getByTestId('close-workspace'));
    expect(mockAgent.closeWorkspaceTabs).toHaveBeenCalledWith('conv-A');
    await waitFor(() => {
      expect(screen.getByTestId('workspace-count').textContent).toBe('(none)');
    });

    await user.click(screen.getByTestId('collapse-workspace'));
    expect(mockAgent.collapseWorkspaceGroup).toHaveBeenCalledWith('conv-A');
  });

  beforeEach(() => {
    mockConfigStore.get.mockReset();
    mockConfigStore.set.mockReset();
    mockConfigStore.get.mockResolvedValue(undefined);
    mockConversationManager.get.mockReset();
    mockConversationManager.create.mockReset();
    mockConversationManager.list.mockReset();
    mockConversationManager.list.mockResolvedValue([]);
    mockAgent.historyRevision = 0;
    mockAgent.closeWorkspaceTabs.mockReset();
    mockAgent.closeWorkspaceTabs.mockResolvedValue(null);
    mockAgent.collapseWorkspaceGroup.mockReset();
    mockAgent.collapseWorkspaceGroup.mockResolvedValue(null);
    mockAgent.restoreWorkspace.mockReset();
    mockAgent.restoreWorkspace.mockResolvedValue(null);
    mockAgent.hasControl = true;
    mockAgent.resolveConfirm.mockClear();
    mockAgent.resolveDataGrant.mockClear();
    mockAgent.resolveHandover.mockClear();
    mockAgent.setApprovedPlan.mockClear();
  });

  it('exposes messagesLoading and messagesError fields', async () => {
    render(
      <ChatProvider>
        <ContextInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('conv-loading').textContent).toBe('false');
    });

    expect(screen.getByTestId('messages-loading').textContent).toBe('false');
    expect(screen.getByTestId('messages-error').textContent).toBe('(none)');
    expect(screen.getByTestId('messages-count').textContent).toBe('0');
  });

  it('tracks only the running conversation and clears status when the run ends', async () => {
    const user = userEvent.setup();
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now + 1,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockResolvedValue({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGranted: false,
    });
    mockAgent.status = 'idle';
    mockAgent.runningConversationId = null;
    mockAgent.abort.mockClear();

    function StatusInspector() {
      const chat = useChat();
      const statusFor = (id: string) => chat.conversationStatuses[id] ?? '(none)';
      const refreshContext = () =>
        chat.addMessage(
          {
            id: `status-update-${Date.now()}`,
            role: 'user',
            content: 'status update',
            timestamp: Date.now(),
          },
          chat.conversations.activeId ?? 'conv-A',
        );

      return (
        <div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <div data-testid="conv-a-status">{statusFor('conv-A')}</div>
          <div data-testid="conv-b-status">{statusFor('conv-B')}</div>
          <button
            type="button"
            data-testid="start-conv-a"
            onClick={() => {
              mockAgent.runningConversationId = 'conv-A';
              mockAgent.status = 'streaming';
              refreshContext();
            }}
          >
            Start A
          </button>
          <button
            type="button"
            data-testid="select-conv-b"
            onClick={() => chat.conversations.select('conv-B')}
          >
            Select B
          </button>
          <button
            type="button"
            data-testid="finish-run"
            onClick={() => {
              mockAgent.runningConversationId = null;
              mockAgent.status = 'idle';
              refreshContext();
            }}
          >
            Finish
          </button>
          <button
            type="button"
            data-testid="abort-run"
            onClick={() => {
              chat.agent.abort();
              mockAgent.runningConversationId = null;
              mockAgent.status = 'idle';
              refreshContext();
            }}
          >
            Abort
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <StatusInspector />
      </ChatProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('active-id').textContent).toBe('conv-A'));
    await user.click(screen.getByTestId('start-conv-a'));
    expect(screen.getByTestId('conv-a-status').textContent).toBe('streaming');
    expect(screen.getByTestId('conv-b-status').textContent).toBe('(none)');

    await user.click(screen.getByTestId('select-conv-b'));
    expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
    expect(screen.getByTestId('conv-a-status').textContent).toBe('streaming');
    expect(screen.getByTestId('conv-b-status').textContent).toBe('(none)');

    await user.click(screen.getByTestId('finish-run'));
    expect(screen.getByTestId('conv-a-status').textContent).toBe('(none)');
    expect(screen.getByTestId('conv-b-status').textContent).toBe('(none)');

    await user.click(screen.getByTestId('start-conv-a'));
    expect(screen.getByTestId('conv-a-status').textContent).toBe('streaming');
    await user.click(screen.getByTestId('abort-run'));
    expect(mockAgent.abort).toHaveBeenCalledOnce();
    expect(screen.getByTestId('conv-a-status').textContent).toBe('(none)');
    expect(screen.getByTestId('conv-b-status').textContent).toBe('(none)');
  });

  it('restoreActiveConversation=false 时不恢复全局当前会话（内嵌浮窗按标签记录决定）', async () => {
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-saved',
        title: 'Saved',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConfigStore.get.mockImplementation(async (key: string) =>
      key === 'activeConversationId' ? 'conv-saved' : undefined,
    );

    render(
      <ChatProvider restoreActiveConversation={false}>
        <ContextInspector />
      </ChatProvider>,
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('conv-loading').textContent).toBe('false');
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('active-id').textContent).toBe('(none)');
    expect(mockConfigStore.get).not.toHaveBeenCalledWith('activeConversationId');
  });

  it('loads messages when activeId is set from restored ConfigStore', async () => {
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-1',
        title: 'Test',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockResolvedValue({
      id: 'conv-1',
      title: 'Test',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [
        { id: 'm1', role: 'user' as const, content: 'Hello', timestamp: now },
        { id: 'm2', role: 'assistant' as const, content: 'Hi', timestamp: now + 1000 },
        { id: 'm3', role: 'user' as const, content: 'How are you?', timestamp: now + 2000 },
      ],
      sensitiveDataGranted: false,
    });
    // No saved activeConversationId → auto-select most recent
    mockConfigStore.get.mockResolvedValue(undefined);

    render(
      <ChatProvider>
        <ContextInspector />
      </ChatProvider>,
    );

    // Wait for conv loading to finish, then for messages to load
    await waitFor(
      () => {
        expect(screen.getByTestId('conv-loading').textContent).toBe('false');
      },
      { timeout: 5000 },
    );

    // 等待异步加载的实际结果，不能依赖 effect 启动前的初始 false 状态。
    await waitFor(
      () => {
        expect(screen.getByTestId('messages-count').textContent).toBe('3');
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('active-id').textContent).toBe('conv-1');
    expect(screen.getByTestId('messages-loading').textContent).toBe('false');
    expect(screen.getByTestId('messages-error').textContent).toBe('(none)');
    expect(mockConversationManager.get).toHaveBeenCalledWith('conv-1');
  });

  it('shows error when message loading fails', async () => {
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-1',
        title: 'Test',
        titleGenerated: true,
        updatedAt: Date.now(),
        createdAt: Date.now(),
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockRejectedValue(new Error('DB error'));
    mockConfigStore.get.mockResolvedValue(undefined);

    render(
      <ChatProvider>
        <ContextInspector />
      </ChatProvider>,
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('messages-error').textContent).not.toBe('(none)');
      },
      { timeout: 5000 },
    );

    expect(screen.getByTestId('messages-error').textContent).toContain('DB error');
  });

  it('shows empty state when no conversations exist', async () => {
    mockConversationManager.list.mockResolvedValue([]);
    mockConfigStore.get.mockResolvedValue(undefined);

    render(
      <ChatProvider>
        <ContextInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('conv-loading').textContent).toBe('false');
    });

    expect(screen.getByTestId('messages-count').textContent).toBe('0');
    expect(screen.getByTestId('active-id').textContent).toBe('(none)');
  });

  it('does not overwrite a quick message with the new conversation empty history', async () => {
    const now = Date.now();
    let resolveConversation: (value: unknown) => void;
    mockConversationManager.create.mockResolvedValue({
      id: 'new-conv',
      title: 'New',
      titleGenerated: false,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGranted: false,
    });
    mockConversationManager.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConversation = resolve;
        }),
    );

    render(
      <ChatProvider>
        <ContextInspector />
        <QuickMessageStarter />
      </ChatProvider>,
    );

    await userEvent.click(screen.getByTestId('quick-message'));
    await waitFor(() => expect(screen.getByTestId('active-id').textContent).toBe('new-conv'));
    await waitFor(() => expect(screen.getByTestId('messages-count').textContent).toBe('1'));

    resolveConversation!({
      id: 'new-conv',
      title: 'New',
      titleGenerated: false,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGranted: false,
    });

    await waitFor(() => expect(screen.getByTestId('messages-loading').textContent).toBe('false'));
    expect(screen.getByTestId('messages-count').textContent).toBe('1');
  });

  it('does not overwrite a quick message when loading the new conversation fails', async () => {
    const now = Date.now();
    let rejectConversation: (reason?: unknown) => void;
    mockConversationManager.create.mockResolvedValue({
      id: 'new-conv',
      title: 'New',
      titleGenerated: false,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGranted: false,
    });
    mockConversationManager.get.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectConversation = reject;
        }),
    );

    render(
      <ChatProvider>
        <ContextInspector />
        <QuickMessageStarter />
      </ChatProvider>,
    );

    await userEvent.click(screen.getByTestId('quick-message'));
    await waitFor(() => expect(screen.getByTestId('messages-count').textContent).toBe('1'));

    rejectConversation!(new Error('DB error'));

    await waitFor(() => expect(screen.getByTestId('messages-loading').textContent).toBe('false'));
    expect(screen.getByTestId('messages-count').textContent).toBe('1');
    expect(screen.getByTestId('messages-error').textContent).toBe('(none)');
  });

  it('prevents stale messages from overwriting current conversation on rapid switch', async () => {
    const user = userEvent.setup();
    const now = Date.now();

    // Conv A (most recent) — load deferred to simulate slow DB read
    // conv-A has 2 messages, conv-B has 1 — different counts to detect overwrite
    const convAData = {
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now + 200,
      messages: [
        { id: 'a1', role: 'user' as const, content: 'Stale message from A', timestamp: now },
        { id: 'a2', role: 'assistant' as const, content: 'Old response', timestamp: now + 100 },
      ],
      sensitiveDataGranted: false,
    };
    const convBData = {
      id: 'conv-B',
      title: 'Conv B',
      titleGenerated: true,
      createdAt: now - 100,
      updatedAt: now + 100,
      messages: [
        { id: 'b1', role: 'user' as const, content: 'Fresh message from B', timestamp: now },
      ],
      sensitiveDataGranted: false,
    };

    // Deferred promise for conv-A
    let resolveConvA!: (value: unknown) => void;
    const convAPromise = new Promise((resolve) => {
      resolveConvA = resolve;
    });

    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now + 200,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now + 100,
        createdAt: now - 100,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockImplementation((id: string) => {
      if (id === 'conv-A') return convAPromise;
      return Promise.resolve(convBData);
    });
    mockConfigStore.get.mockResolvedValue(undefined);

    function RaceInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="messages-count">{chat.messages.length}</div>
          <div data-testid="messages-loading">{String(chat.messagesLoading)}</div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <button data-testid="select-conv-b" onClick={() => chat.conversations.select('conv-B')}>
            Select B
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <RaceInspector />
      </ChatProvider>,
    );

    // Wait for conv-A to be auto-selected (most recent)
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-A');
    });
    // conv-A's get is deferred, so messages should still be loading
    // （effect 在渲染提交后才跑，必须等它落地，不能同步断言）
    await waitFor(() => {
      expect(screen.getByTestId('messages-loading').textContent).toBe('true');
    });

    // Rapidly switch to conv-B before conv-A finishes loading
    await user.click(screen.getByTestId('select-conv-b'));

    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
    });
    // conv-B resolves immediately → messages should be loaded
    await waitFor(() => {
      expect(screen.getByTestId('messages-loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('messages-count').textContent).toBe('1');

    // Now resolve conv-A's deferred promise (simulating late response)
    resolveConvA!(convAData);
    // Wait a tick for any stale setState to fire
    await new Promise((r) => setTimeout(r, 50));

    // Messages must NOT have been overwritten by conv-A's stale data
    expect(screen.getByTestId('messages-count').textContent).toBe('1');
    expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
  });

  it('载入完成时历史与尚未落库的新消息合并展示', async () => {
    const user = userEvent.setup();
    const now = Date.now();

    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    // 载入挂起：等用户的消息先到
    let resolveConv!: (value: unknown) => void;
    mockConversationManager.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConv = resolve;
        }),
    );
    mockConfigStore.get.mockResolvedValue(undefined);

    function MergeInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="messages-content">{chat.messages.map((m) => m.content).join('|')}</div>
          <div data-testid="messages-loading">{String(chat.messagesLoading)}</div>
          <button
            type="button"
            data-testid="add-message"
            onClick={() =>
              chat.addMessage(
                { id: 'new-msg', role: 'user', content: 'new message', timestamp: Date.now() },
                chat.conversations.activeId ?? 'conv-A',
              )
            }
          >
            Add
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <MergeInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('messages-loading').textContent).toBe('true');
    });
    // 载入尚未完成，用户就发了消息
    await user.click(screen.getByTestId('add-message'));

    resolveConv!({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [
        { id: 'h1', role: 'user' as const, content: 'history 1', timestamp: now },
        { id: 'h2', role: 'assistant' as const, content: 'history 2', timestamp: now + 1 },
      ],
      sensitiveDataGranted: false,
    });

    // 历史与新消息都在（历史在前）
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe(
        'history 1|history 2|new message',
      );
    });
  });

  it('切走再切回不会把同一条回复渲染两次', async () => {
    const user = userEvent.setup();
    const now = Date.now();

    const convAFirst = {
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [{ id: 'h1', role: 'user' as const, content: 'question', timestamp: now }],
      sensitiveDataGranted: false,
    };
    // 第二次读到的历史里，助手回复已落库（id 与 UI 侧不同）
    const convALater = {
      ...convAFirst,
      messages: [
        ...convAFirst.messages,
        { id: 'h2', role: 'assistant' as const, content: 'reply', timestamp: now + 1 },
      ],
    };
    const convB = {
      id: 'conv-B',
      title: 'Conv B',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGranted: false,
    };

    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now + 200,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now + 100,
        createdAt: now - 100,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    let convACalls = 0;
    mockConversationManager.get.mockImplementation((id: string) => {
      if (id === 'conv-B') return Promise.resolve(convB);
      convACalls += 1;
      return Promise.resolve(convACalls === 1 ? convAFirst : convALater);
    });
    mockConfigStore.get.mockResolvedValue(undefined);

    function DupInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="messages-content">{chat.messages.map((m) => m.content).join('|')}</div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <button
            type="button"
            data-testid="select-conv-b"
            onClick={() => chat.conversations.select('conv-B')}
          >
            Select B
          </button>
          <button
            type="button"
            data-testid="select-conv-a"
            onClick={() => chat.conversations.select('conv-A')}
          >
            Select A
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <DupInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('question');
    });

    // Agent 在 conv-A 流式产出一条回复（UI 侧 id）
    act(() => {
      mockAgent.callbacks.onMessage?.(
        { id: 'ui-2', role: 'assistant', content: 'reply', timestamp: Date.now() },
        'conv-A',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('question|reply');
    });

    // 切走再切回：回复不得出现两次
    await user.click(screen.getByTestId('select-conv-b'));
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
    });
    await user.click(screen.getByTestId('select-conv-a'));
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-A');
    });
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('question|reply');
    });
  });

  it('运行中的会话切走再切回不重载，也不重复', async () => {
    const user = userEvent.setup();
    const now = Date.now();

    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now + 200,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now + 100,
        createdAt: now - 100,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    // conv-A 的历史里已经有归消息（运行中又写了一遍），重载就会重复
    mockConversationManager.get.mockImplementation((id: string) =>
      Promise.resolve({
        id,
        title: id,
        titleGenerated: true,
        createdAt: now,
        updatedAt: now,
        messages:
          id === 'conv-A'
            ? [
                { id: 'q1', role: 'user' as const, content: 'question', timestamp: now },
                {
                  id: 'stored-reply',
                  role: 'assistant' as const,
                  content: 'reply',
                  timestamp: now + 1,
                },
              ]
            : [],
        sensitiveDataGranted: false,
      }),
    );
    mockConfigStore.get.mockResolvedValue(undefined);
    mockAgent.runningConversationId = null;
    mockAgent.status = 'idle';

    function RunningInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="messages-content">{chat.messages.map((m) => m.content).join('|')}</div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <div data-testid="loads">{String(mockConversationManager.get.mock.calls.length)}</div>
          <button
            type="button"
            data-testid="select-conv-b"
            onClick={() => chat.conversations.select('conv-B')}
          >
            Select B
          </button>
          <button
            type="button"
            data-testid="select-conv-a"
            onClick={() => chat.conversations.select('conv-A')}
          >
            Select A
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <RunningInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('question|reply');
    });

    // 在 conv-A 里发新消息，并处于运行中
    act(() => {
      mockAgent.runningConversationId = 'conv-A';
      mockAgent.status = 'streaming';
      mockAgent.callbacks.onMessage?.(
        { id: 'q2', role: 'user', content: 'follow up', timestamp: Date.now() },
        'conv-A',
      );
      mockAgent.callbacks.onMessage?.(
        {
          id: 'ui-reply-2',
          role: 'assistant',
          content: 'answer',
          timestamp: Date.now(),
          status: 'streaming',
        },
        'conv-A',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe(
        'question|reply|follow up|answer',
      );
    });
    const loadsBefore = mockConversationManager.get.mock.calls.length;

    // 切走再切回：运行中的会话由内存持有，不得重载（否则正在输出的气泡会多一份）
    await user.click(screen.getByTestId('select-conv-b'));
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
    });
    await user.click(screen.getByTestId('select-conv-a'));
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-A');
    });

    expect(screen.getByTestId('messages-content').textContent).toBe(
      'question|reply|follow up|answer',
    );
    // 只有切到 conv-B 那一次新载入，回到 conv-A 没有重载
    expect(mockConversationManager.get.mock.calls.length).toBe(loadsBefore + 1);
  });

  it('切换会话后，Agent 在原会话产出的消息不会串到新会话', async () => {
    const user = userEvent.setup();
    const now = Date.now();

    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now + 200,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now + 100,
        createdAt: now - 100,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockImplementation((id: string) => {
      if (id === 'conv-A') return new Promise(() => {});
      return Promise.resolve({
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        createdAt: now,
        updatedAt: now,
        messages: [],
        sensitiveDataGranted: false,
      });
    });
    mockConfigStore.get.mockResolvedValue(undefined);

    function CrossTalkInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="messages-content">{chat.messages.map((m) => m.content).join('|')}</div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <button
            type="button"
            data-testid="select-conv-b"
            onClick={() => chat.conversations.select('conv-B')}
          >
            Select B
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <CrossTalkInspector />
      </ChatProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-A');
    });

    // Agent 在 conv-A 产出一条消息（此时界面也在 conv-A）
    act(() => {
      mockAgent.callbacks.onMessage?.(
        { id: 'a-msg', role: 'user', content: 'from conv-A', timestamp: Date.now() },
        'conv-A',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('from conv-A');
    });

    // 切到 conv-B 后，Agent 仍在 conv-A 产出的消息不得出现在 conv-B
    await user.click(screen.getByTestId('select-conv-b'));
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
    });
    act(() => {
      mockAgent.callbacks.onMessage?.(
        { id: 'a-msg-2', role: 'assistant', content: 'still conv-A', timestamp: Date.now() },
        'conv-A',
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('');
    });
  });

  it('切换会话时丢弃上一个会话的残留消息', async () => {
    const user = userEvent.setup();
    const now = Date.now();

    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now + 200,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now + 100,
        createdAt: now - 100,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    // conv-A 的载入挂起，conv-B 立即返回一条历史
    mockConversationManager.get.mockImplementation((id: string) => {
      if (id === 'conv-A') return new Promise(() => {});
      return Promise.resolve({
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        createdAt: now,
        updatedAt: now,
        messages: [{ id: 'b1', role: 'user' as const, content: 'from conv-B', timestamp: now }],
        sensitiveDataGranted: false,
      });
    });
    mockConfigStore.get.mockResolvedValue(undefined);

    function OwnershipInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="messages-content">{chat.messages.map((m) => m.content).join('|')}</div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <button
            type="button"
            data-testid="add-message"
            onClick={() =>
              chat.addMessage(
                { id: 'a-msg', role: 'user', content: 'from conv-A', timestamp: Date.now() },
                chat.conversations.activeId ?? 'conv-A',
              )
            }
          >
            Add
          </button>
          <button
            type="button"
            data-testid="select-conv-b"
            onClick={() => chat.conversations.select('conv-B')}
          >
            Select B
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <OwnershipInspector />
      </ChatProvider>,
    );

    // 自动选中最近的 conv-A（其载入挂起）
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-A');
    });
    await user.click(screen.getByTestId('add-message'));
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('from conv-A');
    });

    // 切到 conv-B：conv-A 的残留消息必须被丢弃，只剩 conv-B 的历史
    await user.click(screen.getByTestId('select-conv-b'));
    await waitFor(() => {
      expect(screen.getByTestId('active-id').textContent).toBe('conv-B');
    });
    await waitFor(() => {
      expect(screen.getByTestId('messages-content').textContent).toBe('from conv-B');
    });
  });

  it('切换 activeId 后 tokenUsage 重置为 {0,0}（会话切换无残留旧值）', async () => {
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
      {
        id: 'conv-B',
        title: 'Conv B',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockResolvedValue({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [],
      sensitiveDataGranted: false,
    });

    function TokenUsageInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="token-usage-prompt">{chat.tokenUsage.prompt}</div>
          <div data-testid="active-id">{chat.conversations.activeId ?? '(none)'}</div>
          <button
            type="button"
            data-testid="fire-usage"
            onClick={() => mockAgent.callbacks.onTokenUsage?.({ prompt: 5000, completion: 100 })}
          >
            Fire usage
          </button>
          <button
            type="button"
            data-testid="select-conv-b"
            onClick={() => chat.conversations.select('conv-B')}
          >
            Select B
          </button>
        </div>
      );
    }

    render(
      <ChatProvider>
        <TokenUsageInspector />
      </ChatProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('active-id').textContent).toBe('conv-A'));

    // 模拟一次请求返回 usage → tokenUsage 变为非零
    await userEvent.click(screen.getByTestId('fire-usage'));
    await waitFor(() => expect(screen.getByTestId('token-usage-prompt').textContent).toBe('5000'));

    // 切换会话 → 重置为 {0,0}
    await userEvent.click(screen.getByTestId('select-conv-b'));
    await waitFor(() => expect(screen.getByTestId('active-id').textContent).toBe('conv-B'));
    expect(screen.getByTestId('token-usage-prompt').textContent).toBe('0');
  });

  it('updatePlan 将当前运行会话的批准计划同步给 agent', async () => {
    mockAgent.runningConversationId = 'conv-A';
    const user = userEvent.setup();
    render(
      <ChatProvider>
        <PlanInspector />
      </ChatProvider>,
    );

    await user.click(screen.getByTestId('register-plan'));
    await user.click(screen.getByTestId('approve-plan'));
    expect(mockAgent.setApprovedPlan).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'plan-1', status: 'approved' }),
    );

    await user.click(screen.getByTestId('consume-plan'));
    expect(mockConversationManager.updateMessagePlan).toHaveBeenLastCalledWith(
      'conv-A',
      'plan-1',
      expect.objectContaining({ consumedAt: expect.any(Number) }),
    );
  });

  it('非操作端不能审批/批准计划/结算接管，状态保留到显式接管后', async () => {
    mockAgent.runningConversationId = 'conv-A';
    mockAgent.hasControl = false;
    const user = userEvent.setup();
    render(
      <ChatProvider>
        <HandoverInspector />
        <PlanInspector />
      </ChatProvider>,
    );

    await user.click(screen.getByTestId('open-handover'));
    expect(screen.getByTestId('handover-reason').textContent).toBe('login');
    await user.click(screen.getByTestId('complete-handover'));
    expect(mockAgent.resolveHandover).not.toHaveBeenCalled();
    expect(screen.getByTestId('handover-reason').textContent).toBe('login');

    await user.click(screen.getByTestId('register-plan'));
    await user.click(screen.getByTestId('approve-plan'));
    expect(mockAgent.setApprovedPlan).not.toHaveBeenCalled();

    // 交接完成后才能正常结算同一请求
    mockAgent.hasControl = true;
    await user.click(screen.getByTestId('complete-handover'));
    expect(mockAgent.resolveHandover).toHaveBeenCalledWith('completed', expect.any(String));
    expect(screen.getByTestId('handover-reason').textContent).toBe('(none)');
  });

  it('后台拒绝结算时不清空本地待确认请求，成功后按请求身份清空', async () => {
    function PendingConfirmInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="pending-handover">
            {chat.handoverRequest?.pendingRequestId ?? '(none)'}
          </div>
          <button
            type="button"
            data-testid="emit-pending"
            onClick={() =>
              mockAgent.callbacks.onHandover?.({
                reason: 'login',
                instructions: '请登录',
                pendingRequestId: 'pr-9',
              })
            }
          >
            emit
          </button>
          <button
            type="button"
            data-testid="resolve-pending"
            onClick={() => chat.resolveHandover('completed')}
          >
            resolve
          </button>
        </div>
      );
    }
    const user = userEvent.setup();
    render(
      <ChatProvider>
        <PendingConfirmInspector />
      </ChatProvider>,
    );
    await user.click(screen.getByTestId('emit-pending'));
    expect(screen.getByTestId('pending-handover').textContent).toBe('pr-9');

    mockAgent.resolveHandover.mockResolvedValueOnce(false);
    await user.click(screen.getByTestId('resolve-pending'));
    await waitFor(() =>
      expect(mockAgent.resolveHandover).toHaveBeenCalledWith('completed', 'pr-9'),
    );
    // 后台拒绝（例如已失权）不能本地先清空，接管/重试后仍保留同一请求
    expect(screen.getByTestId('pending-handover').textContent).toBe('pr-9');

    mockAgent.resolveHandover.mockResolvedValueOnce(true);
    await user.click(screen.getByTestId('resolve-pending'));
    await waitFor(() => expect(screen.getByTestId('pending-handover').textContent).toBe('(none)'));
  });

  it('后台拒绝计划批准时不更新本地状态也不落库', async () => {
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: 1,
        createdAt: 1,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockResolvedValue({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      updatedAt: 1,
      createdAt: 1,
      messages: [],
      sensitiveDataGranted: false,
    });
    mockAgent.runningConversationId = 'conv-A';
    mockAgent.setApprovedPlan.mockResolvedValueOnce(false);
    mockConversationManager.updateMessagePlan.mockClear();
    const user = userEvent.setup();
    render(
      <ChatProvider>
        <ContextInspector />
        <PlanInspector />
      </ChatProvider>,
    );
    // 等历史载入完成后再注册计划，避免异步历史合并把刚加入的测试消息覆盖掉
    await waitFor(() => expect(screen.getByTestId('active-id').textContent).toBe('conv-A'));
    await waitFor(() => expect(screen.getByTestId('messages-loading').textContent).toBe('false'));
    await user.click(screen.getByTestId('register-plan'));
    await user.click(screen.getByTestId('approve-plan'));
    await waitFor(() =>
      expect(mockAgent.setApprovedPlan).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'plan-1', status: 'approved' }),
      ),
    );
    await waitFor(() => expect(screen.getByTestId('plan-status').textContent).toBe('proposed'));
    expect(mockConversationManager.updateMessagePlan).not.toHaveBeenCalled();
  });

  it('执行者丢失后按 historyRevision 重载历史：中断片段覆盖旧的流式内存气泡', async () => {
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    mockConversationManager.get.mockResolvedValue({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      updatedAt: now,
      createdAt: now,
      sensitiveDataGranted: false,
      messages: [
        {
          id: 'draft-1',
          role: 'assistant',
          content: '已知片段',
          timestamp: now,
          runId: 'run-1',
          runStatus: 'interrupted',
        },
      ],
    });
    mockAgent.status = 'idle';
    mockAgent.runningConversationId = null;
    mockAgent.historyRevision = 0;

    function FragmentInspector() {
      const chat = useChat();
      const msg = chat.messages.find((item) => item.id === 'draft-1');
      return (
        <div>
          <div data-testid="fragment-content">{msg?.content ?? '(none)'}</div>
          <div data-testid="fragment-run-status">{msg?.runStatus ?? '(none)'}</div>
          <div data-testid="fragment-status">{msg?.status ?? '(none)'}</div>
        </div>
      );
    }

    render(
      <ChatProvider>
        <FragmentInspector />
      </ChatProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId('fragment-content').textContent).toBe('已知片段'),
    );
    expect(mockAgent.attachConversation).toHaveBeenCalledWith('conv-A');

    // 模拟连接断开前残留的旧流式气泡（同 ID）
    act(() => {
      mockAgent.callbacks.onMessage?.(
        {
          id: 'draft-1',
          role: 'assistant',
          content: '更长的旧流式内容',
          timestamp: now,
          status: 'streaming',
        },
        'conv-A',
      );
    });
    expect(screen.getByTestId('fragment-content').textContent).toBe('更长的旧流式内容');

    // 后台识别执行者丢失，界面重新载入历史
    act(() => {
      mockAgent.historyRevision = 1;
      mockAgent.callbacks.onTokenUsage?.({ prompt: 1, completion: 1 });
    });
    await waitFor(() =>
      expect(screen.getByTestId('fragment-content').textContent).toBe('已知片段'),
    );
    expect(screen.getByTestId('fragment-run-status').textContent).toBe('interrupted');
    expect(screen.getByTestId('fragment-status').textContent).toBe('complete');
  });

  it('首次附着流式运行：历史与快照 live 气泡按会话/消息 ID 去重', async () => {
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    let resolveConv!: (value: unknown) => void;
    mockConversationManager.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveConv = resolve;
        }),
    );
    mockConfigStore.get.mockResolvedValue(undefined);
    mockAgent.status = 'running';
    mockAgent.runningConversationId = 'conv-A';

    function UniqueInspector() {
      const chat = useChat();
      return (
        <div>
          <div data-testid="count">{chat.messages.length}</div>
          <div data-testid="ids">{chat.messages.map((m) => m.id).join('|')}</div>
          <div data-testid="contents">{chat.messages.map((m) => m.content).join('|')}</div>
        </div>
      );
    }
    render(
      <ChatProvider>
        <UniqueInspector />
      </ChatProvider>,
    );
    await waitFor(() => expect(mockConversationManager.get).toHaveBeenCalled());
    // 新主界面附着快照：同一条用户消息与流式助手气泡先到达内存
    act(() => {
      mockAgent.callbacks.onMessage?.(
        { id: 'u1', role: 'user', content: '一次提问', timestamp: now, status: 'complete' },
        'conv-A',
      );
      mockAgent.callbacks.onMessage?.(
        {
          id: 'a1',
          role: 'assistant',
          content: '流式片段',
          timestamp: now + 1,
          status: 'streaming',
        },
        'conv-A',
      );
    });
    resolveConv!({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [
        { id: 'u1', role: 'user', content: '一次提问', timestamp: now },
        {
          id: 'a1',
          role: 'assistant',
          content: '旧草稿',
          timestamp: now + 1,
          runId: 'r1',
          runStatus: 'streaming',
        },
        { id: 'h0', role: 'user', content: '更早历史', timestamp: now - 10 },
      ],
      sensitiveDataGranted: false,
    });
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('3'));
    expect(screen.getByTestId('ids').textContent?.split('|')).toEqual(
      expect.arrayContaining(['h0', 'u1', 'a1']),
    );
    expect(
      screen
        .getByTestId('ids')
        .textContent?.split('|')
        .filter((id) => id === 'u1'),
    ).toHaveLength(1);
    expect(
      screen
        .getByTestId('ids')
        .textContent?.split('|')
        .filter((id) => id === 'a1'),
    ).toHaveLength(1);
    expect(screen.getByTestId('contents').textContent).toContain('流式片段');
    expect(screen.getByTestId('contents').textContent).toContain('更早历史');
  });

  it('resolveUsableApprovedPlan 以持久化/权威 consumedAt 为准，不信任界面旧副本', async () => {
    const now = Date.now();
    mockConversationManager.list.mockResolvedValue([
      {
        id: 'conv-A',
        title: 'Conv A',
        titleGenerated: true,
        updatedAt: now,
        createdAt: now,
        messages: [],
        sensitiveDataGranted: false,
      },
    ]);
    const approvedPlan = {
      id: 'plan-1',
      goal: '整理',
      sites: [],
      allowedTools: [],
      steps: [{ description: '步骤', sideEffect: 'none' as const }],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };
    mockConversationManager.get.mockResolvedValue({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: 'plan-1',
          role: 'tool',
          content: 'task_propose_plan',
          timestamp: now,
          plan: approvedPlan,
        },
      ],
      sensitiveDataGranted: false,
    });
    const user = userEvent.setup();
    render(
      <ChatProvider>
        <PlanResolveInspector conversationId="conv-A" />
      </ChatProvider>,
    );
    await user.click(screen.getByTestId('resolve-for-run'));
    await waitFor(() =>
      expect(screen.getByTestId('resolved-plan').textContent).toBe('plan-1:fresh'),
    );

    mockConversationManager.get.mockResolvedValue({
      id: 'conv-A',
      title: 'Conv A',
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: 'plan-1',
          role: 'tool',
          content: 'task_propose_plan',
          timestamp: now,
          plan: { ...approvedPlan, consumedAt: 999 },
        },
      ],
      sensitiveDataGranted: false,
    });
    await user.click(screen.getByTestId('resolve-for-run'));
    await waitFor(() => expect(screen.getByTestId('resolved-plan').textContent).toBe('(none)'));

    mockConversationManager.get.mockRejectedValueOnce(new Error('db down'));
    await user.click(screen.getByTestId('resolve-for-run'));
    await waitFor(() => expect(screen.getByTestId('resolved-plan').textContent).toBe('(none)'));
  });
});

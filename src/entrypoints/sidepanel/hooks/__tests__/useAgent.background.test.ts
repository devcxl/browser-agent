import { StrictMode, createElement } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useAgent, type AgentCallbacks } from '../useAgent';
import {
  AgentRunHost,
  type AgentRunEngineHooks,
  type AgentRunEngineLike,
  type AgentRunHostPort,
  type AgentRunRecordArea,
} from '@/background/agent-run-host';
import type { AgentRunRecord } from '@/shared/agent-run';
import type { AgentRunState } from '@/shared/types/agent';
import type { UIMessage } from '@/shared/types/ui';
import { createExpectedNavigation } from '@/shared/run-continuity';

const PAYLOAD_PROVIDER = {
  id: 'p',
  name: 'Provider',
  endpoint: 'https://api.example.com',
  apiKey: 'key',
  models: { m: { id: 'm', name: 'M' } },
  isLocal: false,
};

function createArea(): AgentRunRecordArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys === null || keys === undefined) return { ...data };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => key in data).map((key) => [key, data[key]]));
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(data, items);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
    }),
  };
}

interface HostHarness {
  host: AgentRunHost;
  storage: ReturnType<typeof createArea>;
  emitState: (patch?: {
    status?: import('@/shared/types/ui').AgentStatus;
    runState?: AgentRunState;
    lastRunOutcome?: import('@/shared/types').WidgetStatusReason | null;
    runningConversationId?: string | null;
    error?: string | null;
  }) => void;
  emitMessage: (message: UIMessage, conversationId?: string) => void;
  engine: AgentRunEngineLike;
  hooks: () => AgentRunEngineHooks;
}

function createHostHarness(
  runImpl: (harness: HostHarness) => Promise<void>,
  storage = createArea(),
  extra: Partial<import('@/background/agent-run-host').AgentRunHostOptions> = {},
): HostHarness {
  let capturedHooks: AgentRunEngineHooks | undefined;
  const harness = {
    storage,
    emitState: (patch = {}) => {
      capturedHooks!.onState({
        status: patch.status ?? 'running',
        runState: patch.runState ?? 'running',
        error: patch.error ?? null,
        lastRunOutcome: patch.lastRunOutcome ?? null,
        runningConversationId:
          patch.runningConversationId === undefined ? 'conv-1' : patch.runningConversationId,
        runPageTarget: null,
      });
    },
    emitMessage: (message: UIMessage, conversationId = 'conv-1') => {
      capturedHooks!.getCallbacks().onMessage?.(message, conversationId);
    },
    hooks: () => capturedHooks!,
  } as HostHarness;
  const engine: AgentRunEngineLike = {
    run: vi.fn(async () => {
      await runImpl(harness);
    }),
    abort: vi.fn(),
    resolveConfirm: vi.fn(),
    resolveDataGrant: vi.fn(),
    resolveHandover: vi.fn(),
    setApprovedPlan: vi.fn(),
    focusHandoverTab: vi.fn(async () => true),
    openSource: vi.fn(async () => true),
    closeWorkspaceTabs: vi.fn(async () => null),
    collapseWorkspaceGroup: vi.fn(async () => null),
    restoreWorkspace: vi.fn(async () => null),
  };
  harness.engine = engine;
  harness.host = new AgentRunHost({
    storage,
    ...extra,
    createEngine: (hooks) => {
      capturedHooks = hooks;
      return engine;
    },
  });
  return harness;
}

function installRuntime(harness: HostHarness) {
  const connect = vi.fn(() => {
    const clientMessageListeners: Array<(msg: unknown) => void> = [];
    const serverMessageListeners: Array<(msg: unknown) => void> = [];
    const clientDisconnectListeners: Array<() => void> = [];
    const serverDisconnectListeners: Array<() => void> = [];
    const clientPort = {
      name: 'agent-run',
      postMessage: (message: unknown) => {
        for (const fn of [...serverMessageListeners]) fn(message);
      },
      onMessage: { addListener: (fn: (msg: unknown) => void) => clientMessageListeners.push(fn) },
      onDisconnect: { addListener: (fn: () => void) => clientDisconnectListeners.push(fn) },
      disconnect: () => {
        for (const fn of [...serverDisconnectListeners]) fn();
      },
    };
    const serverPort: AgentRunHostPort = {
      postMessage: (message) => {
        for (const fn of [...clientMessageListeners]) fn(message);
      },
      onMessage: { addListener: (fn) => serverMessageListeners.push(fn) },
      onDisconnect: { addListener: (fn) => serverDisconnectListeners.push(fn) },
    };
    harness.host.connectPort(serverPort, { tab: { windowId: 1 } });
    return clientPort;
  });
  (globalThis.browser as unknown as { runtime: { connect: typeof connect } }).runtime.connect =
    connect;
  return connect;
}

const originalBrowser = globalThis.browser;

beforeEach(() => {
  (globalThis as { browser?: unknown }).browser = {
    ...(originalBrowser as object),
    runtime: { connect: vi.fn() },
  };
});

afterEach(() => {
  (globalThis as { browser?: unknown }).browser = originalBrowser;
  vi.clearAllMocks();
});

describe('useAgent 后台运行连接（#447）', () => {
  it('StrictMode 下重复连接只产生一次运行，重载后接续同一条流式消息且完成结果只出现一次', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHostHarness(async (h) => {
      h.emitState();
      h.emitMessage({ id: 'u1', role: 'user', content: '你好', timestamp: 1, status: 'complete' });
      h.emitMessage({
        id: 'a1',
        role: 'assistant',
        content: '片段',
        timestamp: 2,
        status: 'streaming',
      });
      await gate;
    });
    const connect = installRuntime(harness);

    const firstMessages = new Map<string, string>();
    const first = renderHook(() => useAgent({ mode: 'background' }), {
      wrapper: ({ children }) => createElement(StrictMode, null, children),
    });
    const firstCallbacks: AgentCallbacks = {
      onMessage: (msg) => firstMessages.set(msg.id, msg.content ?? ''),
    };
    act(() => {
      first.result.current.setCallbacks(firstCallbacks);
      first.result.current.attachConversation('conv-1');
    });
    let firstRun: Promise<void> = Promise.resolve();
    act(() => {
      firstRun = first.result.current.run('conv-1', '你好', PAYLOAD_PROVIDER, 'm');
    });
    await waitFor(() => expect(harness.engine.run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(firstMessages.get('a1')).toBe('片段'));

    // 界面重载：卸载旧视图（连接断开不是停止指令）
    first.unmount();
    expect(harness.storage.data['ba:agent-run:conv-1']).toBeTruthy();

    const reloadedMessages = new Map<string, string>();
    const second = renderHook(() => useAgent({ mode: 'background' }));
    act(() => {
      second.result.current.setCallbacks({
        onMessage: (msg) => reloadedMessages.set(msg.id, msg.content ?? ''),
      });
      second.result.current.attachConversation('conv-1');
    });
    await waitFor(() => expect(reloadedMessages.get('a1')).toBe('片段'));
    expect(harness.engine.run).toHaveBeenCalledTimes(1);
    expect(second.result.current.runState).toBe('running');

    // 运行中完成：同一消息 ID 只保留一个最终结果
    act(() => {
      harness.emitMessage({
        id: 'a1',
        role: 'assistant',
        content: '最终结果',
        timestamp: 2,
        status: 'complete',
      });
      harness.emitState({
        status: 'idle',
        runState: 'idle',
        lastRunOutcome: 'complete',
        runningConversationId: null,
      });
      release();
    });
    // 旧视图已卸载，其本地派发等待者不再接收广播；这里等待仍在线的重载视图收到终态。
    void firstRun;
    await waitFor(() => expect(reloadedMessages.get('a1')).toBe('最终结果'));
    const finalCount = [...reloadedMessages.values()].filter((c) => c === '最终结果').length;
    expect(finalCount).toBe(1);
    expect(reloadedMessages.has('a1')).toBe(true);
    expect(harness.engine.run).toHaveBeenCalledTimes(1);
    // StrictMode 期间可能有重复连接，但不能产生第二个有效运行
    expect(connect.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(second.result.current.runState).toBe('idle');
  });


  it('多个视图同时连接同一会话：只启动一次运行，观察视图也看到进度但不重复请求', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHostHarness(async (h) => {
      h.emitState();
      h.emitMessage({ id: 'u1', role: 'user', content: 'q', timestamp: 1, status: 'complete' });
      await gate;
    });
    installRuntime(harness);

    const viewA = renderHook(() => useAgent({ mode: 'background' }));
    const viewB = renderHook(() => useAgent({ mode: 'background' }));
    act(() => {
      viewA.result.current.setCallbacks({});
      viewB.result.current.setCallbacks({});
      viewA.result.current.attachConversation('conv-1');
      viewB.result.current.attachConversation('conv-1');
    });
    await waitFor(() => {
      expect(viewA.result.current.runState).toBe('idle');
    });

    let runA: Promise<void> = Promise.resolve();
    act(() => {
      runA = viewA.result.current.run('conv-1', 'q', PAYLOAD_PROVIDER, 'm');
    });
    await waitFor(() => expect(harness.engine.run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(viewA.result.current.runState).toBe('running'));
    expect(viewB.result.current.runState).toBe('running');
    expect(viewA.result.current.hasControl).toBe(true);
    expect(viewB.result.current.hasControl).toBe(false);

    // 第二个视图重复发送不会启动第二次运行，只等待同一运行结束
    let runB: Promise<void> = Promise.resolve();
    act(() => {
      runB = viewB.result.current.run('conv-1', 'q', PAYLOAD_PROVIDER, 'm');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.engine.run).toHaveBeenCalledTimes(1);

    act(() => {
      harness.emitMessage({
        id: 'a1',
        role: 'assistant',
        content: 'done',
        timestamp: 2,
        status: 'complete',
      });
      harness.emitState({
        status: 'idle',
        runState: 'idle',
        lastRunOutcome: 'complete',
        runningConversationId: null,
      });
      release();
    });
    await act(async () => {
      await Promise.all([runA, runB]);
    });
    expect(viewB.result.current.runState).toBe('idle');
  });

  it('接管操作端必须由显式调用触发，焦点/视图切换不自动接管也不自动审批', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHostHarness(async (h) => {
      h.emitState();
      h.hooks().getCallbacks().onConfirm?.({
        toolName: 'tabs_close',
        params: {},
        affectedObjects: [],
        warnings: [],
      });
      h.hooks().getCallbacks().onDataGrant?.({
        providerId: 'p',
        providerName: 'P',
        sensitivity: 'sensitive',
        reason: 'r',
        purpose: 'chat',
      });
      await gate;
    });
    installRuntime(harness);

    const viewA = renderHook(() => useAgent({ mode: 'background' }));
    const viewB = renderHook(() => useAgent({ mode: 'background' }));
    const viewBConfirm: unknown[] = [];
    const viewBDataGrant: unknown[] = [];
    act(() => {
      viewA.result.current.setCallbacks({});
      viewB.result.current.setCallbacks({
        onConfirm: (req) => viewBConfirm.push(req),
        onDataGrant: (req) => viewBDataGrant.push(req),
      });
      viewA.result.current.attachConversation('conv-1');
      viewB.result.current.attachConversation('conv-1');
    });
    await waitFor(() => expect(viewB.result.current.runState).toBe('idle'));

    let runA: Promise<void> = Promise.resolve();
    act(() => {
      runA = viewA.result.current.run('conv-1', 'q', PAYLOAD_PROVIDER, 'm');
    });
    await waitFor(() => expect(harness.engine.run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(viewB.result.current.runState).toBe('running'));
    expect(viewA.result.current.hasControl).toBe(true);
    expect(viewB.result.current.hasControl).toBe(false);
    expect(viewBConfirm).toHaveLength(1);
    expect(viewBDataGrant).toHaveLength(1);
    const confirmId = (viewBConfirm[0] as { pendingRequestId?: string }).pendingRequestId!;
    const dataGrantId = (viewBDataGrant[0] as { pendingRequestId?: string }).pendingRequestId!;
    expect(confirmId).toBeTruthy();
    expect(dataGrantId).toBeTruthy();

    // 视图获得焦点/可见性变化不构成接管，也不构成审批或数据授权
    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(viewB.result.current.hasControl).toBe(false);
    expect(harness.engine.resolveConfirm).not.toHaveBeenCalled();
    expect(harness.engine.resolveDataGrant).not.toHaveBeenCalled();

    // 非操作端提交审批被后台拒绝（携带正确请求身份也不行）
    await act(async () => {
      expect(await viewB.result.current.resolveConfirm('approve', confirmId)).toBe(false);
      expect(await viewB.result.current.resolveDataGrant('once', dataGrantId)).toBe(false);
    });
    expect(harness.engine.resolveConfirm).not.toHaveBeenCalled();
    expect(harness.engine.resolveDataGrant).not.toHaveBeenCalled();

    // 用户显式点击接管后才获得控制权，原待确认请求仍保留
    let taken = false;
    await act(async () => {
      taken = await viewB.result.current.takeControl();
    });
    expect(taken).toBe(true);
    expect(viewB.result.current.hasControl).toBe(true);
    expect(viewA.result.current.hasControl).toBe(false);
    expect(viewBConfirm).toHaveLength(1);
    expect(viewBDataGrant).toHaveLength(1);
    expect(harness.engine.resolveConfirm).not.toHaveBeenCalled();
    expect(harness.engine.resolveDataGrant).not.toHaveBeenCalled();

    // 过期端 A 的审批被拒绝；新操作端 B 显式结算一次后请求清空
    await act(async () => {
      expect(await viewA.result.current.resolveConfirm('approve', confirmId)).toBe(false);
      expect(await viewB.result.current.resolveConfirm('approve', confirmId)).toBe(true);
    });
    await waitFor(() => expect(harness.engine.resolveConfirm).toHaveBeenCalledTimes(1));
    expect(harness.engine.resolveConfirm).toHaveBeenCalledWith('approve');

    act(() => {
      harness.emitState({
        status: 'idle',
        runState: 'idle',
        lastRunOutcome: 'complete',
        runningConversationId: null,
      });
      release();
    });
    await act(async () => {
      await runA;
    });
    // 观察端收到终态后恢复空闲输入资格（hasControl=true 且 runState=idle）
    await waitFor(() => expect(viewB.result.current.runState).toBe('idle'));
    expect(viewB.result.current.hasControl).toBe(true);
    expect(viewA.result.current.hasControl).toBe(true);
    // 运行结束后不能再接管（无活动运行）
    await act(async () => {
      expect(await viewB.result.current.takeControl()).toBe(false);
    });
  });

  it('跨会话运行只同步全局忙碌状态，不把审批请求污染到其它会话视图', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHostHarness(async (h) => {
      h.emitState();
      h.hooks().getCallbacks().onConfirm?.({
        toolName: 'tabs_close',
        params: {},
        affectedObjects: [],
        warnings: [],
      });
      await gate;
    });
    installRuntime(harness);

    const viewX = renderHook(() => useAgent({ mode: 'background' }));
    const viewY = renderHook(() => useAgent({ mode: 'background' }));
    const yConfirm: unknown[] = [];
    act(() => {
      viewX.result.current.setCallbacks({});
      viewY.result.current.setCallbacks({ onConfirm: (req) => yConfirm.push(req) });
      viewX.result.current.attachConversation('conv-1');
      viewY.result.current.attachConversation('conv-2');
    });
    await waitFor(() => expect(viewX.result.current.runState).toBe('idle'));
    await waitFor(() => expect(viewY.result.current.runState).toBe('idle'));

    let runX: Promise<void> = Promise.resolve();
    act(() => {
      runX = viewX.result.current.run('conv-1', 'q', PAYLOAD_PROVIDER, 'm');
    });
    await waitFor(() => expect(harness.engine.run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(viewY.result.current.runState).toBe('running'));

    // Y 只看到全局忙碌（runningConversationId=conv-1），但不接收 X 的审批弹窗/上下文
    expect(viewY.result.current.runningConversationId).toBe('conv-1');
    expect(yConfirm).toHaveLength(0);
    expect(viewY.result.current.hasControl).toBe(true);
    // Y 没有当前会话运行上下文，不能借接管按钮夺走 X 的操作端
    await act(async () => {
      expect(await viewY.result.current.takeControl()).toBe(false);
    });
    await waitFor(() => expect(viewY.result.current.hasControl).toBe(true));

    // Y 切回自己的会话 X 后重新附着，才拿到待确认请求（带请求身份）
    act(() => {
      viewY.result.current.attachConversation('conv-1');
    });
    await waitFor(() => expect(yConfirm).toHaveLength(1));
    expect((yConfirm[0] as { pendingRequestId?: string }).pendingRequestId).toBeTruthy();
    expect(viewY.result.current.hasControl).toBe(false);

    act(() => {
      harness.emitState({
        status: 'idle',
        runState: 'idle',
        lastRunOutcome: 'complete',
        runningConversationId: null,
      });
      release();
    });
    await act(async () => {
      await runX;
    });
    await waitFor(() => expect(viewY.result.current.runState).toBe('idle'));
    expect(viewY.result.current.hasControl).toBe(true);
  });

  it('过期终态不会清掉后续新运行的上下文', async () => {
    const listeners: Array<(msg: unknown) => void> = [];
    const clientPort = {
      name: 'agent-run',
      postMessage: vi.fn(),
      onMessage: { addListener: (fn: (msg: unknown) => void) => listeners.push(fn) },
      onDisconnect: { addListener: vi.fn() },
      disconnect: vi.fn(),
    };
    (globalThis.browser as unknown as { runtime: { connect: unknown } }).runtime.connect = vi.fn(
      () => clientPort,
    );
    const view = renderHook(() => useAgent({ mode: 'background' }));
    act(() => {
      view.result.current.setCallbacks({});
      view.result.current.attachConversation('conv-1');
    });
    const emit = (msg: unknown) => {
      act(() => {
        for (const fn of [...listeners]) fn(msg);
      });
    };
    // 先进入运行 1（观察端），收到终态后恢复空闲
    emit({
      protocol: 'agent-run',
      type: 'snapshot',
      requestId: 's1',
      conversationId: 'conv-1',
      run: {
        runId: 'run-1',
        conversationId: 'conv-1',
        status: 'running',
        runState: 'running',
        error: null,
        lastRunOutcome: null,
        runningConversationId: 'conv-1',
        runPageTarget: null,
        messages: [],
        confirmRequest: null,
        dataGrantRequest: null,
        handoverRequest: null,
        tokenUsage: null,
        workspace: null,
        control: false,
        controlEpoch: 1,
      },
      activeRun: null,
    });
    expect(view.result.current.hasControl).toBe(false);
    emit({
      protocol: 'agent-run',
      type: 'finished',
      conversationId: 'conv-1',
      runId: 'run-1',
      runState: 'idle',
      lastRunOutcome: 'complete',
    });
    expect(view.result.current.runState).toBe('idle');
    expect(view.result.current.hasControl).toBe(true);

    // 新运行 2 开始
    emit({
      protocol: 'agent-run',
      type: 'state',
      conversationId: 'conv-1',
      runId: 'run-2',
      state: {
        status: 'running',
        runState: 'running',
        error: null,
        lastRunOutcome: null,
        runningConversationId: 'conv-1',
        runPageTarget: null,
      },
    });
    // 迟到的旧运行 1 终态不能把运行 2 的上下文/忙碌状态清掉
    emit({
      protocol: 'agent-run',
      type: 'finished',
      conversationId: 'conv-1',
      runId: 'run-1',
      runState: 'idle',
      lastRunOutcome: 'complete',
    });
    expect(view.result.current.runState).toBe('running');
    expect(view.result.current.runningConversationId).toBe('conv-1');
  });

  it('后台执行者丢失后重新附着得到 interrupted 状态并触发历史重载，而非伪报运行中', async () => {
    const storage = createArea();
    const record: AgentRunRecord = {
      version: 1,
      runId: 'run-lost',
      conversationId: 'conv-1',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
    };
    storage.data['ba:agent-run:conv-1'] = record;
    const harness = createHostHarness(async () => undefined, storage);
    installRuntime(harness);

    const view = renderHook(() => useAgent({ mode: 'background' }));
    const revisionBefore = view.result.current.historyRevision;
    act(() => {
      view.result.current.attachConversation('conv-1');
    });
    await waitFor(() => expect(view.result.current.runState).toBe('interrupted'));
    expect(view.result.current.status).toBe('idle');
    expect(view.result.current.historyRevision).toBeGreaterThan(revisionBefore);
    expect(harness.engine.run).not.toHaveBeenCalled();
  });

  it('暂停记录附带给界面，手动继续经后台重新核验后才启动只读续跑', async () => {
    const pause = {
      reason: 'unexpected-navigation' as const,
      canResume: true,
      pausedAt: 10,
      lastProgress: {
        completedToolCalls: 2,
        lastTool: { toolName: 'tab_navigate', sideEffect: 'navigation' as const },
        expectedUrl: 'https://shop-b.test/item',
        tabId: 7,
        windowId: 1,
      },
    };
    const storage = createArea();
    storage.data['ba:agent-run:conv-1'] = {
      version: 1,
      runId: 'run-old',
      conversationId: 'conv-1',
      status: 'interrupted',
      startedAt: 1,
      updatedAt: 2,
      continuity: {
        completedToolCalls: 2,
        lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' as const },
        expectedNavigation: createExpectedNavigation({
          tabId: 7,
          windowId: 1,
          fromUrl: 'https://shop-a.test/',
          toUrl: 'https://shop-b.test/item',
          toolName: 'tab_navigate',
          requestedAt: 1,
        })!,
        originTab: { tabId: 7, windowId: 1, displayUrl: 'https://shop-a.test' },
        providerId: 'p',
        model: 'm',
      },
      pause,
    } satisfies AgentRunRecord;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const verify = vi.fn(async () => ({
      action: 'resume' as const,
      target: {
        tabId: 7,
        windowId: 1,
        displayUrl: 'https://shop-b.test/item',
        url: 'https://shop-b.test/item',
        title: 'B',
      },
      nextStep: null,
      requireFreshPageState: true as const,
      readOnlyOnly: true as const,
    }));
    const harness = createHostHarness(
      async () => {
        await gate;
      },
      storage,
      {
        continuation: {
          verify,
          resolveProvider: async () => ({
            providerConfig: PAYLOAD_PROVIDER,
            model: 'm',
            pageTarget: {
              windowId: 1,
              tabId: 7,
              url: 'https://shop-b.test/item',
              boundAt: 1,
            },
          }),
        },
      },
    );
    installRuntime(harness);
    const view = renderHook(() => useAgent({ mode: 'background' }));
    act(() => {
      view.result.current.setCallbacks({});
      view.result.current.attachConversation('conv-1');
    });
    await waitFor(() => expect(view.result.current.pause?.reason).toBe('unexpected-navigation'));
    expect(view.result.current.pause?.lastProgress.completedToolCalls).toBe(2);
    expect(harness.engine.run).not.toHaveBeenCalled();

    let resumed = false;
    await act(async () => {
      resumed = await view.result.current.resumeTask();
    });
    expect(resumed).toBe(true);
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ mode: 'manual' }));
    expect(harness.engine.run).toHaveBeenCalledTimes(1);
    expect(view.result.current.pause).toBeNull();
    release();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it('实时暂停收到 interrupted finished 后保留 pausedRunRef，使继续按钮可用', async () => {
    const pause = {
      reason: 'unexpected-navigation' as const,
      canResume: true,
      pausedAt: 10,
      lastProgress: { completedToolCalls: 2 },
    };
    const updated = { ...pause, reason: 'permission-changed' as const, pausedAt: 20 };
    const verify = vi.fn(async () => ({ action: 'pause' as const, pause: updated }));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = createHostHarness(
      async (h) => {
        h.hooks().onRunProgress({ pause });
        await gate;
      },
      createArea(),
      {
        continuation: {
          verify,
          resolveProvider: async () => null,
        },
      },
    );
    installRuntime(harness);
    const view = renderHook(() => useAgent({ mode: 'background' }));
    act(() => {
      view.result.current.setCallbacks({});
      view.result.current.attachConversation('conv-1');
    });
    let runPromise: Promise<void> = Promise.resolve();
    act(() => {
      runPromise = view.result.current.run('conv-1', '任务', PAYLOAD_PROVIDER, 'm');
    });
    await waitFor(() => expect(harness.engine.run).toHaveBeenCalledTimes(1));
    release();
    await act(async () => {
      await runPromise;
    });
    await waitFor(() => expect(view.result.current.runState).toBe('interrupted'));
    const record = harness.storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
    expect(record.runId).toBeTruthy();

    let resumed = true;
    await act(async () => {
      resumed = await view.result.current.resumeTask();
    });
    expect(resumed).toBe(false);
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'manual',
        record: expect.objectContaining({ runId: record.runId }),
      }),
    );
    expect(view.result.current.pause).toEqual(updated);
  });

  it('恢复 snapshot 出现新 runId 时结算该会话旧 runId 的派发等待者', async () => {
    const listeners: Array<(msg: unknown) => void> = [];
    const posted: Array<Record<string, unknown>> = [];
    const clientPort = {
      name: 'agent-run',
      postMessage: (message: Record<string, unknown>) => {
        posted.push(message);
        if (message.type === 'start') {
          for (const fn of [...listeners]) {
            fn({
              protocol: 'agent-run',
              type: 'response',
              requestId: message.requestId,
              ok: true,
              result: { started: true, runId: 'run-old', existing: false },
            });
          }
        }
      },
      onMessage: { addListener: (fn: (msg: unknown) => void) => listeners.push(fn) },
      onDisconnect: { addListener: vi.fn() },
      disconnect: vi.fn(),
    };
    (globalThis.browser as unknown as { runtime: { connect: unknown } }).runtime.connect = vi.fn(
      () => clientPort,
    );
    const view = renderHook(() => useAgent({ mode: 'background' }));
    act(() => {
      view.result.current.setCallbacks({});
      view.result.current.attachConversation('conv-1');
    });
    const emit = (msg: unknown) => {
      act(() => {
        for (const fn of [...listeners]) fn(msg);
      });
    };
    // 初始快照：无活动运行
    emit({
      protocol: 'agent-run',
      type: 'snapshot',
      requestId: 's0',
      conversationId: 'conv-1',
      run: null,
      activeRun: null,
    });
    let runDone = false;
    let runPromise: Promise<void> = Promise.resolve();
    act(() => {
      runPromise = view.result.current.run('conv-1', '任务', PAYLOAD_PROVIDER, 'm').then(() => {
        runDone = true;
      });
    });
    await waitFor(() => expect(posted.some((m) => m.type === 'start')).toBe(true));
    // 后台恢复出新 runId 的 snapshot（recovered=interrupted），旧 runId 的等待者必须结算
    emit({
      protocol: 'agent-run',
      type: 'snapshot',
      requestId: 's1',
      conversationId: 'conv-1',
      recovered: 'interrupted',
      run: {
        runId: 'run-new',
        conversationId: 'conv-1',
        status: 'running',
        runState: 'running',
        error: null,
        lastRunOutcome: null,
        runningConversationId: 'conv-1',
        runPageTarget: null,
        messages: [],
        confirmRequest: null,
        dataGrantRequest: null,
        handoverRequest: null,
        tokenUsage: null,
        workspace: null,
        control: true,
        controlEpoch: 1,
      },
      activeRun: null,
    });
    await act(async () => {
      await runPromise;
    });
    expect(runDone).toBe(true);
  });
});

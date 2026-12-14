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
    await act(async () => {
      await firstRun;
    });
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

    // 视图获得焦点/可见性变化不构成接管，也不构成审批或数据授权
    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(viewB.result.current.hasControl).toBe(false);
    expect(harness.engine.resolveConfirm).not.toHaveBeenCalled();
    expect(harness.engine.resolveDataGrant).not.toHaveBeenCalled();

    // 非操作端提交审批被后台拒绝
    act(() => {
      viewB.result.current.resolveConfirm('approve');
    });
    await waitFor(() => {
      expect(harness.engine.resolveConfirm).not.toHaveBeenCalled();
    });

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
    act(() => {
      viewA.result.current.resolveConfirm('approve');
      viewB.result.current.resolveConfirm('approve');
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
    // 运行结束后不能再接管
    await act(async () => {
      expect(await viewB.result.current.takeControl()).toBe(false);
    });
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
});

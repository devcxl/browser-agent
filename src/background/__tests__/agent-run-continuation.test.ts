import { describe, expect, it, vi } from 'vitest';
import {
  AgentRunHost,
  type AgentRunContinuationHooks,
  type AgentRunEngineHooks,
  type AgentRunEngineLike,
  type AgentRunHostPort,
  type AgentRunHostSender,
  type AgentRunMessageStore,
  type AgentRunRecordArea,
} from '../agent-run-host';
import type {
  AgentRunClientCommand,
  AgentRunHostMessage,
  AgentRunRecord,
} from '@/shared/agent-run';
import { AGENT_RUN_PROTOCOL } from '@/shared/agent-run';
import {
  createExpectedNavigation,
  type ContinuationDecision,
  type PageTaskPauseInfo,
} from '@/shared/run-continuity';
import type { StoredMessage } from '@/shared/types/conversation';
import type { PageTargetBinding } from '@/shared/types/page-target';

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

function createMessageStore() {
  const saved: StoredMessage[] = [];
  const marked: Array<{ conversationId: string; runId: string; status: string }> = [];
  const deleted: Array<{ conversationId: string; runId: string }> = [];
  const store: AgentRunMessageStore = {
    saveRunMessage: vi.fn(async (_conversationId, message) => {
      const idx = saved.findIndex((item) => item.id === message.id);
      if (idx >= 0) saved[idx] = message;
      else saved.push(message);
    }),
    markRunMessages: vi.fn(async (conversationId, runId, status) => {
      marked.push({ conversationId, runId, status });
    }),
    deleteRunMessages: vi.fn(async (conversationId, runId) => {
      deleted.push({ conversationId, runId });
    }),
  };
  return { store, saved, marked, deleted };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function connect(host: AgentRunHost, sender: AgentRunHostSender = { tab: { windowId: 1 } }) {
  const messages: AgentRunHostMessage[] = [];
  let onMessage: ((msg: unknown) => void) | undefined;
  let onDisconnect: (() => void) | undefined;
  const port: AgentRunHostPort = {
    onMessage: {
      addListener: (fn) => {
        onMessage = fn;
      },
    },
    onDisconnect: {
      addListener: (fn) => {
        onDisconnect = fn;
      },
    },
    postMessage: (msg) => {
      messages.push(msg as AgentRunHostMessage);
    },
  };
  host.connectPort(port, sender);
  return {
    messages,
    send: (cmd: AgentRunClientCommand) => onMessage?.(cmd),
    disconnect: () => onDisconnect?.(),
    last: (type: AgentRunHostMessage['type']) =>
      [...messages].reverse().find((msg) => msg.type === type),
    ofType: <T extends AgentRunHostMessage['type']>(type: T) =>
      messages.filter((msg): msg is Extract<AgentRunHostMessage, { type: T }> => msg.type === type),
  };
}

const BASE_CONTINUITY: AgentRunRecord['continuity'] = {
  completedToolCalls: 2,
  lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
  expectedNavigation: createExpectedNavigation({
    tabId: 7,
    windowId: 1,
    fromUrl: 'https://shop-a.test',
    toUrl: 'https://shop-b.test/item',
    toolName: 'tab_navigate',
    requestedAt: 1,
  }),
  originTab: { tabId: 7, windowId: 1, displayUrl: 'https://shop-a.test' },
  permissionFingerprint: 'fp-1',
  providerId: 'p',
  model: 'm',
};

const PROVIDER = {
  id: 'p',
  name: 'Provider',
  endpoint: 'https://api.example.com',
  apiKey: 'key',
  models: { m: { id: 'm', name: 'M' } },
  isLocal: false,
};

const RESUME_TARGET = {
  tabId: 7,
  windowId: 1,
  displayUrl: 'https://shop-b.test/item',
  url: 'https://shop-b.test/item',
  title: 'B',
};

const RESUME_DECISION: ContinuationDecision = {
  action: 'resume',
  target: RESUME_TARGET,
  nextStep: null,
  requireFreshPageState: true,
  readOnlyOnly: true,
};

const PAUSE_INFO: PageTaskPauseInfo = {
  reason: 'unexpected-navigation',
  canResume: true,
  pausedAt: 9,
  lastProgress: {
    completedToolCalls: 2,
    lastTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
    expectedUrl: 'https://shop-b.test/item',
    tabId: 7,
    windowId: 1,
  },
};

function lostRecord(patch: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return {
    version: 1,
    runId: 'run-old',
    conversationId: 'conv-1',
    status: 'running',
    startedAt: 1,
    updatedAt: 2,
    continuity: BASE_CONTINUITY,
    ...patch,
  };
}

function setup(
  options: {
    engineRun?: (
      hooks: AgentRunEngineHooks,
      ...args: Parameters<AgentRunEngineLike['run']>
    ) => Promise<void>;
    continuation?: AgentRunContinuationHooks;
    record?: AgentRunRecord;
    storage?: ReturnType<typeof createArea>;
    hostOptions?: Partial<import('../agent-run-host').AgentRunHostOptions>;
  } = {},
) {
  const storage = options.storage ?? createArea();
  if (options.record) storage.data['ba:agent-run:conv-1'] = options.record;
  const messages = createMessageStore();
  let hooks: AgentRunEngineHooks | undefined;
  const engine: AgentRunEngineLike = {
    run: vi.fn(async (...args: Parameters<AgentRunEngineLike['run']>) => {
      if (options.engineRun) await options.engineRun(hooks!, ...args);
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
  const verify = vi.fn<AgentRunContinuationHooks['verify']>(
    options.continuation?.verify ?? (async () => RESUME_DECISION),
  );
  const resolveProvider = vi.fn<AgentRunContinuationHooks['resolveProvider']>(
    options.continuation?.resolveProvider ??
      (async () => ({
        providerConfig: PROVIDER,
        model: 'm',
        modelConfig: PROVIDER.models.m,
        pageTarget: {
          windowId: RESUME_TARGET.windowId,
          tabId: RESUME_TARGET.tabId,
          url: RESUME_TARGET.url,
          title: RESUME_TARGET.title,
          boundAt: 10,
        } satisfies PageTargetBinding,
      })),
  );
  const host = new AgentRunHost({
    storage,
    messageStore: messages.store,
    ...(options.continuation !== undefined ? { continuation: { verify, resolveProvider } } : {}),
    ...options.hostOptions,
    createEngine: (h) => {
      hooks = h;
      return engine;
    },
  });
  return {
    host,
    engine: engine as AgentRunEngineLike & { run: ReturnType<typeof vi.fn> },
    messages,
    storage,
    verify,
    resolveProvider,
    getHooks: () => hooks!,
  };
}

describe('跨站安全续跑（#449）', () => {
  it('执行者丢失且条件全部核实：自动只读续跑，不重发原请求、不新增用户消息', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, messages, verify, resolveProvider } = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          modelConfig: PROVIDER.models.m,
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            title: RESUME_TARGET.title,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        await gate;
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    await flush();

    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'auto',
        record: expect.objectContaining({ runId: 'run-old' }),
      }),
    );
    expect(resolveProvider).toHaveBeenCalledTimes(1);
    expect(engine.run).toHaveBeenCalledTimes(1);
    const runArgs = engine.run.mock.calls[0]!;
    expect(runArgs[0]).toBe('conv-1');
    expect(runArgs[1]).toBe('');
    expect(runArgs[2]).toBe(PROVIDER);
    expect(runArgs[3]).toBe('m');
    expect(runArgs[9]).toMatchObject({ tabId: 7, url: RESUME_TARGET.url });
    expect(runArgs[10]).toEqual({ previous: BASE_CONTINUITY });

    // 旧执行者的已知片段被标记中断（保留片段），不删除
    expect(messages.marked).toContainEqual({
      conversationId: 'conv-1',
      runId: 'run-old',
      status: 'interrupted',
    });
    expect(messages.deleted).toHaveLength(0);

    const snapshot = client.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runState).toBe('running');
    expect(snapshot.run?.runId).toBe(testRunId(host));
    expect(snapshot.run?.runId).not.toBe('run-old');
    expect(snapshot.recovered).toBe('interrupted');
    // 同一任务身份在记录中更新为新执行者
    const record = ((await (
      host as unknown as { readRecord: (id: string) => Promise<AgentRunRecord> }
    ).readRecord('conv-1')) ?? null)!;
    expect(record.runId).not.toBe('run-old');
    expect(record.status).toBe('running');
    release();
    await flush();
    await flush();
  });

  it('核验失败时暂停并展示原因与最后进度，不启动新运行', async () => {
    const pausedDecision: ContinuationDecision = {
      action: 'pause',
      pause: PAUSE_INFO,
    };
    const { host, engine, messages, storage } = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => pausedDecision,
        resolveProvider: async () => null,
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();

    expect(engine.run).not.toHaveBeenCalled();
    expect(messages.marked).toContainEqual({
      conversationId: 'conv-1',
      runId: 'run-old',
      status: 'interrupted',
    });
    const snapshot = client.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runState).toBe('interrupted');
    expect(snapshot.run?.pause).toEqual(PAUSE_INFO);
    expect(snapshot.recovered).toBe('interrupted');
    const record = storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
    expect(record.status).toBe('interrupted');
    expect(record.pause).toEqual(PAUSE_INFO);
    expect(record.continuity).toEqual(BASE_CONTINUITY);
  });

  it('核验抛错按无法核实暂停；Provider 不可用时暂停 provider-unavailable', async () => {
    const throwing = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => {
          throw new Error('rpc down');
        },
        resolveProvider: async () => null,
      },
    });
    const c1 = connect(throwing.host);
    c1.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    const s1 = c1.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(s1.run?.pause?.reason).toBe('target-unverified');
    expect(throwing.engine.run).not.toHaveBeenCalled();

    const noProvider = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
    });
    const c2 = connect(noProvider.host);
    c2.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    const s2 = c2.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(s2.run?.pause?.reason).toBe('provider-unavailable');
    expect(noProvider.engine.run).not.toHaveBeenCalled();
  });

  it('写/破坏性结果未知不自动续跑，标记 resultUnknown 并保留核对提示', async () => {
    const { host, engine, messages, verify } = setup({
      record: lostRecord({
        pendingSideEffect: 'write',
        status: 'waitingConfirmation',
      }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    expect(verify).not.toHaveBeenCalled();
    expect(engine.run).not.toHaveBeenCalled();
    expect(messages.marked).toContainEqual({
      conversationId: 'conv-1',
      runId: 'run-old',
      status: 'resultUnknown',
    });
    const snapshot = client.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runState).toBe('resultUnknown');
    expect(snapshot.run?.pause).toMatchObject({
      reason: 'result-unknown',
      canResume: false,
    });
  });

  it('等待接管时丢失：即便核验返回可继续也按 handover-pending 暂停', async () => {
    const { host, engine } = setup({
      record: lostRecord({ status: 'waitingHandover' }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    expect(engine.run).not.toHaveBeenCalled();
    const snapshot = client.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.pause?.reason).toBe('handover-pending');
  });

  it('已有活动运行时不启动第二份续跑（唯一执行者）', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, verify } = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        await gate;
      },
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-2',
        userMessage: 'q',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    expect(verify).not.toHaveBeenCalled();
    expect(engine.run).toHaveBeenCalledTimes(1);
    const snapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runId).toBe('run-old');
    expect(snapshot.run?.pause?.reason).toBe('executor-conflict');
    expect(snapshot.activeRun?.conversationId).toBe('conv-2');
    release();
    await flush();
    await flush();
  });

  it('手动继续需原 runId 与当前附着，重新核验通过后才启动只读续跑', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pausedRecord = lostRecord({ status: 'interrupted', pause: PAUSE_INFO });
    const verify = vi.fn<AgentRunContinuationHooks['verify']>(async () => RESUME_DECISION);
    const { host, engine, storage } = setup({
      record: pausedRecord,
      continuation: {
        verify,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        await gate;
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    // attach 对已有 interrupted 记录不会自动核验续跑
    expect(verify).not.toHaveBeenCalled();
    const snap = client.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snap.run?.pause).toEqual(PAUSE_INFO);

    // 错误 runId 被拒绝
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-bad',
      conversationId: 'conv-1',
      runId: 'wrong',
    });
    await flush();
    const bad = client.ofType('response').find((r) => r.requestId === 'r-bad');
    expect(bad?.ok).toBe(false);
    expect(engine.run).not.toHaveBeenCalled();

    // 正确 runId：manual 核验通过后启动续跑
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-ok',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'manual',
        record: expect.objectContaining({ runId: 'run-old' }),
      }),
    );
    const ok = client.ofType('response').find((r) => r.requestId === 'r-ok');
    expect(ok?.ok).toBe(true);
    expect((ok?.result as { resumed: boolean }).resumed).toBe(true);
    expect(engine.run).toHaveBeenCalledTimes(1);
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).status).toBe('running');
    release();
    await flush();
    await flush();
  });

  it('手动继续重新核验失败：更新暂停信息，不启动运行；结果未知无继续入口', async () => {
    const updatedPause: PageTaskPauseInfo = {
      ...PAUSE_INFO,
      reason: 'permission-changed',
      canResume: true,
      pausedAt: 20,
    };
    const { host, engine, storage } = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify: async ({ mode }) =>
          mode === 'manual' ? { action: 'pause', pause: updatedPause } : RESUME_DECISION,
        resolveProvider: async () => null,
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-1',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    const response = client.ofType('response').find((r) => r.requestId === 'r-1');
    expect(response?.ok).toBe(true);
    expect(response?.result).toEqual({ resumed: false, pause: updatedPause });
    expect(engine.run).not.toHaveBeenCalled();
    expect(storage.data['ba:agent-run:conv-1']).toMatchObject({
      status: 'interrupted',
      pause: updatedPause,
    });
  });

  it('结果未知记录的手动继续只返回核对提示，不启动运行', async () => {
    const { host, engine, verify } = setup({
      record: lostRecord({ status: 'resultUnknown', pause: PAUSE_INFO }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-1',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(verify).not.toHaveBeenCalled();
    expect(engine.run).not.toHaveBeenCalled();
    const response = client.ofType('response').find((r) => r.requestId === 'r-1');
    expect(response?.result).toEqual({ resumed: false, pause: PAUSE_INFO });
  });

  it('未附着会话或已有活动运行时拒绝手动继续', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine } = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
      engineRun: async () => {
        await gate;
      },
    });
    const unbound = connect(host);
    unbound.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-unbound',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(unbound.ofType('response').find((r) => r.requestId === 'r-unbound')?.ok).toBe(false);
    expect(engine.run).not.toHaveBeenCalled();

    const active = connect(host);
    active.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    // 占用一个活动运行
    active.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-1',
        userMessage: 'q',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    active.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-active',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    const rejected = active.ofType('response').find((r) => r.requestId === 'r-active');
    expect(rejected?.ok).toBe(false);
    release();
    await flush();
    await flush();
  });

  it('页面任务暂停收尾：保留中断记录/草稿不删除，并广播状态与暂停信息', async () => {
    const { host, messages, storage } = setup({
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
      engineRun: async (hooks) => {
        hooks.onState({
          status: 'idle',
          runState: 'interrupted',
          error: null,
          lastRunOutcome: 'abort',
          runningConversationId: null,
          runPageTarget: null,
          pause: PAUSE_INFO,
        });
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-1',
        userMessage: 'q',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    await flush();
    const record = storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
    expect(record.status).toBe('interrupted');
    expect(record.pause).toEqual(PAUSE_INFO);
    expect(messages.marked).toContainEqual({
      conversationId: 'conv-1',
      runId: record.runId,
      status: 'interrupted',
    });
    expect(messages.deleted).toHaveLength(0);
    const state = client.last('state') as Extract<AgentRunHostMessage, { type: 'state' }>;
    expect(state.state.pause).toEqual(PAUSE_INFO);
    const finished = client.last('finished') as Extract<AgentRunHostMessage, { type: 'finished' }>;
    expect(finished.runState).toBe('interrupted');
  });

  it('续跑创建可信目标会话并保留控制端标签来源；引擎续跑异常可收尾', async () => {
    const createTargetSession = vi.fn(() => ({}));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine } = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      hostOptions: { createTargetSession },
      engineRun: async () => {
        await gate;
      },
    });
    const client = connect(host, {
      tab: { id: 5, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    expect(createTargetSession).toHaveBeenCalledWith(1);
    expect(engine.run).toHaveBeenCalledTimes(1);
    release();
    await flush();
    await flush();

    // 续跑引擎抛错：记录不悬挂、不伪报仍在运行
    const failing = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        throw new Error('continue failed');
      },
    });
    const c2 = connect(failing.host, {
      tab: { id: 6, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    c2.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a2',
      conversationId: 'conv-1',
    });
    await flush();
    await flush();
    await flush();
    expect(failing.engine.run).toHaveBeenCalledTimes(1);
    expect(failing.host.getActiveRunId()).toBeNull();
  });

  it('解析 Provider/核验异常与无续跑钩子时都转为暂停而不是启动运行', async () => {
    // 自动续跑 resolveProvider 抛错
    const autoProviderFail = setup({
      record: lostRecord(),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => {
          throw new Error('config down');
        },
      },
    });
    const c1 = connect(autoProviderFail.host);
    c1.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    expect(autoProviderFail.engine.run).not.toHaveBeenCalled();
    const s1 = c1.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(s1.run?.pause?.reason).toBe('provider-unavailable');

    // 手动核验抛错 → target-unverified
    const manualVerifyFail = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify: async ({ mode }) => {
          if (mode === 'manual') throw new Error('verify down');
          return RESUME_DECISION;
        },
        resolveProvider: async () => null,
      },
    });
    const c2 = connect(manualVerifyFail.host);
    c2.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    c2.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r1',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(manualVerifyFail.engine.run).not.toHaveBeenCalled();
    expect(c2.ofType('response').find((r) => r.requestId === 'r1')?.result).toMatchObject({
      resumed: false,
      pause: { reason: 'target-unverified' },
    });

    // 手动 resolveProvider 抛错 / 返回 null 与核验通过但结果未知无 pause 的兜底
    const manualProviderFail = setup({
      record: lostRecord({ status: 'interrupted' }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => {
          throw new Error('provider down');
        },
      },
    });
    const c3 = connect(manualProviderFail.host);
    c3.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    c3.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r3',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(c3.ofType('response').find((r) => r.requestId === 'r3')?.result).toMatchObject({
      resumed: false,
      pause: { reason: 'provider-unavailable' },
    });
    expect(manualProviderFail.engine.run).not.toHaveBeenCalled();

    // 未配置续跑钩子：手动继续只返回暂停提示
    const noHooks = setup({
      record: lostRecord({ status: 'interrupted' }),
    });
    const c4 = connect(noHooks.host);
    c4.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    c4.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r4',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(noHooks.engine.run).not.toHaveBeenCalled();
    expect(c4.ofType('response').find((r) => r.requestId === 'r4')?.result).toMatchObject({
      resumed: false,
      pause: { reason: 'progress-unknown' },
    });

    // resultUnknown 无 pause 字段时手动继续兜底提示核对结果
    const unknownNoPause = setup({
      record: lostRecord({ status: 'resultUnknown' }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
    });
    const c5 = connect(unknownNoPause.host);
    c5.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    c5.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r5',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    expect(c5.ofType('response').find((r) => r.requestId === 'r5')?.result).toMatchObject({
      resumed: false,
      pause: { reason: 'result-unknown' },
    });
    expect(unknownNoPause.engine.run).not.toHaveBeenCalled();
  });

  it('暂停收尾时标记草稿失败不影响收尾，仍保留暂停记录', async () => {
    const { host, messages, storage } = setup({
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
      engineRun: async (hooks) => {
        hooks.onRunProgress({ pause: PAUSE_INFO });
        hooks.onState({
          status: 'idle',
          runState: 'interrupted',
          error: null,
          lastRunOutcome: 'abort',
          runningConversationId: null,
          runPageTarget: null,
          pause: PAUSE_INFO,
        });
      },
    });
    vi.mocked(messages.store.markRunMessages).mockRejectedValueOnce(new Error('mark fail'));
    const client = connect(host, {
      tab: { id: 8, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-1',
        userMessage: 'q',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    await flush();
    expect(storage.data['ba:agent-run:conv-1']).toMatchObject({
      status: 'interrupted',
      pause: PAUSE_INFO,
    });
  });

  it('运行中持久化低敏续跑检查点与暂停信息，不包含敏感正文', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, storage, getHooks } = setup({
      engineRun: async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.onRunProgress({ continuity: BASE_CONTINUITY });
        await gate;
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-1',
        userMessage: 'sensitive body',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    await flush();
    const record = storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
    expect(record.continuity).toEqual(BASE_CONTINUITY);
    expect(JSON.stringify(record)).not.toContain('sensitive body');
    expect(JSON.stringify(record)).not.toContain('key');
    expect(getHooks).toBeTypeOf('function');
    release();
    await flush();
    await flush();
  });

  it('并发附着同一丢失运行只启动一次续跑，第二个视图接上活动运行而非覆盖记录', async () => {
    let releaseVerify: () => void = () => {};
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });
    let releaseEngine: () => void = () => {};
    const engineGate = new Promise<void>((resolve) => {
      releaseEngine = resolve;
    });
    const verify = vi.fn<AgentRunContinuationHooks['verify']>(async () => {
      await verifyGate;
      return RESUME_DECISION;
    });
    const { host, engine, storage } = setup({
      record: lostRecord(),
      continuation: {
        verify,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        await engineGate;
      },
    });
    const a = connect(host);
    const b = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    await flush();
    releaseVerify();
    await flush();
    await flush();
    await flush();
    expect(engine.run).toHaveBeenCalledTimes(1);
    const activeRunId = host.getActiveRunId();
    expect(activeRunId).toBeTruthy();
    expect(activeRunId).not.toBe('run-old');
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).status).toBe('running');
    const bSnap = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(bSnap.run?.runId).toBe(activeRunId);
    releaseEngine();
    await flush();
    await flush();
  });

  it('手动续跑创建的活动运行仍遵循操作端代次与显式接管校验', async () => {
    let releaseEngine: () => void = () => {};
    const engineGate = new Promise<void>((resolve) => {
      releaseEngine = resolve;
    });
    const { host, engine } = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        await engineGate;
      },
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r1',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    const resumed = a.ofType('response').find((r) => r.requestId === 'r1');
    expect((resumed?.result as { resumed: boolean }).resumed).toBe(true);
    const runId = host.getActiveRunId()!;
    expect(runId).not.toBe('run-old');

    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run).toMatchObject({ runId, control: false, controlEpoch: 1 });
    // 旧代次/错误 runId 的接管被拒绝，正确代次可显式接管
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'tc-bad',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: 0,
    });
    await flush();
    expect(
      b.ofType('response').find((r) => r.requestId === 'tc-bad')?.result,
    ).toEqual({ granted: false, reason: 'control-changed' });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'tc-ok',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: 1,
    });
    await flush();
    expect(
      b.ofType('response').find((r) => r.requestId === 'tc-ok')?.result,
    ).toMatchObject({ granted: true, controlEpoch: 2 });
    expect(engine.run).toHaveBeenCalledTimes(1);
    releaseEngine();
    await flush();
    await flush();
  });

  it('手动继续检查 record.pause.canResume=false：持久化原因并拒绝，不重新核验', async () => {
    const unrecoverable: PageTaskPauseInfo = {
      ...PAUSE_INFO,
      reason: 'handover-pending',
      canResume: false,
    };
    const { host, engine, verify, storage } = setup({
      record: lostRecord({ status: 'interrupted', pause: unrecoverable }),
      continuation: {
        verify: async () => RESUME_DECISION,
        resolveProvider: async () => null,
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r1',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    const res = client.ofType('response').find((r) => r.requestId === 'r1');
    expect(res?.ok).toBe(true);
    expect(res?.result).toMatchObject({ resumed: false, pause: unrecoverable });
    expect(verify).not.toHaveBeenCalled();
    expect(engine.run).not.toHaveBeenCalled();
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).pause).toEqual(unrecoverable);
  });

  it('并发手动继续只启动一次，第二个视图失败且不覆盖新运行记录', async () => {
    let releaseVerify: () => void = () => {};
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });
    let releaseEngine: () => void = () => {};
    const engineGate = new Promise<void>((resolve) => {
      releaseEngine = resolve;
    });
    const verify = vi.fn<AgentRunContinuationHooks['verify']>(async () => {
      await verifyGate;
      return RESUME_DECISION;
    });
    const { host, engine, storage } = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
      engineRun: async () => {
        await engineGate;
      },
    });
    const a = connect(host);
    const b = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-a',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-b',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    releaseVerify();
    await flush();
    await flush();
    await flush();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(engine.run).toHaveBeenCalledTimes(1);
    const aRes = a.ofType('response').find((r) => r.requestId === 'r-a');
    expect((aRes?.result as { resumed: boolean }).resumed).toBe(true);
    const bRes = b.ofType('response').find((r) => r.requestId === 'r-b');
    expect(bRes?.ok).toBe(false);
    const activeRunId = host.getActiveRunId();
    expect(activeRunId).toBeTruthy();
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).runId).toBe(activeRunId);
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).status).toBe('running');
    releaseEngine();
    await flush();
    await flush();
  });

  it('手动继续期间客户端断开或切换会话：不得启动续跑或成为新控制端', async () => {
    let releaseVerify: () => void = () => {};
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });
    const verify = vi.fn<AgentRunContinuationHooks['verify']>(async () => {
      await verifyGate;
      return RESUME_DECISION;
    });
    const { host, engine, storage } = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify,
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-a',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    a.disconnect();
    releaseVerify();
    await flush();
    await flush();
    expect(engine.run).not.toHaveBeenCalled();
    expect(host.getActiveRunId()).toBeNull();
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).status).toBe('interrupted');
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).runId).toBe('run-old');

    // 核验期间切换会话（同一连接重新 attach 其他会话）也中止，不成为控制端
    let releaseVerify2: () => void = () => {};
    const verifyGate2 = new Promise<void>((resolve) => {
      releaseVerify2 = resolve;
    });
    const second = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify: async () => {
          await verifyGate2;
          return RESUME_DECISION;
        },
        resolveProvider: async () => ({
          providerConfig: PROVIDER,
          model: 'm',
          pageTarget: {
            windowId: 1,
            tabId: 7,
            url: RESUME_TARGET.url,
            boundAt: 10,
          },
        }),
      },
    });
    const b = connect(second.host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r-b',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b2',
      conversationId: 'conv-2',
    });
    await flush();
    releaseVerify2();
    await flush();
    await flush();
    expect(second.engine.run).not.toHaveBeenCalled();
    expect(second.host.getActiveRunId()).toBeNull();
    expect((second.storage.data['ba:agent-run:conv-1'] as AgentRunRecord).status).toBe(
      'interrupted',
    );
  });

  it('失败方 respondPause 不覆盖同会话已启动的新运行记录', async () => {
    let releaseVerify: () => void = () => {};
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });
    const updatedPause: PageTaskPauseInfo = {
      ...PAUSE_INFO,
      reason: 'permission-changed',
      pausedAt: 20,
    };
    const verify = vi.fn<AgentRunContinuationHooks['verify']>(async () => {
      await verifyGate;
      return { action: 'pause', pause: updatedPause };
    });
    let releaseEngine: () => void = () => {};
    const engineGate = new Promise<void>((resolve) => {
      releaseEngine = resolve;
    });
    const { host, engine, storage } = setup({
      record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
      continuation: {
        verify,
        resolveProvider: async () => null,
      },
      engineRun: async () => {
        await engineGate;
      },
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resumeTask',
      requestId: 'r1',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    await flush();
    // 核验未完成时同会话启动了新运行
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-1',
        userMessage: 'new task',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    const newRunId = host.getActiveRunId();
    expect(newRunId).toBeTruthy();
    releaseVerify();
    await flush();
    await flush();
    const res = client.ofType('response').find((r) => r.requestId === 'r1');
    expect(res?.ok).toBe(false);
    const record = storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
    expect(record.runId).toBe(newRunId);
    expect(record.status).toBe('running');
    expect(record.pause).toBeUndefined();
    expect(engine.run).toHaveBeenCalledTimes(1);
    releaseEngine();
    await flush();
    await flush();
  });


  it('新标签跟随来源动态取当前 controller 连接并携带 controlEpoch；来源不明不伪造', async () => {
    const opened: Array<Record<string, unknown>> = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, getHooks } = setup({
      hostOptions: {
        onOpenedTab: (info) => opened.push(info as unknown as Record<string, unknown>),
      },
      engineRun: async () => {
        await gate;
      },
    });
    const a = connect(host, {
      tab: { id: 5, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        conversationId: 'conv-1',
        userMessage: 'q',
        providerConfig: PROVIDER,
        model: 'm',
      },
    });
    await flush();
    await flush();
    const runId = host.getActiveRunId()!;
    getHooks().getCallbacks().onOpenedTab?.({
      tabId: 20,
      windowId: 1,
      url: 'https://shop-b.test/item',
      active: true,
    });
    expect(opened[0]).toMatchObject({
      runId,
      tabId: 20,
      sourceTabId: 5,
      sourceEmbedded: true,
      controlEpoch: 1,
    });
    expect(host.getActiveRunControl(runId)).toMatchObject({
      sourceTabId: 5,
      sourceEmbedded: true,
      controlEpoch: 1,
    });

    // B 接入并显式接管：来源与代次切换为当前 controller 的实时连接
    const b = connect(host, {
      tab: { id: 6, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'tc',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: 1,
    });
    await flush();
    expect(host.getActiveRunControl(runId)).toMatchObject({
      sourceTabId: 6,
      controlEpoch: 2,
    });
    getHooks().getCallbacks().onOpenedTab?.({
      tabId: 21,
      windowId: 1,
      url: 'https://shop-b.test/next',
      active: true,
    });
    expect(opened[1]).toMatchObject({
      tabId: 21,
      sourceTabId: 6,
      sourceEmbedded: true,
      controlEpoch: 2,
    });

    // 所有操作端连接断开后来源不明：不带 sourceTabId 且 sourceEmbedded=false
    b.disconnect();
    a.disconnect();
    await flush();
    getHooks().getCallbacks().onOpenedTab?.({
      tabId: 22,
      windowId: 1,
      url: 'https://shop-b.test/other',
      active: true,
    });
    expect(opened[2]?.sourceTabId).toBeUndefined();
    expect(opened[2]?.sourceEmbedded).toBe(false);
    expect(host.getActiveRunControl(runId)?.sourceEmbedded).toBe(false);
    // 非活动/旧 runId 查询返回 null，跟随控制器据此取消迁移
    expect(host.getActiveRunControl('other-run')).toBeNull();
    release();
    await flush();
    await flush();
  });


  it('自动恢复核验期间客户端断开：不启动续跑也不把记录误写为中断/运行中', async () => {
    let releaseVerify: () => void = () => {};
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerify = resolve;
    });
    const verify = vi.fn<AgentRunContinuationHooks['verify']>(async () => {
      await verifyGate;
      return RESUME_DECISION;
    });
    const { host, engine, storage } = setup({
      record: lostRecord(),
      continuation: {
        verify,
        resolveProvider: async () => null,
      },
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    expect(verify).toHaveBeenCalledTimes(1);
    a.disconnect();
    releaseVerify();
    await flush();
    await flush();
    expect(engine.run).not.toHaveBeenCalled();
    expect(host.getActiveRunId()).toBeNull();
    expect(storage.data['ba:agent-run:conv-1']).toMatchObject({
      runId: 'run-old',
      status: 'running',
    });
  });

  it('失败方 respondPause 发现记录已被替换/删除时不写回', async () => {
    for (const mutate of ['replace', 'remove'] as const) {
      const updatedPause: PageTaskPauseInfo = {
        ...PAUSE_INFO,
        reason: 'permission-changed',
        pausedAt: 20,
      };
      let storageRef: ReturnType<typeof createArea> | undefined;
      const { host, storage } = setup({
        record: lostRecord({ status: 'interrupted', pause: PAUSE_INFO }),
        continuation: {
          verify: async () => {
            if (mutate === 'replace') {
              storageRef!.data['ba:agent-run:conv-1'] = {
                ...lostRecord({ status: 'running' }),
                runId: 'run-new',
              };
            } else {
              delete storageRef!.data['ba:agent-run:conv-1'];
            }
            return { action: 'pause', pause: updatedPause };
          },
          resolveProvider: async () => null,
        },
      });
      storageRef = storage;
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await flush();
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resumeTask',
        requestId: 'r1',
        conversationId: 'conv-1',
        runId: 'run-old',
      });
      await flush();
      const res = client.ofType('response').find((r) => r.requestId === 'r1');
      expect(res?.ok).toBe(false);
      expect(res?.error).toContain('运行已变更');
      if (mutate === 'replace') {
        expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).runId).toBe('run-new');
        expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).pause).toBeUndefined();
      } else {
        expect(storage.data['ba:agent-run:conv-1']).toBeUndefined();
      }
    }
  });

});

function testRunId(host: AgentRunHost): string {
  return host.getActiveRunId() ?? '';
}

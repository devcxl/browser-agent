import { describe, it, expect, vi } from 'vitest';
import {
  AgentRunHost,
  type AgentRunContinuationHooks,
  type AgentRunEngineHooks,
  type AgentRunEngineLike,
  type AgentRunHostOptions,
  type AgentRunHostPort,
  type AgentRunHostSender,
  type AgentRunMessageStore,
  type AgentRunRecordArea,
} from '../agent-run-host';
import type {
  AgentRunClientCommand,
  AgentRunHostMessage,
  AgentRunRecord,
  AgentRunStartPayload,
} from '@/shared/agent-run';
import { AGENT_RUN_PROTOCOL } from '@/shared/agent-run';
import type { ContinuationDecision, PageTaskPauseInfo } from '@/shared/run-continuity';
import type { StoredMessage } from '@/shared/types/conversation';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';

function createArea(): AgentRunRecordArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys === null || keys === undefined) return { ...data };
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of list) if (key in data) out[key] = data[key];
      return out;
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
    loadTabClassification: vi.fn(async () => null),
    saveTabClassification: vi.fn(async () => undefined),
  };
  return { store, saved, marked, deleted };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitForCondition(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await flush();
  }
  throw new Error('condition not met');
}

const PAYLOAD: AgentRunStartPayload = {
  conversationId: 'conv-1',
  userMessage: '你好',
  providerConfig: {
    id: 'p',
    name: 'Provider',
    endpoint: 'https://api.example.com',
    apiKey: 'secret-key',
    models: { m: { id: 'm', name: 'M' } },
    isLocal: false,
  },
  model: 'm',
};

const PROVIDER = PAYLOAD.providerConfig;

const RESUME_DECISION: ContinuationDecision = {
  action: 'resume',
  target: {
    tabId: 7,
    windowId: 1,
    displayUrl: 'https://b.test/item',
    url: 'https://b.test/item',
    title: 'B',
  },
  nextStep: null,
  requireFreshPageState: true,
  readOnlyOnly: true,
};

const CANDIDATE = {
  providerConfig: PROVIDER,
  model: 'm',
  modelConfig: PROVIDER.models!.m,
  pageTarget: {
    windowId: 1,
    tabId: 7,
    url: 'https://b.test/item',
    title: 'B',
    boundAt: 10,
  } satisfies PageTargetBinding,
};

const PAUSE: PageTaskPauseInfo = {
  reason: 'unexpected-navigation',
  canResume: false,
  pausedAt: 9,
  lastProgress: {
    completedToolCalls: 1,
    lastTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
    expectedUrl: 'https://b.test/item',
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
    ...patch,
  };
}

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
  const clientId = host.connectPort(port, sender);
  return {
    clientId,
    messages,
    send: (cmd: AgentRunClientCommand) => onMessage?.(cmd),
    disconnect: () => onDisconnect?.(),
    last: (type: AgentRunHostMessage['type']) =>
      [...messages].reverse().find((msg) => msg.type === type),
    ofType: <T extends AgentRunHostMessage['type']>(type: T) =>
      messages.filter((msg): msg is Extract<AgentRunHostMessage, { type: T }> => msg.type === type),
    responseFor: (requestId: string) =>
      messages.find(
        (msg): msg is Extract<AgentRunHostMessage, { type: 'response' }> =>
          msg.type === 'response' && msg.requestId === requestId,
      ),
  };
}

function setup(
  options: {
    storage?: ReturnType<typeof createArea>;
    record?: AgentRunRecord;
    engineRun?: (
      hooks: AgentRunEngineHooks,
      ...args: Parameters<AgentRunEngineLike['run']>
    ) => Promise<void>;
    continuation?: AgentRunContinuationHooks;
    hostOptions?: Partial<AgentRunHostOptions>;
    messageStore?: ReturnType<typeof createMessageStore>;
  } = {},
) {
  const storage = options.storage ?? createArea();
  if (options.record) storage.data['ba:agent-run:conv-1'] = options.record;
  const messages = options.messageStore ?? createMessageStore();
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
    options.continuation?.resolveProvider ?? (async () => CANDIDATE),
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

describe('AgentRunHost 分支覆盖（批次 A）', () => {
  it('transferControlToTab 无活动/会话不匹配/同控制器与回调终态分支', async () => {
    const idle = setup();
    expect(idle.host.transferControlToTab({ conversationId: 'conv-1', tabId: 1 })).toEqual({
      granted: true,
      reason: 'no-active-run',
    });

    const gate = deferred<void>();
    const { host, getHooks } = setup({
      engineRun: async () => {
        await gate.promise;
      },
    });
    const client = connect(host, { tab: { id: 1, windowId: 1 } });
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    client.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();

    expect(host.transferControlToTab({ conversationId: 'conv-2', tabId: 1 })).toEqual({
      granted: true,
      reason: 'conversation-mismatch',
    });
    const same = host.transferControlToTab({
      conversationId: 'conv-1',
      tabId: 1,
      windowId: 1,
    });
    expect(same).toMatchObject({ granted: true, runId: host.getActiveRunId() });

    const callbacks = getHooks().getCallbacks();
    callbacks.onConfirm?.(null);
    callbacks.onDataGrant?.(null);
    callbacks.onHandover?.(null);
    getHooks().onRunProgress({
      pause: PAUSE,
    });
    const second = connect(host, { tab: { id: 2, windowId: 1 } });
    second.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a2',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = second.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.pause).toEqual(PAUSE);

    gate.resolve();
    await flush();
    await flush();
    // 已结束回调不再广播
    const before = client.messages.length;
    callbacks.onConfirm?.({
      toolName: 'tabs_close',
      params: {},
      affectedObjects: [],
      warnings: [],
    });
    callbacks.onDataGrant?.({
      providerId: 'p',
      providerName: 'Provider',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'tool',
    });
    callbacks.onHandover?.({
      reason: 'login',
      instructions: 'login',
    });
    callbacks.onOpenedTab?.({
      tabId: 5,
      url: 'https://open.test/',
      active: true,
    });
    expect(client.messages.length).toBe(before);
  });

  it('草稿 worker 挂起与 YOLO 自动应用在运行结束后回落读取', async () => {
    const draft = deferred<void>();
    const messages = createMessageStore();
    vi.mocked(messages.store.saveRunMessage).mockImplementation(async () => {
      await draft.promise;
    });
    vi.mocked(messages.store.loadTabClassification!).mockResolvedValue(
      undefined as unknown as null,
    );
    const policy = deferred<{ readOnly: boolean; yolo: boolean }>();
    const preview: TabClassificationPreview = {
      id: 'preview-1',
      status: 'proposed',
      plan: {
        windowId: 1,
        categories: [],
        groups: [],
        unclassified: [],
        failed: [],
        skipped: { pinned: 0, grouped: 0 },
        sentFields: ['hostname', 'title'],
      },
    };
    const { host, getHooks } = setup({
      messageStore: messages,
      hostOptions: {
        getTabClassificationPolicy: () => policy.promise,
      },
      engineRun: async () => {
        const callbacks = getHooks().getCallbacks();
        callbacks.onMessage?.(
          { id: 'a1', role: 'assistant', content: 'streaming', timestamp: 1, status: 'streaming' },
          'conv-1',
        );
        callbacks.onMessage?.(
          {
            id: preview.id,
            role: 'tool',
            content: 'tab_classify',
            timestamp: 2,
            status: 'complete',
            tabClassification: preview,
          },
          'conv-1',
        );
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
    client.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await waitForCondition(() => vi.mocked(messages.store.saveRunMessage).mock.calls.length > 0);
    // 运行收尾等待 draftWorker；随后放行草稿写入
    draft.resolve();
    policy.resolve({ readOnly: false, yolo: true });
    await flush();
    await flush();
    await flush();
    expect(host.getActiveRunId()).toBeNull();
  });

  it('无活动运行时同步计划状态且缺省 plan 转为 null', async () => {
    const { host, engine } = setup();
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'setApprovedPlan',
      requestId: 'p1',
      conversationId: 'conv-1',
      plan: null,
    });
    await flush();
    expect(engine.setApprovedPlan).toHaveBeenCalledWith(null);
    expect(client.responseFor('p1')?.ok).toBe(true);
  });

  it('计划消费跳过不同计划消息且运行结束后不再广播', async () => {
    const gate = deferred<void>();
    let planConsumed: (() => void) | undefined;
    const plan = {
      id: 'plan-1',
      goal: '整理',
      sites: [],
      allowedTools: [],
      steps: [],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };
    const { host } = setup({
      engineRun: async (hooks, ...args) => {
        planConsumed = args[7];
        hooks.getCallbacks().onMessage?.(
          {
            id: 'other-msg',
            role: 'tool',
            content: 'task_propose_plan',
            timestamp: 1,
            status: 'complete',
            plan: { ...plan, id: 'plan-other' },
          },
          'conv-1',
        );
        hooks.getCallbacks().onMessage?.(
          {
            id: 'plan-msg',
            role: 'tool',
            content: 'task_propose_plan',
            timestamp: 2,
            status: 'complete',
            plan,
          },
          'conv-1',
        );
        await gate.promise;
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
      payload: { ...PAYLOAD, approvedPlan: plan },
    });
    await waitForCondition(() => planConsumed !== undefined);
    planConsumed!();
    await flush();
    gate.resolve();
    await flush();
    await flush();
    const before = client.ofType('message').length;
    planConsumed!();
    await flush();
    expect(client.ofType('message').length).toBe(before);
  });

  it('附着恢复：失活客户端、记录变更与 dispose 分支', async () => {
    // resultUnknown 且客户端失活
    {
      const storage = createArea();
      storage.data['ba:agent-run:conv-1'] = lostRecord({ pendingSideEffect: 'write' });
      const getDeferred = deferred<Record<string, unknown>>();
      vi.mocked(storage.get).mockReturnValueOnce(getDeferred.promise);
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      client.disconnect();
      getDeferred.resolve({ 'ba:agent-run:conv-1': storage.data['ba:agent-run:conv-1'] });
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    // 无 continuation 且客户端失活
    {
      const storage = createArea();
      storage.data['ba:agent-run:conv-1'] = lostRecord();
      const getDeferred = deferred<Record<string, unknown>>();
      vi.mocked(storage.get).mockReturnValueOnce(getDeferred.promise);
      const { host } = setup({ storage });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await flush();
      client.disconnect();
      getDeferred.resolve({ 'ba:agent-run:conv-1': storage.data['ba:agent-run:conv-1'] });
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    // 有 continuation 且客户端失活 → recover 提前返回 aborted
    {
      const storage = createArea();
      storage.data['ba:agent-run:conv-1'] = lostRecord();
      const getDeferred = deferred<Record<string, unknown>>();
      vi.mocked(storage.get).mockReturnValueOnce(getDeferred.promise);
      const verify = vi.fn(async () => RESUME_DECISION);
      const { host } = setup({
        storage,
        continuation: { verify, resolveProvider: async () => CANDIDATE },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await flush();
      client.disconnect();
      getDeferred.resolve({ 'ba:agent-run:conv-1': storage.data['ba:agent-run:conv-1'] });
      await flush();
      await flush();
      expect(verify).not.toHaveBeenCalled();
    }
    // 最新记录失效（第一次读到记录、第二次为空）→ 不覆盖
    {
      const storage = createArea();
      const record = lostRecord();
      storage.data['ba:agent-run:conv-1'] = record;
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({});
      const { host } = setup({ storage });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await flush();
      await flush();
      expect(client.last('snapshot')).toBeDefined();
    }
    // 最新记录失效且期间出现同会话活动运行 → 返回活动快照
    {
      const storage = createArea();
      const record = lostRecord();
      storage.data['ba:agent-run:conv-1'] = record;
      const latestGate = deferred<Record<string, unknown>>();
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockReturnValueOnce(latestGate.promise);
      const runGate = deferred<void>();
      const { host } = setup({
        storage,
        engineRun: async () => {
          await runGate.promise;
        },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await waitForCondition(() => vi.mocked(storage.get).mock.calls.length >= 2);
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      latestGate.resolve({});
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeTruthy();
      runGate.resolve();
      await flush();
    }
    // dispose 期间附着
    {
      const storage = createArea();
      storage.data['ba:agent-run:conv-1'] = lostRecord();
      const getDeferred = deferred<Record<string, unknown>>();
      vi.mocked(storage.get).mockReturnValueOnce(getDeferred.promise);
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      host.dispose();
      getDeferred.resolve({ 'ba:agent-run:conv-1': storage.data['ba:agent-run:conv-1'] });
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
  });

  it('自动恢复竞态：verify/resolveProvider/markLost 期间失活或出现活动运行', async () => {
    // verify 后失活
    {
      const verifyGate = deferred<ContinuationDecision>();
      const { host } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        continuation: {
          verify: () => verifyGate.promise,
          resolveProvider: async () => CANDIDATE,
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
      client.disconnect();
      verifyGate.resolve(RESUME_DECISION);
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    // verify 期间出现活动运行 → executor-conflict；随后活动运行成为快照
    {
      const verifyGate = deferred<ContinuationDecision>();
      const runGate = deferred<void>();
      const { host, verify } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        continuation: {
          verify: () => verifyGate.promise,
          resolveProvider: async () => CANDIDATE,
        },
        engineRun: async () => {
          await runGate.promise;
        },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'b1',
        conversationId: 'conv-1',
      });
      await waitForCondition(() => verify.mock.calls.length > 0);
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      verifyGate.resolve(RESUME_DECISION);
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeTruthy();
      runGate.resolve();
      await flush();
    }
    // verify 后失活但期间出现活动运行：aborted 分支仍返回活动快照
    {
      const verifyGate = deferred<ContinuationDecision>();
      const runGate = deferred<void>();
      const { host, verify } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        continuation: {
          verify: () => verifyGate.promise,
          resolveProvider: async () => CANDIDATE,
        },
        engineRun: async () => {
          await runGate.promise;
        },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'b1',
        conversationId: 'conv-1',
      });
      await waitForCondition(() => verify.mock.calls.length > 0);
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      client.disconnect();
      verifyGate.resolve(RESUME_DECISION);
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeTruthy();
      runGate.resolve();
      await flush();
    }
    // resolveProvider 后失活
    {
      const providerGate = deferred<typeof CANDIDATE | null>();
      const { host } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: () => providerGate.promise,
        },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await waitForCondition(() => client.messages.length > 0);
      await flush();
      client.disconnect();
      providerGate.resolve(CANDIDATE);
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    // resolveProvider 期间出现活动运行
    {
      const providerGate = deferred<typeof CANDIDATE | null>();
      const runGate = deferred<void>();
      const { host } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: () => providerGate.promise,
        },
        engineRun: async () => {
          await runGate.promise;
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
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      providerGate.resolve(CANDIDATE);
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeTruthy();
      runGate.resolve();
      await flush();
    }
    // 提交前记录被替换
    {
      const storage = createArea();
      const record = lostRecord({ continuity: { completedToolCalls: 1 } });
      storage.data['ba:agent-run:conv-1'] = record;
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': { ...record, runId: 'changed' } });
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      expect(host.getActiveRunId()).toBeNull();
    }
    // 读取最新记录期间失活
    {
      const storage = createArea();
      const record = lostRecord({ continuity: { completedToolCalls: 1 } });
      storage.data['ba:agent-run:conv-1'] = record;
      const latestGate = deferred<Record<string, unknown>>();
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockReturnValueOnce(latestGate.promise);
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      client.disconnect();
      latestGate.resolve({ 'ba:agent-run:conv-1': record });
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    // markLost 期间失活 / 出现活动运行
    {
      const messages = createMessageStore();
      const markGate = deferred<void>();
      vi.mocked(messages.store.markRunMessages).mockImplementation(async () => {
        await markGate.promise;
      });
      const { host } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        messageStore: messages,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
        },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await waitForCondition(() => vi.mocked(messages.store.markRunMessages).mock.calls.length > 0);
      client.disconnect();
      markGate.resolve();
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    {
      const messages = createMessageStore();
      const markGate = deferred<void>();
      const runGate = deferred<void>();
      vi.mocked(messages.store.markRunMessages).mockImplementation(async () => {
        await markGate.promise;
      });
      const { host } = setup({
        record: lostRecord({ continuity: { completedToolCalls: 1 } }),
        messageStore: messages,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
        },
        engineRun: async () => {
          await runGate.promise;
        },
      });
      const client = connect(host);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'a1',
        conversationId: 'conv-1',
      });
      await waitForCondition(() => vi.mocked(messages.store.markRunMessages).mock.calls.length > 0);
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      markGate.resolve();
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeTruthy();
      runGate.resolve();
      await flush();
    }
  });

  it('手动继续：无 continuity 记录、失活与响应暂停分支', async () => {
    // 无 continuity 的正常手动续跑
    {
      const gate = deferred<void>();
      const { host, engine } = setup({
        record: lostRecord({ status: 'interrupted' }),
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
        },
        engineRun: async () => {
          await gate.promise;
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
      await waitForCondition(() => engine.run.mock.calls.length > 0);
      expect(engine.run.mock.calls[0]![10]).toEqual({
        previous: { completedToolCalls: 0 },
      });
      expect(client.responseFor('r1')?.ok).toBe(true);
      gate.resolve();
      await flush();
    }
    // verify 抛错且客户端失活
    {
      const verifyGate = deferred<ContinuationDecision>();
      const { host } = setup({
        record: lostRecord({ status: 'interrupted' }),
        continuation: {
          verify: () => verifyGate.promise,
          resolveProvider: async () => CANDIDATE,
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
      client.disconnect();
      verifyGate.reject(new Error('verify fail'));
      await flush();
      await flush();
    }
    // resolveProvider 抛错且客户端失活
    {
      const providerGate = deferred<typeof CANDIDATE | null>();
      const { host } = setup({
        record: lostRecord({ status: 'interrupted' }),
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: () => providerGate.promise,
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
      client.disconnect();
      providerGate.reject(new Error('provider fail'));
      await flush();
      await flush();
    }
    // resolveProvider 期间出现活动运行 → executor-conflict
    {
      const providerGate = deferred<typeof CANDIDATE | null>();
      const runGate = deferred<void>();
      const { host } = setup({
        record: lostRecord({ status: 'interrupted' }),
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: () => providerGate.promise,
        },
        engineRun: async () => {
          await runGate.promise;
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
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      providerGate.resolve(CANDIDATE);
      await flush();
      await flush();
      expect(client.responseFor('r1')?.ok).toBe(false);
      runGate.resolve();
      await flush();
    }
  });

  it('手动继续：锁等待/读取/暂停回写期间失活与记录变更', async () => {
    // 等待会话锁期间失活
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      storage.data['ba:agent-run:conv-1'] = record;
      const getGate = deferred<Record<string, unknown>>();
      vi.mocked(storage.get).mockReturnValueOnce(getGate.promise);
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      client.disconnect();
      getGate.resolve({ 'ba:agent-run:conv-1': record });
      await flush();
      await flush();
    }
    // 读取记录期间失活
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      storage.data['ba:agent-run:conv-1'] = record;
      const getGate = deferred<Record<string, unknown>>();
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      // resumeTask 的 readRecord 挂起
      vi.mocked(storage.get).mockReturnValueOnce(getGate.promise);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resumeTask',
        requestId: 'r1',
        conversationId: 'conv-1',
        runId: 'run-old',
      });
      await flush();
      client.disconnect();
      getGate.resolve({ 'ba:agent-run:conv-1': record });
      await flush();
      await flush();
    }
    // respondPause：活动运行同会话但客户端失活
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted', pause: PAUSE });
      storage.data['ba:agent-run:conv-1'] = record;
      const getGate = deferred<Record<string, unknown>>();
      const runGate = deferred<void>();
      const { host } = setup({
        storage,
        engineRun: async () => {
          await runGate.promise;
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
      vi.mocked(storage.get).mockReturnValueOnce(getGate.promise);
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resumeTask',
        requestId: 'r1',
        conversationId: 'conv-1',
        runId: 'run-old',
      });
      await flush();
      const starter = connect(host, { tab: { id: 2, windowId: 1 } });
      starter.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: PAYLOAD,
      });
      await flush();
      client.disconnect();
      getGate.resolve({ 'ba:agent-run:conv-1': record });
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeTruthy();
      runGate.resolve();
      await flush();
    }
    // respondPause：最新记录变化且客户端失活
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted', pause: PAUSE });
      storage.data['ba:agent-run:conv-1'] = record;
      const latestGate = deferred<Record<string, unknown>>();
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockReturnValueOnce(latestGate.promise);
      const { host } = setup({ storage });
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
      await waitForCondition(() => vi.mocked(storage.get).mock.calls.length >= 3);
      client.disconnect();
      latestGate.resolve({ 'ba:agent-run:conv-1': { ...record, runId: 'changed' } });
      await flush();
      await flush();
    }
    // respondPause：写回期间失活
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted', pause: PAUSE });
      storage.data['ba:agent-run:conv-1'] = record;
      const setGate = deferred<void>();
      vi.mocked(storage.set).mockImplementation(async (items) => {
        await setGate.promise;
        Object.assign(storage.data, items);
      });
      const { host } = setup({ storage });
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
      await waitForCondition(() => vi.mocked(storage.set).mock.calls.length > 0);
      client.disconnect();
      setGate.resolve();
      await flush();
      await flush();
    }
  });

  it('手动继续：最新记录变化、失活与续跑启动阶段中止/被替换', async () => {
    // latest 变化且客户端活跃 → 明确拒绝
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': { ...record, runId: 'changed' } });
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      await flush();
      expect(client.responseFor('r1')?.ok).toBe(false);
      expect(client.responseFor('r1')?.error).toBe('运行已变更');
    }
    // latest 读取期间失活且记录变化 → 不响应
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      const latestGate = deferred<Record<string, unknown>>();
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockReturnValueOnce(latestGate.promise);
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      await waitForCondition(() => vi.mocked(storage.get).mock.calls.length >= 3);
      client.disconnect();
      latestGate.resolve({ 'ba:agent-run:conv-1': { ...record, runId: 'changed' } });
      await flush();
      await flush();
    }
    // latest 读取期间失活且记录未变 → 不启动
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      const latestGate = deferred<Record<string, unknown>>();
      vi.mocked(storage.get)
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockResolvedValueOnce({ 'ba:agent-run:conv-1': record })
        .mockReturnValueOnce(latestGate.promise);
      const { host } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      await waitForCondition(() => vi.mocked(storage.get).mock.calls.length >= 3);
      client.disconnect();
      latestGate.resolve({ 'ba:agent-run:conv-1': record });
      await flush();
      await flush();
      expect(host.getActiveRunId()).toBeNull();
    }
    // 续跑启动阶段接受 abort：不调用引擎
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      storage.data['ba:agent-run:conv-1'] = record;
      const setGate = deferred<void>();
      vi.mocked(storage.set).mockImplementation(async (items) => {
        await setGate.promise;
        Object.assign(storage.data, items);
      });
      const { host, engine } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      await waitForCondition(() => vi.mocked(storage.set).mock.calls.length > 0);
      const runId = host.getActiveRunId()!;
      client.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'abort',
        requestId: 'ab1',
        conversationId: 'conv-1',
        runId,
      });
      await flush();
      setGate.resolve();
      await flush();
      await flush();
      expect(engine.run).not.toHaveBeenCalled();
    }
    // 续跑启动期间 active 被替换（dispose）
    {
      const storage = createArea();
      const record = lostRecord({ status: 'interrupted' });
      storage.data['ba:agent-run:conv-1'] = record;
      const setGate = deferred<void>();
      vi.mocked(storage.set).mockImplementation(async (items) => {
        await setGate.promise;
        Object.assign(storage.data, items);
      });
      const { host, engine } = setup({
        storage,
        continuation: {
          verify: async () => RESUME_DECISION,
          resolveProvider: async () => CANDIDATE,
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
      await waitForCondition(() => vi.mocked(storage.set).mock.calls.length > 0);
      host.dispose();
      setGate.resolve();
      await flush();
      await flush();
      expect(engine.run).not.toHaveBeenCalled();
    }
  });
});

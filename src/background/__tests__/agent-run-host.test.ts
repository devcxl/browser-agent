import { describe, it, expect, vi } from 'vitest';
import {
  AgentRunHost,
  getAgentRunRecordStorage,
  type AgentRunHostOptions,
  type AgentRunHostPort,
  type AgentRunMessageStore,
  type AgentRunRecordArea,
  type AgentRunHostSender,
  type AgentRunEngineHooks,
  type AgentRunEngineLike,
} from '../agent-run-host';
import type {
  AgentRunClientCommand,
  AgentRunHostMessage,
  AgentRunRecord,
  AgentRunStartPayload,
} from '@/shared/agent-run';
import { AGENT_RUN_PROTOCOL } from '@/shared/agent-run';
import type { StoredMessage } from '@/shared/types/conversation';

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
  };
  return { store, saved, marked, deleted };
}

const PAYLOAD: AgentRunStartPayload = {
  conversationId: 'conv-1',
  userMessage: '你好',
  providerConfig: {
    id: 'p',
    name: 'Provider',
    endpoint: 'https://api.example.com',
    apiKey: 'secret-key-should-not-be-persisted',
    models: { m: { id: 'm', name: 'M' } },
    isLocal: false,
  },
  model: 'm',
};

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

function setup(
  runImpl?: (
    hooks: AgentRunEngineHooks,
    ...args: Parameters<AgentRunEngineLike['run']>
  ) => Promise<void>,
  storage = createArea(),
  extra: Partial<AgentRunHostOptions> = {},
) {
  let hooks: AgentRunEngineHooks | undefined;
  const messages = createMessageStore();
  const engine: AgentRunEngineLike = {
    run: vi.fn(async (...args: Parameters<AgentRunEngineLike['run']>) =>
      runImpl ? runImpl(hooks!, ...args) : undefined,
    ),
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
  const host = new AgentRunHost({
    storage,
    messageStore: messages.store,
    ...extra,
    createEngine: (h) => {
      hooks = h;
      return engine;
    },
  });
  return { host, engine, messages, storage, getHooks: () => hooks! };
}

function emitState(
  hooks: AgentRunEngineHooks,
  patch: Partial<import('@/agent/agent-run-engine').AgentEngineState> = {},
) {
  hooks.onState({
    status: 'running',
    runState: 'running',
    error: null,
    lastRunOutcome: null,
    runningConversationId: 'conv-1',
    runPageTarget: null,
    ...patch,
  });
}

async function waitForCondition(check: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (check()) return;
    await flush();
  }
  throw new Error('condition not met');
}

describe('AgentRunHost', () => {
  it('同一会话只启动一次运行，并发/重复 start 复用同一 run', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine } = setup(async (hooks) => {
      emitState(hooks);
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's2', payload: PAYLOAD });
    b.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's3', payload: PAYLOAD });
    await flush();

    expect(engine.run).toHaveBeenCalledTimes(1);
    const responses = [...a.ofType('response'), ...b.ofType('response')];
    expect(
      responses.filter((r) => (r.result as any)?.started === true).length,
    ).toBeGreaterThanOrEqual(1);
    // 非操作端的并发 start 被拒绝，不启动第二次运行
    const bStart = b.ofType('response').find((r) => r.requestId === 's3');
    expect(bStart?.result).toEqual({ started: false, reason: 'another-run' });
    expect(host.getActiveRunId()).toBeTruthy();
    release();
    await flush();
    await flush();
  });

  it('界面重载后接续同一运行与同一条流式消息，不产生第二次模型请求', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'u1', role: 'user', content: '你好', timestamp: 1, status: 'complete' },
          'conv-1',
        );
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'a1', role: 'assistant', content: 'hel', timestamp: 2, status: 'streaming' },
          'conv-1',
        );
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    expect(engine.run).toHaveBeenCalledTimes(1);

    // 模拟界面刷新：旧连接断开，新连接重新附着
    a.disconnect();
    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runId).toBe(host.getActiveRunId());
    expect(snapshot.run?.messages.find((m) => m.id === 'a1')?.content).toBe('hel');
    expect(snapshot.run?.control).toBe(true);
    expect(engine.run).toHaveBeenCalledTimes(1);

    // 接续同一条消息 ID，只增量更新内容
    getHooks()
      .getCallbacks()
      .onMessage?.(
        { id: 'a1', role: 'assistant', content: 'hello', timestamp: 2, status: 'streaming' },
        'conv-1',
      );
    const updates = b.ofType('message').map((m) => m.message);
    expect(updates.at(-1)).toMatchObject({ id: 'a1', content: 'hello' });
    release();
    await flush();
    await flush();
  });

  it('交接期间完成只呈现一次最终结果', async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let hooksRef: AgentRunEngineHooks | undefined;
    const { host, engine } = setup(async (hooks) => {
      hooksRef = hooks;
      emitState(hooks);
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'u1', role: 'user', content: 'q', timestamp: 1, status: 'complete' },
          'conv-1',
        );
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'a1', role: 'assistant', content: 'partial', timestamp: 2, status: 'streaming' },
          'conv-1',
        );
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    a.disconnect();

    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.messages.find((m) => m.id === 'a1')?.content).toBe('partial');

    // 交接期间完成：最终消息沿用同一条 ID，再叠加终态事件
    hooksRef!
      .getCallbacks()
      .onMessage?.(
        { id: 'a1', role: 'assistant', content: 'final', timestamp: 2, status: 'complete' },
        'conv-1',
      );
    emitState(hooksRef!, {
      status: 'idle',
      runState: 'idle',
      lastRunOutcome: 'complete',
      runningConversationId: null,
    });
    finish();
    await flush();
    await flush();

    const finalMessages = new Map<string, string>();
    for (const msg of snapshot.run?.messages ?? []) finalMessages.set(msg.id, msg.content ?? '');
    for (const msg of b.ofType('message'))
      finalMessages.set(msg.message.id, msg.message.content ?? '');
    expect(finalMessages.get('a1')).toBe('final');
    expect([...finalMessages.keys()].filter((id) => id === 'a1')).toHaveLength(1);
    expect(engine.run).toHaveBeenCalledTimes(1);
  });

  it('执行者丢失时按已持久化记录标记中断，不伪报仍在运行', async () => {
    const storage = createArea();
    const record: AgentRunRecord = {
      version: 1,
      runId: 'run-old',
      conversationId: 'conv-1',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
    };
    storage.data['ba:agent-run:conv-1'] = record;
    const { host, engine, messages } = setup(undefined, storage);
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = a.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runState).toBe('interrupted');
    expect(snapshot.run?.status).toBe('idle');
    expect(snapshot.recovered).toBe('interrupted');
    expect(messages.marked).toEqual([
      { conversationId: 'conv-1', runId: 'run-old', status: 'interrupted' },
    ]);
    expect(engine.run).not.toHaveBeenCalled();
    expect((storage.data['ba:agent-run:conv-1'] as AgentRunRecord).status).toBe('interrupted');
  });

  it('写/破坏性动作执行中丢失时标记结果未知', async () => {
    const storage = createArea();
    storage.data['ba:agent-run:conv-1'] = {
      version: 1,
      runId: 'run-write',
      conversationId: 'conv-1',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
      pendingSideEffect: 'write',
    } satisfies AgentRunRecord;
    const { host, messages } = setup(undefined, storage);
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = a.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run?.runState).toBe('resultUnknown');
    expect(snapshot.recovered).toBe('resultUnknown');
    expect(messages.marked[0]?.status).toBe('resultUnknown');
  });

  it('旧/损坏记录不猜测运行状态', async () => {
    const storage = createArea();
    storage.data['ba:agent-run:conv-1'] = { version: 0, runId: 'x' };
    const { host } = setup(undefined, storage);
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    const snapshot = a.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(snapshot.run).toBeNull();
    expect(snapshot.recovered).toBeUndefined();
  });

  it('只允许操作端审批/停止，过期端重复提交不生效', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine } = setup(async (hooks) => {
      emitState(hooks);
      hooks.getCallbacks().onConfirm?.({
        toolName: 'tabs_close',
        params: {},
        affectedObjects: [],
        warnings: [],
      });
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    const runId = host.getActiveRunId()!;

    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    const bSnapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(bSnapshot.run?.control).toBe(false);
    expect(bSnapshot.run?.confirmRequest?.toolName).toBe('tabs_close');
    const pendingConfirmId = bSnapshot.run?.confirmRequest?.pendingRequestId!;
    expect(pendingConfirmId).toBeTruthy();

    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'b-confirm',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingConfirmId,
      decision: 'approve',
    });
    await flush();
    expect(engine.resolveConfirm).not.toHaveBeenCalled();
    const rejected = b.ofType('response').find((r) => r.requestId === 'b-confirm');
    expect(rejected?.ok).toBe(false);

    // 原操作端断开后，仍连接的界面可以接管；同一请求只结算一次
    a.disconnect();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'b-confirm-2',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingConfirmId,
      decision: 'approve',
    });
    await flush();
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);
    expect(engine.resolveConfirm).toHaveBeenCalledWith('approve');

    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'b-confirm-3',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingConfirmId,
      decision: 'deny',
    });
    await flush();
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);
    release();
    await flush();
    await flush();
  });

  it('不把消息正文/参数/凭据写入持久化运行记录，只记录低敏副作用类别', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, storage, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks.onRunProgress({ pendingSideEffect: 'write' });
      hooks.getCallbacks().onMessage?.(
        {
          id: 'a1',
          role: 'assistant',
          content: 'sensitive body',
          timestamp: 2,
          status: 'streaming',
        },
        'conv-1',
      );
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    const raw = JSON.stringify(storage.data);
    expect(raw).not.toContain('secret-key-should-not-be-persisted');
    expect(raw).not.toContain('sensitive body');
    expect(raw).not.toContain('你好');
    const record = storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
    expect(record.pendingSideEffect).toBe('write');
    expect(Object.keys(record).sort()).toEqual(
      [
        'conversationId',
        'pendingSideEffect',
        'runId',
        'startedAt',
        'status',
        'updatedAt',
        'version',
      ].sort(),
    );
    getHooks().onRunProgress({ pendingSideEffect: undefined });
    await flush();
    expect(
      (storage.data['ba:agent-run:conv-1'] as AgentRunRecord).pendingSideEffect,
    ).toBeUndefined();
    release();
    await flush();
    await flush();
  });

  it('流式草稿按 runId 持久化，正常结束后清理；不覆盖最终落库消息', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, messages } = setup(async (hooks) => {
      emitState(hooks);
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'a1', role: 'assistant', content: '片段', timestamp: 2, status: 'streaming' },
          'conv-1',
        );
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'a1', role: 'assistant', content: '最终', timestamp: 2, status: 'complete' },
          'conv-1',
        );
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    expect(messages.saved.find((m) => m.id === 'a1')).toMatchObject({
      content: '片段',
      runId: host.getActiveRunId(),
      runStatus: 'streaming',
    });
    expect(messages.saved.some((m) => m.content === '最终')).toBe(false);
    release();
    await flush();
    await flush();
    expect(messages.deleted.some((d) => d.runId === host.getActiveRunId())).toBe(false);
    expect(messages.deleted).toHaveLength(1);
  });

  it('未显式注入存储时默认写入 browser.storage.session，供 SW 重启识别丢失', async () => {
    const storage = createArea();
    const originalBrowser = globalThis.browser as unknown as Record<string, unknown>;
    const originalStorage = originalBrowser.storage;
    originalBrowser.storage = { session: storage };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const messages = createMessageStore();
      let hooks: AgentRunEngineHooks | undefined;
      const engine: AgentRunEngineLike = {
        run: vi.fn(async () => {
          hooks!.onState({
            status: 'streaming',
            runState: 'running',
            error: null,
            lastRunOutcome: null,
            runningConversationId: 'conv-1',
            runPageTarget: null,
          });
          await gate;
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
      const host = new AgentRunHost({
        messageStore: messages.store,
        createEngine: (h) => {
          hooks = h;
          return engine;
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
      a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
      await flush();
      await flush();
      const record = storage.data['ba:agent-run:conv-1'] as AgentRunRecord;
      expect(record).toMatchObject({ conversationId: 'conv-1', status: 'running' });
      release();
      await flush();
      await flush();
      host.dispose();
    } finally {
      originalBrowser.storage = originalStorage;
    }
  });

  it('命令入口覆盖数据授权/接管/计划/工作区/导航与失效请求拒绝', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    const runId = host.getActiveRunId()!;
    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();

    // 非操作端的停止/计划/数据授权/接管均被拒绝
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'b-abort',
      conversationId: 'conv-1',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'setApprovedPlan',
      requestId: 'b-plan',
      conversationId: 'conv-1',
      plan: { id: 'p1', status: 'approved' } as never,
    });
    const hooks = getHooks();
    hooks.getCallbacks().onDataGrant?.({
      providerId: 'p',
      providerName: 'P',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'chat',
    });
    hooks.getCallbacks().onHandover?.({
      reason: 'login',
      instructions: '登录',
    });
    hooks.getCallbacks().onConfirm?.({
      toolName: 'tabs_close',
      params: {},
      affectedObjects: [],
      warnings: [],
    });
    await flush();
    expect(engine.abort).not.toHaveBeenCalled();
    const pendingConfirmId = a.ofType('confirm').at(-1)?.request?.pendingRequestId!;
    const pendingDataGrantId = a.ofType('dataGrant').at(-1)?.request?.pendingRequestId!;
    const pendingHandoverId = a.ofType('handover').at(-1)?.request?.pendingRequestId!;
    expect(pendingConfirmId).toBeTruthy();
    expect(pendingDataGrantId).toBeTruthy();
    expect(pendingHandoverId).toBeTruthy();

    // 无效决定 / 无待处理请求 / 运行不存在 / runId 不匹配 / 请求身份不匹配
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-0',
      conversationId: 'conv-1',
      runId: 'wrong',
      pendingRequestId: pendingConfirmId,
      decision: 'approve',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-1',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingConfirmId,
      decision: 'bogus' as never,
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'd-0',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingDataGrantId,
      scope: 'bogus' as never,
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'h-0',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingHandoverId,
      outcome: 'bogus' as never,
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-wrong-id',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: 'pending-not-this-one',
      decision: 'approve',
    });
    await flush();
    expect(engine.resolveConfirm).not.toHaveBeenCalled();
    expect(engine.resolveDataGrant).not.toHaveBeenCalled();
    expect(engine.resolveHandover).not.toHaveBeenCalled();

    // 有效操作端结算各自请求；重复提交被拒绝
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-2',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingConfirmId,
      decision: 'approve',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'd-2',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingDataGrantId,
      scope: 'once',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'h-2',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingHandoverId,
      outcome: 'completed',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-3',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingConfirmId,
      decision: 'deny',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'setApprovedPlan',
      requestId: 'p-1',
      conversationId: 'conv-1',
      plan: null,
    });
    await flush();
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);
    expect(engine.resolveDataGrant).toHaveBeenCalledTimes(1);
    expect(engine.resolveHandover).toHaveBeenCalledTimes(1);
    expect(engine.setApprovedPlan).toHaveBeenCalledWith(null);

    // 没有活动运行时 setApprovedPlan 仍可同步；导航与工作区命令转发并返回结果
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'a-abort',
      conversationId: 'conv-1',
    });
    await flush();
    expect(engine.abort).toHaveBeenCalledTimes(1);
    release();
    await flush();
    await flush();
    expect(host.getActiveRunId()).toBeNull();

    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'a-abort-2',
      conversationId: 'conv-1',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'setApprovedPlan',
      requestId: 'p-2',
      conversationId: 'conv-1',
      plan: { id: 'p2', status: 'approved' } as never,
    });
    (engine.focusHandoverTab as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false);
    (engine.openSource as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);
    (engine.closeWorkspaceTabs as ReturnType<typeof vi.fn>).mockRejectedValueOnce('boom');
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'focusHandoverTab',
      requestId: 'f-1',
      request: { reason: 'login', instructions: 'x' },
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'openSource',
      requestId: 'o-1',
      source: { ref: 1, url: 'https://a.test' },
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'closeWorkspaceTabs',
      requestId: 'w-1',
      conversationId: 'conv-1',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'collapseWorkspaceGroup',
      requestId: 'w-2',
      conversationId: 'conv-1',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'restoreWorkspace',
      requestId: 'w-3',
      conversationId: 'conv-1',
      stored: null,
    });
    await flush();
    expect(a.ofType('response').find((r) => r.requestId === 'f-1')?.result).toBe(false);
    expect(a.ofType('response').find((r) => r.requestId === 'o-1')?.result).toBe(true);
    expect(a.ofType('response').find((r) => r.requestId === 'w-1')).toMatchObject({
      ok: false,
      error: 'boom',
    });
    expect(a.ofType('response').find((r) => r.requestId === 'w-3')?.ok).toBe(true);

    // dispose 后发命令直接忽略
    host.dispose();
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'after',
      conversationId: 'conv-1',
    });
  });

  it('启动参数校验、跨会话并发拒绝、旧记录丢失标记与目标窗口绑定', async () => {
    const storage = createArea();
    storage.data['ba:agent-run:conv-1'] = {
      version: 1,
      runId: 'old-run',
      conversationId: 'conv-1',
      status: 'waitingHandover',
      startedAt: 1,
      updatedAt: 2,
    } satisfies AgentRunRecord;
    const createdWindows: Array<number | undefined> = [];
    const planConsumed = vi.fn(async () => undefined);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, messages } = setup(
      async (hooks) => {
        emitState(hooks);
        await gate;
      },
      storage,
      {
        createTargetSession: (windowId) => {
          createdWindows.push(windowId);
          return { windowId };
        },
        onPlanConsumed: planConsumed,
      },
    );
    const a = connect(host, {});
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    // 无效 start 负载
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 'bad', payload: {} as never });
    await flush();
    expect(a.ofType('response').find((r) => r.requestId === 'bad')?.result).toEqual({
      started: false,
      reason: 'invalid',
    });
    const plan = { id: 'p1', status: 'proposed' } as never;
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        ...PAYLOAD,
        approvedPlan: plan,
        pageTarget: {
          windowId: 7,
          tabId: 2,
          url: 'https://shop.example/',
          boundAt: 1,
        },
      },
    });
    await flush();
    await flush();
    expect(createdWindows).toEqual([7]);
    expect(messages.marked).toContainEqual({
      conversationId: 'conv-1',
      runId: 'old-run',
      status: 'interrupted',
    });
    const onPlan = (engine.run as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![7] as
      (() => void) | undefined;
    expect(onPlan).toBeTypeOf('function');
    onPlan?.();
    await flush();
    expect(planConsumed).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({
        id: 'p1',
        status: 'proposed',
        consumedAt: expect.any(Number),
      }),
    );

    // 其他会话并发 start 被拒绝
    const other = connect(host);
    other.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'o1',
      conversationId: 'conv-2',
    });
    await flush();
    other.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's-other',
      payload: { ...PAYLOAD, conversationId: 'conv-2' },
    });
    await flush();
    expect(other.ofType('response').find((r) => r.requestId === 's-other')?.result).toEqual({
      started: false,
      reason: 'another-run',
    });
    release();
    await flush();
    await flush();

    // payload.selectedTabs / trustedWindowId 的回退
    const created: Array<number | undefined> = [];
    const h2 = setup(undefined, createArea(), {
      createTargetSession: (windowId) => {
        created.push(windowId);
        return {};
      },
    });
    const runAndWait = async (payload: Record<string, unknown>) => {
      const c = connect(h2.host, {});
      c.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: 'c1',
        conversationId: 'conv-1',
      });
      await flush();
      c.send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'start',
        requestId: 's1',
        payload: { ...PAYLOAD, ...payload },
      });
      await flush();
      await flush();
    };
    await runAndWait({ selectedTabs: [{ id: 3, windowId: 9 }] });
    await runAndWait({ trustedWindowId: 11 });
    await runAndWait({});
    expect(created).toEqual([9, 11, undefined]);
  });

  it('回调与草稿分支：跨会话消息忽略、空/推理草稿、旧记录终态与 attach 边界', async () => {
    const storage = createArea();
    storage.data['ba:agent-run:conv-2'] = {
      version: 1,
      runId: 'done-run',
      conversationId: 'conv-2',
      status: 'aborted',
      startedAt: 1,
      updatedAt: 2,
    } satisfies AgentRunRecord;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, getHooks, messages } = setup(async (hooks) => {
      emitState(hooks);
      const cb = hooks.getCallbacks();
      cb.onMessage?.(
        {
          id: 'a-reason',
          role: 'assistant',
          content: '',
          reasoningContent: '思考',
          status: 'streaming',
        },
        'conv-1',
      );
      cb.onMessage?.(
        { id: 'a-empty', role: 'assistant', content: '', timestamp: 3, status: 'streaming' },
        'conv-1',
      );
      cb.onMessage?.(
        { id: 'a-other', role: 'assistant', content: 'x', timestamp: 4, status: 'streaming' },
        'conv-2',
      );
      cb.onWorkspace?.({ groupTitle: 'x', tabIds: [], createdAt: 1 }, 'conv-2');
      await gate;
    }, storage);
    // attach 空会话与终态记录分支
    const c0 = connect(host);
    c0.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'n1',
      conversationId: null,
    });
    await flush();
    expect(
      (c0.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>).conversationId,
    ).toBeNull();
    c0.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'n2',
      conversationId: 'conv-2',
    });
    await flush();
    const terminalSnapshot = c0.last('snapshot') as Extract<
      AgentRunHostMessage,
      { type: 'snapshot' }
    >;
    expect(terminalSnapshot.run?.runState).toBe('aborted');

    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    expect(messages.saved.find((m) => m.id === 'a-reason')).toMatchObject({
      content: '',
      reasoningContent: '思考',
      runStatus: 'streaming',
    });
    expect(messages.saved.some((m) => m.id === 'a-empty')).toBe(false);
    expect(messages.saved.some((m) => m.id === 'a-other')).toBe(false);
    // 活跃运行其他会话 attach 返回不含消息的 activeRun 快照
    c0.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'n3',
      conversationId: 'conv-2',
    });
    await flush();
    const otherSnap = c0.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(otherSnap.run?.runState).toBe('aborted');
    expect(otherSnap.activeRun?.conversationId).toBe('conv-1');
    expect(otherSnap.activeRun?.messages).toEqual([]);
    // 结束后（无 active）调用状态/进度回调被忽略
    const hooks = getHooks();
    release();
    await flush();
    await flush();
    expect(() =>
      hooks.onState({
        status: 'idle',
        runState: 'idle',
        error: null,
        lastRunOutcome: 'complete',
        runningConversationId: null,
        runPageTarget: null,
      }),
    ).not.toThrow();
    expect(() => hooks.onRunProgress({ pendingSideEffect: 'write' })).not.toThrow();
  });

  it('存储不可用/异常与清理失败时仍完成运行，不中断游戏主流程', async () => {
    const brokenArea = createArea();
    brokenArea.get = vi.fn(async () => {
      throw new Error('read fail');
    });
    brokenArea.set = vi.fn(async () => {
      throw new Error('write fail');
    });
    brokenArea.remove = vi.fn(async () => {
      throw new Error('remove fail');
    });
    const { host, messages } = setup(async (hooks) => {
      emitState(hooks);
    }, brokenArea);
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    expect(host.getActiveRunId()).toBeNull();

    // messageStore 抛错时也不影响结束
    const errorStore: AgentRunMessageStore = {
      saveRunMessage: vi.fn(async () => {
        throw new Error('draft fail');
      }),
      markRunMessages: vi.fn(async () => {
        throw new Error('mark fail');
      }),
      deleteRunMessages: vi.fn(async () => {
        throw new Error('delete fail');
      }),
    };
    const storage = createArea();
    storage.data['ba:agent-run:conv-9'] = {
      version: 1,
      runId: 'lost',
      conversationId: 'conv-9',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
    } satisfies AgentRunRecord;
    let hooksRef: AgentRunEngineHooks | undefined;
    const engine: AgentRunEngineLike = {
      run: vi.fn(async () => {
        hooksRef!
          .getCallbacks()
          .onMessage?.(
            { id: 'draft', role: 'assistant', content: 'x', timestamp: 1, status: 'streaming' },
            'conv-9',
          );
      }),
      abort: vi.fn(() => {
        throw new Error('abort fail');
      }),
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
    const host2 = new AgentRunHost({
      storage,
      messageStore: errorStore,
      createEngine: (h) => {
        hooksRef = h;
        return engine;
      },
    });
    const c = connect(host2);
    c.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-9',
    });
    await flush();
    c.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: { ...PAYLOAD, conversationId: 'conv-9' },
    });
    await flush();
    await flush();
    host2.dispose();
    expect(host2.getActiveRunId()).toBeNull();

    // 无 storage 且无 messageStore 的纯内存运行 + 发送失败端口不崩溃
    const host3 = new AgentRunHost({
      storage: null,
      createEngine: () => ({
        ...engine,
        run: vi.fn(async () => undefined),
        abort: vi.fn(),
      }),
    });
    const throwingPort: AgentRunHostPort = {
      onMessage: { addListener: () => {} },
      onDisconnect: { addListener: () => {} },
      postMessage: () => {
        throw new Error('post fail');
      },
    };
    expect(() => host3.connectPort(throwingPort)).not.toThrow();
    host3.dispose();
    // 无 messageStore 时消息不持久化但仍广播
    const host4 = new AgentRunHost({
      storage: null,
      createEngine: (h) => ({
        ...engine,
        run: vi.fn(async () => {
          h.getCallbacks().onMessage?.(
            { id: 'x', role: 'assistant', content: 'y', timestamp: 1, status: 'streaming' },
            'conv-1',
          );
        }),
        abort: vi.fn(),
      }),
    });
    const d = connect(host4);
    d.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    d.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    expect(d.ofType('message').length).toBeGreaterThan(0);
    host4.dispose();
    void messages;
  });

  it('getAgentRunRecordStorage 优先 session，回退 local，否则返回 null', () => {
    const originalBrowser = globalThis.browser as unknown as Record<string, unknown>;
    const originalStorage = originalBrowser.storage;
    const session = createArea();
    const local = createArea();
    try {
      originalBrowser.storage = { session, local };
      expect(getAgentRunRecordStorage()).toBe(session);
      originalBrowser.storage = { local };
      expect(getAgentRunRecordStorage()).toBe(local);
      originalBrowser.storage = {};
      expect(getAgentRunRecordStorage()).toBeNull();
      originalBrowser.storage = undefined;
      expect(getAgentRunRecordStorage()).toBeNull();
    } finally {
      originalBrowser.storage = originalStorage;
    }
  });

  it('命令补充：无活动运行/错误会话/重复请求与断连分支', async () => {
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      await new Promise(() => {});
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    // 无效协议消息被忽略，不抛错
    a.send({ protocol: 'bad', type: 'attach', requestId: 'x', conversationId: 'conv-1' } as never);
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    const runId = host.getActiveRunId()!;
    const b = connect(host);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();

    // 错误会话 ID 的命令找不到运行
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'wrong-conv',
      conversationId: 'conv-2',
    });
    // 非操作端的数据授权/接管
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'b-data',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: 'pending-not-yet',
      scope: 'deny',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'b-handover',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: 'pending-not-yet',
      outcome: 'cancelled',
    });
    await flush();
    expect(engine.resolveDataGrant).not.toHaveBeenCalled();
    expect(engine.resolveHandover).not.toHaveBeenCalled();

    // 设置待处理请求后 abort：清空全部待处理请求
    const hooks = getHooks();
    hooks.getCallbacks().onConfirm?.({
      toolName: 'tabs_close',
      params: {},
      affectedObjects: [],
      warnings: [],
    });
    hooks.getCallbacks().onDataGrant?.({
      providerId: 'p',
      providerName: 'P',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'chat',
    });
    hooks.getCallbacks().onHandover?.({ reason: 'login', instructions: 'x' });
    hooks.onRunProgress({ pendingSideEffect: 'write' });
    emitState(hooks);
    await flush();
    const pendingDataGrantId = a.ofType('dataGrant').at(-1)?.request?.pendingRequestId!;
    const pendingHandoverId = a.ofType('handover').at(-1)?.request?.pendingRequestId!;
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'd-1',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingDataGrantId,
      scope: 'deny',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'h-1',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingHandoverId,
      outcome: 'cancelled',
    });
    // 过期重复请求被拒绝
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'd-2',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingDataGrantId,
      scope: 'deny',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'h-2',
      conversationId: 'conv-1',
      runId,
      pendingRequestId: pendingHandoverId,
      outcome: 'cancelled',
    });
    await flush();
    hooks.getCallbacks().onConfirm?.({
      toolName: 'tabs_close',
      params: {},
      affectedObjects: [],
      warnings: [],
    });
    hooks.getCallbacks().onDataGrant?.({
      providerId: 'p',
      providerName: 'P',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'chat',
    });
    hooks.getCallbacks().onHandover?.({ reason: 'login', instructions: 'x' });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'a-abort',
      conversationId: 'conv-1',
    });
    await flush();
    expect(engine.abort).toHaveBeenCalledTimes(1);
    expect(a.ofType('confirm').length).toBeGreaterThanOrEqual(2);
    expect(a.ofType('dataGrant').some((m) => m.request === null)).toBe(true);
    expect(a.ofType('handover').some((m) => m.request === null)).toBe(true);
    // 非操作端断开不改变控制权；无客户端时新连接直接 start 复用现有运行并接管
    b.disconnect();
    a.disconnect();
    const c = connect(host);
    c.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's-c', payload: PAYLOAD });
    await flush();
    expect(c.ofType('response').find((r) => r.requestId === 's-c')?.result).toMatchObject({
      started: true,
      existing: true,
    });
    expect(c.ofType('control').at(-1)?.control).toBe(true);
    // 无活动运行时的数据授权/接管找不到运行
    const hostFinished = setup(undefined);
    const d = connect(hostFinished.host);
    d.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'd-n',
      conversationId: 'conv-1',
      runId: 'r',
      pendingRequestId: 'pending-n',
      scope: 'deny',
    });
    d.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'h-n',
      conversationId: 'conv-1',
      runId: 'r',
      pendingRequestId: 'pending-n',
      outcome: 'cancelled',
    });
    await flush();
    expect(d.ofType('response').filter((r) => r.ok === false)).toHaveLength(2);
    expect(hostFinished.engine.resolveDataGrant).not.toHaveBeenCalled();
  });

  it('新运行启动前清理旧活动记录、计划消费异常与引擎异常都能收尾', async () => {
    const storage = createArea();
    storage.data['ba:agent-run:conv-1'] = {
      version: 1,
      runId: 'old-run-2',
      conversationId: 'conv-1',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
      pendingSideEffect: 'destructive',
    } satisfies AgentRunRecord;
    const planConsumed = vi.fn(async () => {
      throw new Error('plan fail');
    });
    const { host, engine, messages } = setup(
      async (hooks) => {
        emitState(hooks);
      },
      storage,
      { onPlanConsumed: planConsumed },
    );
    // 不先 attach，直接 start：launchRun 读取残留活动记录并标记丢失
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: { ...PAYLOAD, approvedPlan: { id: 'p-old', status: 'approved' } as never },
    });
    await flush();
    await flush();
    await flush();
    expect(messages.marked).toContainEqual({
      conversationId: 'conv-1',
      runId: 'old-run-2',
      status: 'resultUnknown',
    });
    const onPlan = (engine.run as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![7] as
      (() => void) | undefined;
    onPlan?.();
    await flush();
    expect(planConsumed).toHaveBeenCalled();

    // 引擎抛错时 launchRun 捕获并结束运行
    const failing = setup(async () => {
      throw new Error('engine failed');
    }, createArea());
    const f = connect(failing.host);
    f.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'f1',
      conversationId: 'conv-1',
    });
    await flush();
    f.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    expect(failing.host.getActiveRunId()).toBeNull();

    // 创建目标会话/默认引擎工厂与 dispose 分支
    const defaultHost = new AgentRunHost({ storage: null });
    expect(() => defaultHost.dispose()).not.toThrow();

    // active 运行中 dispose：触发 abort 与 catch
    let hooksRef: AgentRunEngineHooks | undefined;
    const abortError = new Error('abort fail');
    const activeHost = new AgentRunHost({
      storage: null,
      createEngine: (h) => {
        hooksRef = h;
        return {
          ...engine,
          run: vi.fn(async () => {
            h.onState({
              status: 'streaming',
              runState: 'running',
              error: null,
              lastRunOutcome: null,
              runningConversationId: 'conv-1',
              runPageTarget: null,
            });
            await new Promise(() => {});
          }),
          abort: vi.fn(() => {
            throw abortError;
          }),
        };
      },
    });
    const g = connect(activeHost);
    g.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'g1',
      conversationId: 'conv-1',
    });
    await flush();
    g.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    expect(() => activeHost.dispose()).not.toThrow();
    expect(hooksRef!.getCallbacks()).toEqual({});

    // closeWorkspaceTabs 成功路径
    const ws = setup(undefined);
    (ws.engine.closeWorkspaceTabs as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    const h = connect(ws.host);
    h.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'closeWorkspaceTabs',
      requestId: 'w',
      conversationId: 'conv-1',
    });
    await flush();
    expect(h.ofType('response').find((r) => r.requestId === 'w')?.result).toBeNull();
  });

  it('草稿工作线程与 pendingSideEffect 状态分支', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks.onRunProgress({ pendingSideEffect: 'write' });
      emitState(hooks);
      const cb = hooks.getCallbacks();
      cb.onMessage?.(
        { id: 'd1', role: 'assistant', reasoningContent: 'r1', status: 'streaming' },
        'conv-1',
      );
      cb.onMessage?.(
        { id: 'd2', role: 'assistant', content: 'c2', timestamp: 2, status: 'streaming' },
        'conv-1',
      );
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    const saved = (host as unknown as { active: unknown }).active;
    expect(saved).toBeTruthy();
    release();
    await flush();
    await flush();
    expect(getHooks().getCallbacks()).toEqual({});
  });

  it('工作区事件广播、错误对象/未知错误消息与启动期间 dispose 取消', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks
        .getCallbacks()
        .onWorkspace?.({ groupTitle: 'Agent', tabIds: [1], createdAt: 1 }, 'conv-1');
      await gate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    expect(a.ofType('workspace').length).toBeGreaterThan(0);

    // 引擎方法分别抛出 Error 与非空/空值，验证错误信息提取分支
    (engine.focusHandoverTab as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('err-msg'),
    );
    (engine.openSource as ReturnType<typeof vi.fn>).mockRejectedValueOnce(null);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'focusHandoverTab',
      requestId: 'f-err',
      request: { reason: 'login', instructions: 'x' },
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'openSource',
      requestId: 'o-null',
      source: { ref: 1, url: 'https://a.test' },
    });
    await flush();
    expect(a.ofType('response').find((r) => r.requestId === 'f-err')).toMatchObject({
      ok: false,
      error: 'err-msg',
    });
    expect(a.ofType('response').find((r) => r.requestId === 'o-null')).toMatchObject({
      ok: false,
      error: '未知错误',
    });
    release();
    await flush();
    await flush();
    expect(getHooks().getCallbacks()).toEqual({});

    // 启动写入运行记录期间 dispose：launchRun 在写入完成后放弃继续启动引擎
    const baseArea = createArea();
    let resolveSet: () => void = () => {};
    const slowWrite = new Promise<void>((resolve) => {
      resolveSet = resolve;
    });
    let setCalls = 0;
    baseArea.set = vi.fn(async (items: Record<string, unknown>) => {
      setCalls += 1;
      if (setCalls === 1) {
        await slowWrite;
      }
      Object.assign(baseArea.data, items);
    });
    const cancelled = setup(undefined, baseArea);
    const c = connect(cancelled.host);
    c.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'c1',
      conversationId: 'conv-1',
    });
    await flush();
    c.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await waitForCondition(() => setCalls >= 1);
    cancelled.host.dispose();
    resolveSet();
    await flush();
    await flush();
    expect(cancelled.engine.run).not.toHaveBeenCalled();
  });

  it('运行结束后延迟到达的标题事件仍广播给已连接界面', async () => {
    let notifyTitle: ((conversationId: string, title: string) => void) | undefined;
    const { host } = setup(async (hooks) => {
      emitState(hooks);
      notifyTitle = hooks.getCallbacks().onConversationTitle;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await waitForCondition(() => a.last('finished') !== undefined);

    expect(notifyTitle).toBeTypeOf('function');
    notifyTitle?.('conv-1', '只读比价任务');
    await flush();
    expect(a.last('title')).toMatchObject({
      type: 'title',
      conversationId: 'conv-1',
      title: '只读比价任务',
    });
  });

  it('计划消费后宿主广播权威 consumedAt，接管/重连视图收到同一已消费状态', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const planConsumed = vi.fn(async () => undefined);
    const { host, engine } = setup(
      async (hooks) => {
        emitState(hooks);
        hooks.getCallbacks().onMessage?.(
          {
            id: 'plan-msg',
            role: 'tool',
            content: 'task_propose_plan',
            timestamp: 5,
            status: 'complete',
            plan: {
              id: 'p1',
              status: 'approved',
              goal: 'g',
              sites: [],
              allowedTools: [],
              steps: [],
              expectedChanges: [],
              createdAt: 1,
            },
          },
          'conv-1',
        );
        await gate;
      },
      createArea(),
      { onPlanConsumed: planConsumed },
    );
    const view = connect(host);
    view.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    view.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: {
        ...PAYLOAD,
        approvedPlan: {
          id: 'p1',
          status: 'approved',
          goal: 'g',
          sites: [],
          allowedTools: [],
          steps: [],
          expectedChanges: [],
          createdAt: 1,
        } as never,
      },
    });
    await flush();
    await flush();
    const onPlan = (engine.run as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![7] as
      (() => void) | undefined;
    onPlan?.();
    await waitForCondition(() =>
      view
        .ofType('message')
        .some(
          (msg) =>
            msg.message.id === 'plan-msg' && typeof msg.message.plan?.consumedAt === 'number',
        ),
    );
    expect(planConsumed).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ id: 'p1', consumedAt: expect.any(Number) }),
    );
    const reconnected = connect(host);
    reconnected.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    const snap = reconnected.ofType('snapshot')[0];
    expect(snap?.run?.messages.find((msg) => msg.id === 'plan-msg')?.plan?.consumedAt).toEqual(
      expect.any(Number),
    );
    release();
    await flush();
    await flush();
  });

  it('后台原子把控制权交给分屏聊天标签连接，保留待确认请求；失败不改原控制端', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host } = setup(async (hooks) => {
      emitState(hooks);
      hooks.getCallbacks().onConfirm?.({
        toolName: 'tabs_remove',
        params: {},
        affectedObjects: [],
        warnings: [],
      } as never);
      await gate;
    });
    const source = connect(host, {
      tab: { id: 10, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    const main = connect(host, {
      tab: { id: 20, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?split=1',
    });
    source.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    main.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    source.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    const pendingBefore = source.ofType('confirm').find((msg) => msg.request)
      ?.request?.pendingRequestId;
    expect(pendingBefore).toBeTruthy();
    const runId =
      (source.ofType('response').find((r) => r.requestId === 's1')?.result as { runId?: string })
        ?.runId ?? '';
    // 失败路径：目标标签连接不匹配时不改变原控制端
    const wrong = host.transferControlToTab({ conversationId: 'conv-1', tabId: 999, windowId: 1 });
    expect(wrong).toMatchObject({ granted: false, reason: 'client-missing' });
    source.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'abort-check',
      conversationId: 'conv-1',
      runId,
    });
    await flush();
    expect(source.ofType('response').find((r) => r.requestId === 'abort-check')?.ok).toBe(true);

    // 成功移交：新连接成为控制器，旧控制器提交被拒绝，待确认请求仍保留在同一新端
    const second = setup(async (hooks) => {
      emitState(hooks);
      hooks.getCallbacks().onConfirm?.({
        toolName: 'tabs_remove',
        params: {},
        affectedObjects: [],
        warnings: [],
      } as never);
      await gate;
    });
    const s = connect(second.host, {
      tab: { id: 10, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    const m = connect(second.host, {
      tab: { id: 20, windowId: 1 },
      url: 'chrome-extension://ext/sidepanel.html?split=1',
    });
    s.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    m.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b1',
      conversationId: 'conv-1',
    });
    await flush();
    s.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await flush();
    await flush();
    const pending2 = s.ofType('confirm').find((msg) => msg.request)?.request?.pendingRequestId;
    expect(pending2).toBeTruthy();
    const runId2 =
      (s.ofType('response').find((r) => r.requestId === 's1')?.result as { runId?: string })
        ?.runId ?? '';
    const transferred = second.host.transferControlToTab({
      conversationId: 'conv-1',
      tabId: 20,
      windowId: 1,
    });
    expect(transferred.granted).toBe(true);
    await flush();
    expect(m.ofType('control').at(-1)).toMatchObject({ control: true });
    expect(s.ofType('control').at(-1)).toMatchObject({ control: false });
    s.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'old-approve',
      conversationId: 'conv-1',
      runId: runId2,
      pendingRequestId: pending2!,
      decision: 'approve',
    });
    await flush();
    expect(s.ofType('response').find((r) => r.requestId === 'old-approve')?.ok).toBe(false);
    expect(m.ofType('confirm').find((msg) => msg.request)?.request).toMatchObject({
      pendingRequestId: pending2,
    });
    release();
    await flush();
    await flush();
  });

  it('旧运行收尾中收到新 start 时等待收尾完成，不复用已结束的旧运行', async () => {
    let releaseDelete: () => void = () => {};
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const { host, engine, messages } = setup(async (hooks) => {
      emitState(hooks);
    });
    messages.store.deleteRunMessages = vi.fn(async () => {
      await deleteGate;
    });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    a.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload: PAYLOAD });
    await waitForCondition(
      () => vi.mocked(messages.store.deleteRunMessages!).mock.calls.length === 1,
    );

    // 第一个运行引擎已结束、宿主仍在收尾：此时新 start 不能被当作旧运行复用
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's2',
      payload: { ...PAYLOAD, userMessage: '第二条消息' },
    });
    await flush();
    expect(engine.run).toHaveBeenCalledTimes(1);

    releaseDelete();
    const runMock = engine.run as unknown as { mock: { calls: unknown[][] } };
    await waitForCondition(() => runMock.mock.calls.length === 2);
    await flush();
    const first = a.ofType('response').find((r) => r.requestId === 's1')?.result as {
      runId?: string;
    };
    const second = a.ofType('response').find((r) => r.requestId === 's2')?.result as {
      started?: boolean;
      existing?: boolean;
      runId?: string;
    };
    expect(second.started).toBe(true);
    expect(second.existing).toBe(false);
    expect(second.runId).not.toBe(first.runId);
    expect(runMock.mock.calls[1]![1]).toBe('第二条消息');
  });

  it('start 携带计划续跑 continuation 时透传给引擎并保留计划消费回调', async () => {
    const planConsumed = vi.fn(async () => {});
    const { host, engine } = setup(undefined, createArea(), { onPlanConsumed: planConsumed });
    const a = connect(host);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a1',
      conversationId: 'conv-1',
    });
    await flush();
    const plan = {
      id: 'p1',
      goal: '整理',
      sites: [],
      allowedTools: [],
      steps: [],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };
    const continuation = {
      previous: { completedToolCalls: 0 },
      approvedPlan: plan,
    };
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'start',
      requestId: 's1',
      payload: { ...PAYLOAD, userMessage: '', approvedPlan: plan, continuation },
    });
    await flush();
    await flush();

    expect(engine.run).toHaveBeenCalledTimes(1);
    const args = (engine.run as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]!;
    expect(args[10]).toEqual(continuation);
    const onPlan = args[7] as (() => void) | undefined;
    onPlan?.();
    await flush();
    expect(planConsumed).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ id: 'p1', status: 'approved', consumedAt: expect.any(Number) }),
    );
  });
});

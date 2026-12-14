import { describe, it, expect, vi } from 'vitest';
import {
  AgentRunHost,
  type AgentRunEngineHooks,
  type AgentRunEngineLike,
  type AgentRunHostOptions,
  type AgentRunHostPort,
  type AgentRunHostSender,
  type AgentRunRecordArea,
} from '../agent-run-host';
import {
  AGENT_RUN_PROTOCOL,
  type AgentRunClientCommand,
  type AgentRunControlResponse,
  type AgentRunHostMessage,
  type AgentRunStartPayload,
} from '@/shared/agent-run';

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

const PAYLOAD: AgentRunStartPayload = {
  conversationId: 'conv-1',
  userMessage: '你好',
  providerConfig: {
    id: 'p',
    name: 'Provider',
    endpoint: 'https://api.example.com',
    apiKey: 'secret',
    models: { m: { id: 'm', name: 'M' } },
    isLocal: false,
  },
  model: 'm',
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitForCondition(check: () => boolean): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if (check()) return;
    await flush();
  }
  throw new Error('condition not met');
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
  host.connectPort(port, sender);
  return {
    messages,
    send: (cmd: AgentRunClientCommand) => onMessage?.(cmd),
    disconnect: () => onDisconnect?.(),
    last: (type: AgentRunHostMessage['type']) =>
      [...messages].reverse().find((msg) => msg.type === type),
    ofType: <T extends AgentRunHostMessage['type']>(type: T) =>
      messages.filter((msg): msg is Extract<AgentRunHostMessage, { type: T }> => msg.type === type),
    response: (requestId: string) =>
      messages.find(
        (msg): msg is Extract<AgentRunHostMessage, { type: 'response' }> =>
          msg.type === 'response' && msg.requestId === requestId,
      ),
  };
}

function setup(
  runImpl?: (
    hooks: AgentRunEngineHooks,
    ...args: Parameters<AgentRunEngineLike['run']>
  ) => Promise<void>,
  extra: Partial<AgentRunHostOptions> = {},
) {
  let hooks: AgentRunEngineHooks | undefined;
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
    storage: createArea(),
    ...extra,
    createEngine: (h) => {
      hooks = h;
      return engine;
    },
  });
  return { host, engine, getHooks: () => hooks! };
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

function attach(host: AgentRunHost, conversationId: string | null = 'conv-1') {
  const client = connect(host);
  client.send({
    protocol: AGENT_RUN_PROTOCOL,
    type: 'attach',
    requestId: 'attach',
    conversationId,
  });
  return client;
}

function start(client: ReturnType<typeof connect>) {
  client.send({
    protocol: AGENT_RUN_PROTOCOL,
    type: 'start',
    requestId: 'start',
    payload: PAYLOAD,
  });
}

function emittedRequests(hooks: AgentRunEngineHooks) {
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
  hooks.getCallbacks().onHandover?.({ reason: 'login', instructions: '请登录' });
}

describe('AgentRunHost 操作端显式交接（#448）', () => {
  it('显式接管只切换控制权，保留原状态与待确认请求，旧端再也不能发送/停止/审批', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks
        .getCallbacks()
        .onMessage?.(
          { id: 'a1', role: 'assistant', content: '进行中', timestamp: 1, status: 'streaming' },
          'conv-1',
        );
      emittedRequests(hooks);
      await gate;
    });
    const a = attach(host);
    await flush();
    start(a);
    await waitForCondition(() => host.getActiveRunId() !== null);
    await flush();
    const runId = host.getActiveRunId()!;

    const b = attach(host);
    await flush();
    const bSnapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(bSnapshot.run?.control).toBe(false);
    expect(bSnapshot.run?.confirmRequest?.toolName).toBe('tabs_close');
    expect(bSnapshot.run?.dataGrantRequest?.providerName).toBe('P');
    expect(bSnapshot.run?.handoverRequest?.reason).toBe('login');
    const epochBefore = bSnapshot.run?.controlEpoch;

    // B 显式点击接管（携带当前代次）
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'take-1',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: epochBefore,
    });
    await flush();
    expect(b.response('take-1')?.result).toMatchObject({
      granted: true,
      control: true,
      runId,
    });
    expect(b.ofType('control').at(-1)?.control).toBe(true);
    expect(a.ofType('control').at(-1)?.control).toBe(false);

    // 只切换控制权：不自动结算任何待确认请求，也不清空消息/状态
    expect(engine.resolveConfirm).not.toHaveBeenCalled();
    expect(engine.resolveDataGrant).not.toHaveBeenCalled();
    expect(engine.resolveHandover).not.toHaveBeenCalled();
    expect(engine.abort).not.toHaveBeenCalled();
    expect(host.getActiveRunId()).toBe(runId);
    expect(getHooks().getCallbacks()).toBeTruthy();

    // 过期端 A 的发送/停止/审批/计划同步全部失效
    start(a);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'a-abort',
      conversationId: 'conv-1',
      runId,
    });
    for (const cmd of [
      {
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resolveConfirm',
        requestId: 'a-confirm',
        conversationId: 'conv-1',
        runId,
        decision: 'approve',
      },
      {
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resolveDataGrant',
        requestId: 'a-data',
        conversationId: 'conv-1',
        runId,
        scope: 'session',
      },
      {
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resolveHandover',
        requestId: 'a-handover',
        conversationId: 'conv-1',
        runId,
        outcome: 'completed',
      },
      {
        protocol: AGENT_RUN_PROTOCOL,
        type: 'setApprovedPlan',
        requestId: 'a-plan',
        conversationId: 'conv-1',
        runId,
        plan: { id: 'p1', status: 'approved' } as never,
      },
    ] as AgentRunClientCommand[]) {
      a.send(cmd);
    }
    await flush();
    expect(engine.abort).not.toHaveBeenCalled();
    expect(engine.resolveConfirm).not.toHaveBeenCalled();
    expect(engine.resolveDataGrant).not.toHaveBeenCalled();
    expect(engine.resolveHandover).not.toHaveBeenCalled();
    expect(engine.setApprovedPlan).not.toHaveBeenCalled();
    expect(a.response('a-abort')?.ok).toBe(false);
    expect(a.response('a-confirm')?.ok).toBe(false);
    expect(a.response('a-data')?.ok).toBe(false);
    expect(a.response('a-handover')?.ok).toBe(false);
    expect(a.response('a-plan')?.ok).toBe(false);

    // 新操作端 B 逐一显式结算；每个请求至多一次
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'b-confirm',
      conversationId: 'conv-1',
      runId,
      decision: 'approve',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'b-confirm-dup',
      conversationId: 'conv-1',
      runId,
      decision: 'deny',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'b-data',
      conversationId: 'conv-1',
      runId,
      scope: 'once',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'b-handover',
      conversationId: 'conv-1',
      runId,
      outcome: 'completed',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'setApprovedPlan',
      requestId: 'b-plan',
      conversationId: 'conv-1',
      runId,
      plan: null,
    });
    await flush();
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);
    expect(engine.resolveConfirm).toHaveBeenCalledWith('approve');
    expect(engine.resolveDataGrant).toHaveBeenCalledTimes(1);
    expect(engine.resolveHandover).toHaveBeenCalledTimes(1);
    expect(engine.setApprovedPlan).toHaveBeenCalledTimes(1);
    expect(b.response('b-confirm-dup')?.ok).toBe(false);

    release();
    await flush();
    await flush();
  });

  it('交接失败不丢原状态：目标不匹配/未附着/无活动运行时原控制器继续可用', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      emittedRequests(hooks);
      await gate;
    });
    const a = attach(host);
    await flush();
    start(a);
    await waitForCondition(() => host.getActiveRunId() !== null);
    await flush();
    const runId = host.getActiveRunId()!;
    const b = attach(host);
    await flush();
    // 未附着同会话的视图
    const c = connect(host);
    await flush();

    // 目标运行已改变
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'wrong-run',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    // 会话不匹配
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'wrong-conv',
      conversationId: 'conv-2',
      runId,
    });
    // 未附着同会话
    c.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'not-attached',
      conversationId: 'conv-1',
      runId,
    });
    await flush();
    expect(b.response('wrong-run')?.result).toMatchObject({
      granted: false,
      reason: 'run-mismatch',
    });
    expect(b.response('wrong-conv')?.result).toMatchObject({
      granted: false,
      reason: 'conversation-mismatch',
    });
    expect(c.response('not-attached')?.result).toMatchObject({
      granted: false,
      reason: 'not-attached',
    });
    // 失败后没有控制权广播，B/C 仍未获得控制
    expect(b.ofType('control')).toHaveLength(0);
    expect(c.ofType('control')).toHaveLength(0);

    // 原控制器 A 仍可审批/停止，且请求没有被清掉
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'a-confirm',
      conversationId: 'conv-1',
      runId,
      decision: 'approve',
    });
    await flush();
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);
    // B 仍被拒绝
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'b-data',
      conversationId: 'conv-1',
      runId,
      scope: 'deny',
    });
    await flush();
    expect(engine.resolveDataGrant).not.toHaveBeenCalled();

    // 结束并释放后接管失败，不留下可操作运行
    getHooks().getCallbacks().onHandover?.(null);
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'a-abort',
      conversationId: 'conv-1',
      runId,
    });
    release();
    await flush();
    await flush();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'no-run',
      conversationId: 'conv-1',
      runId,
    });
    await flush();
    expect(b.response('no-run')?.result).toMatchObject({
      granted: false,
      reason: 'no-active-run',
    });
  });

  it('重复点击幂等，旧端迟到的重复接管被拒绝；显式切换目标会释放控制权', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host } = setup(async (hooks) => {
      emitState(hooks);
      await gate;
    });
    const a = attach(host);
    await flush();
    start(a);
    await waitForCondition(() => host.getActiveRunId() !== null);
    await flush();
    const runId = host.getActiveRunId()!;
    const b = attach(host);
    await flush();
    const snapshot = b.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    const epoch = snapshot.run?.controlEpoch!;

    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'take-1',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: epoch,
    });
    // 重复点击（响应尚未回来时的旧代次）仍幂等成功，不重复广播
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'take-2',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: epoch,
    });
    await flush();
    expect(b.response('take-1')?.result).toMatchObject({ granted: true });
    expect(b.response('take-2')?.result).toMatchObject({ granted: true });
    expect(b.ofType('control')).toHaveLength(1);
    expect(b.response('take-2')?.result).toMatchObject({
      controlEpoch: (b.response('take-1')?.result as AgentRunControlResponse & { granted: true })
        .controlEpoch,
    });

    // 旧控制器 A 基于旧代次的迟到接管请求被拒绝，不会抢回控制权
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'stale-a',
      conversationId: 'conv-1',
      runId,
      expectedEpoch: epoch,
    });
    await flush();
    expect(a.response('stale-a')?.result).toMatchObject({
      granted: false,
      reason: 'control-changed',
    });
    expect(b.ofType('control').at(-1)?.control).toBe(true);

    // 旧端断开后，控制器 B 切到别的会话：主动释放控制并交给仍附着原会话的视图
    a.disconnect();
    const c = attach(host);
    await flush();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'b-other',
      conversationId: 'conv-2',
    });
    await flush();
    expect(c.ofType('control').at(-1)?.control).toBe(true);
    expect(b.ofType('control').at(-1)?.control).toBe(false);

    release();
    await flush();
    await flush();
  });

  it('超时/失效请求不随交接恢复，运行完成时只收尾一次且迟到回调无效', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks.getCallbacks().onConfirm?.({
        toolName: 'tabs_close',
        params: {},
        affectedObjects: [],
        warnings: [],
      });
      hooks.getCallbacks().onHandover?.({ reason: 'login', instructions: '请登录' });
      await gate;
    });
    const a = attach(host);
    await flush();
    start(a);
    await waitForCondition(() => host.getActiveRunId() !== null);
    await flush();
    const runId = host.getActiveRunId()!;
    const b = attach(host);
    await flush();

    // 模拟接管请求已超时：引擎回调置空，只剩确认请求仍有效
    getHooks().getCallbacks().onHandover?.(null);
    await flush();
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'takeControl',
      requestId: 'take',
      conversationId: 'conv-1',
      runId,
    });
    await flush();
    expect(b.response('take')?.result).toMatchObject({ granted: true });

    // 已超时的接管不能执行；仍有效的审批保留，由新操作端显式结算
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveHandover',
      requestId: 'h-stale',
      conversationId: 'conv-1',
      runId,
      outcome: 'completed',
    });
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-valid',
      conversationId: 'conv-1',
      runId,
      decision: 'approve',
    });
    await flush();
    expect(engine.resolveHandover).not.toHaveBeenCalled();
    expect(b.response('h-stale')?.ok).toBe(false);
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);

    // 交接后运行完成：待确认请求清空，旧/新端迟到结算都被拒绝
    const hooks = getHooks();
    hooks.getCallbacks().onDataGrant?.({
      providerId: 'p',
      providerName: 'P',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'chat',
    });
    release();
    await flush();
    await flush();
    expect(b.ofType('dataGrant').some((msg) => msg.request === null)).toBe(true);
    b.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveDataGrant',
      requestId: 'd-late',
      conversationId: 'conv-1',
      runId,
      scope: 'once',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-late',
      conversationId: 'conv-1',
      runId,
      decision: 'approve',
    });
    await flush();
    expect(engine.resolveDataGrant).not.toHaveBeenCalled();
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);
    expect(b.response('d-late')?.ok).toBe(false);
    expect(a.response('c-late')?.ok).toBe(false);

    // 完成后引擎迟到回调不能复活待确认请求
    const countBefore = b.ofType('confirm').length;
    hooks.getCallbacks().onConfirm?.({
      toolName: 'tabs_close',
      params: {},
      affectedObjects: [],
      warnings: [],
    });
    await flush();
    expect(b.ofType('confirm')).toHaveLength(countBefore);
  });

  it('无其他视图时控制器切走释放空控制权，后续附着可接管；计划/停止校验运行身份', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, engine, getHooks } = setup(async (hooks) => {
      emitState(hooks);
      hooks.getCallbacks().onConfirm?.({
        toolName: 'tabs_close',
        params: {},
        affectedObjects: [],
        warnings: [],
      });
      await gate;
    });
    const a = attach(host);
    await flush();
    start(a);
    await waitForCondition(() => host.getActiveRunId() !== null);
    await flush();
    const runId = host.getActiveRunId()!;

    // 旧运行的迟到停止/计划同步不会命中当前运行
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'abort-old-run',
      conversationId: 'conv-1',
      runId: 'run-old',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'setApprovedPlan',
      requestId: 'plan-old-run',
      conversationId: 'conv-1',
      runId: 'run-old',
      plan: null,
    });
    await flush();
    expect(engine.abort).not.toHaveBeenCalled();
    expect(engine.setApprovedPlan).not.toHaveBeenCalled();
    expect(a.response('plan-old-run')?.ok).toBe(false);

    // 控制器切到别的会话且没有其他同会话视图：控制权留空
    getHooks().getCallbacks().onDataGrant?.({
      providerId: 'p',
      providerName: 'P',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'chat',
    });
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'attach',
      requestId: 'a-other',
      conversationId: 'conv-2',
    });
    await flush();
    const c = attach(host);
    await flush();
    const cSnapshot = c.last('snapshot') as Extract<AgentRunHostMessage, { type: 'snapshot' }>;
    expect(cSnapshot.run?.control).toBe(true);
    expect(cSnapshot.run?.confirmRequest?.toolName).toBe('tabs_close');

    // 旧端 A 仍被拒绝；新控制端 C 可继续结算
    a.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'a-confirm',
      conversationId: 'conv-1',
      runId,
      decision: 'approve',
    });
    c.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'resolveConfirm',
      requestId: 'c-confirm',
      conversationId: 'conv-1',
      runId,
      decision: 'approve',
    });
    await flush();
    expect(a.response('a-confirm')?.ok).toBe(false);
    expect(engine.resolveConfirm).toHaveBeenCalledTimes(1);

    // 完成后迟到的数据授权/接管回调不广播
    const hooks = getHooks();
    release();
    await flush();
    await flush();
    const dataGrantBefore = c.ofType('dataGrant').length;
    const handoverBefore = c.ofType('handover').length;
    hooks.getCallbacks().onDataGrant?.({
      providerId: 'p',
      providerName: 'P',
      sensitivity: 'sensitive',
      reason: 'r',
      purpose: 'chat',
    });
    hooks.getCallbacks().onHandover?.({ reason: 'login', instructions: '请登录' });
    await flush();
    expect(c.ofType('dataGrant')).toHaveLength(dataGrantBefore);
    expect(c.ofType('handover')).toHaveLength(handoverBefore);
  });
});

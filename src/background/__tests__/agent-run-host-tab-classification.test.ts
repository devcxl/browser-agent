import { describe, it, expect, vi } from 'vitest';
import {
  AgentRunHost,
  type AgentRunEngineHooks,
  type AgentRunEngineLike,
  type AgentRunHostOptions,
  type AgentRunHostPort,
  type AgentRunMessageStore,
  type AgentRunRecordArea,
} from '../agent-run-host';
import {
  AGENT_RUN_PROTOCOL,
  type AgentRunClientCommand,
  type AgentRunHostMessage,
} from '@/shared/agent-run';
import type { IJsonRpcClient } from '@/shared/types';
import type {
  TabClassificationPlan,
  TabClassificationPreview,
} from '@/shared/types/tab-classification';
import type { UIMessage } from '@/shared/types/ui';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitForCondition(check: () => boolean): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if (check()) return;
    await flush();
  }
  throw new Error('condition not met');
}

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
  const previews = new Map<string, TabClassificationPreview>();
  const saved: Array<{
    conversationId: string;
    messageId: string;
    preview: TabClassificationPreview;
  }> = [];
  const store: AgentRunMessageStore = {
    saveRunMessage: vi.fn(async () => undefined),
    markRunMessages: vi.fn(async () => undefined),
    deleteRunMessages: vi.fn(async () => undefined),
    loadTabClassification: vi.fn(
      async (_conversationId, messageId) => previews.get(messageId) ?? null,
    ),
    saveTabClassification: vi.fn(async (conversationId, messageId, preview) => {
      previews.set(messageId, preview);
      saved.push({ conversationId, messageId, preview });
    }),
  };
  return { store, previews, saved };
}

interface RpcTab {
  id: number;
  windowId?: number;
  pinned?: boolean;
  groupId?: number;
}

function createFakeRpc(
  options: {
    tabs?: RpcTab[];
    groups?: Array<{ id: number; title?: string }>;
    failGroupTabId?: number;
  } = {},
) {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params });
    switch (method) {
      case 'windows.get':
        return { id: params?.windowId };
      case 'tabs.query':
        return options.tabs ?? [];
      case 'tabGroups.query':
        return options.groups ?? [];
      case 'tabs.group': {
        const tabIds = (params?.tabIds as number[] | undefined) ?? [];
        if (options.failGroupTabId !== undefined && tabIds.includes(options.failGroupTabId)) {
          throw new Error('group failed');
        }
        return { groupId: params?.groupId ?? 21 };
      }
      case 'tabGroups.update':
        return { id: params?.groupId };
      default:
        throw new Error(`unexpected RPC ${method}`);
    }
  });
  const rpc: IJsonRpcClient = {
    request,
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  };
  return { rpc, calls };
}

function makePlan(overrides: Partial<TabClassificationPlan> = {}): TabClassificationPlan {
  return {
    windowId: 7,
    categories: ['工作'],
    groups: [
      {
        category: '工作',
        color: 'blue',
        tabIds: [1, 2],
        tabs: [
          { id: 1, title: '周报', hostname: 'docs.example.com' },
          { id: 2, title: '看板', hostname: 'board.example.com' },
        ],
      },
    ],
    unclassified: [],
    failed: [],
    skipped: { pinned: 0, grouped: 0 },
    sentFields: ['hostname', 'title'],
    ...overrides,
  };
}

function makePreview(overrides: Partial<TabClassificationPreview> = {}): TabClassificationPreview {
  return {
    id: 'tab-classify:tc-1',
    plan: makePlan(),
    status: 'proposed',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function previewMessage(preview: TabClassificationPreview): UIMessage {
  return {
    id: preview.id,
    role: 'tool',
    content: 'tab_classify',
    tabClassification: preview,
    timestamp: 1,
    status: 'complete',
  };
}

const PAYLOAD = {
  conversationId: 'conv-1',
  userMessage: '整理标签页',
  providerConfig: {
    id: 'p',
    name: 'Provider',
    endpoint: 'https://api.example.com',
    apiKey: 'k',
    models: { m: { id: 'm', name: 'M' } },
    isLocal: false,
  },
  model: 'm',
};

function connect(host: AgentRunHost) {
  const messages: AgentRunHostMessage[] = [];
  let onMessage: ((msg: unknown) => void) | undefined;
  const port: AgentRunHostPort = {
    onMessage: {
      addListener: (fn) => {
        onMessage = fn;
      },
    },
    onDisconnect: { addListener: () => undefined },
    postMessage: (msg) => {
      messages.push(msg as AgentRunHostMessage);
    },
  };
  host.connectPort(port, { tab: { windowId: 1 } });
  return {
    messages,
    send: (cmd: AgentRunClientCommand) => onMessage?.(cmd),
    ofType: <T extends AgentRunHostMessage['type']>(type: T) =>
      messages.filter((msg): msg is Extract<AgentRunHostMessage, { type: T }> => msg.type === type),
    responseFor: (requestId: string) =>
      messages.find(
        (msg): msg is Extract<AgentRunHostMessage, { type: 'response' }> =>
          msg.type === 'response' && msg.requestId === requestId,
      ),
  };
}

async function startRun(
  engineRun: (hooks: AgentRunEngineHooks) => Promise<void>,
  options: Partial<AgentRunHostOptions> = {},
) {
  let hooks: AgentRunEngineHooks | undefined;
  const messages = createMessageStore();
  const engine: AgentRunEngineLike = {
    run: vi.fn(async () => {
      await engineRun(hooks!);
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
    storage: createArea(),
    messageStore: messages.store,
    ...options,
    createEngine: (h) => {
      hooks = h;
      return engine;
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
  await waitForCondition(() => client.ofType('response').some((msg) => msg.requestId === 's1'));
  return { host, engine, client, hooks: () => hooks!, messages };
}

describe('AgentRunHost 整理预览批量应用（#548）', () => {
  it('普通模式：卡片确认后由运行宿主执行批量分组并广播/持久化结果', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { rpc, calls } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
    });
    const policy = vi.fn(async () => ({ readOnly: false, yolo: false }));
    const { host, client, messages } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc, getTabClassificationPolicy: policy },
    );

    await waitForCondition(() =>
      client
        .ofType('message')
        .some(
          (msg) =>
            msg.message.id === preview.id && msg.message.tabClassification?.status === 'proposed',
        ),
    );
    expect(calls).toHaveLength(0);

    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap1') !== undefined);

    const response = client.responseFor('ap1')!;
    expect(response.ok).toBe(true);
    expect(response.result).toMatchObject({
      applied: true,
      preview: { status: 'applied', result: { appliedGroupCount: 1, failedGroupCount: 0 } },
    });
    expect(calls.map((call) => call.method)).toEqual(
      expect.arrayContaining([
        'windows.get',
        'tabs.query',
        'tabGroups.query',
        'tabs.group',
        'tabGroups.update',
      ]),
    );
    expect(messages.saved.at(-1)).toMatchObject({
      conversationId: 'conv-1',
      messageId: preview.id,
      preview: { status: 'applied' },
    });
    await waitForCondition(() =>
      client
        .ofType('message')
        .some(
          (msg) =>
            msg.message.id === preview.id && msg.message.tabClassification?.status === 'applied',
        ),
    );
    release();
    await flush();
    host.dispose();
  });

  it('只读模式：拒绝应用且不调用任何浏览器变更 RPC', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { rpc, calls } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
    });
    const { host, client, messages } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc, getTabClassificationPolicy: async () => ({ readOnly: true, yolo: true }) },
    );
    await waitForCondition(() =>
      client.ofType('message').some((msg) => msg.message.id === preview.id),
    );
    // 只读模式优先于 YOLO：不自动应用
    await flush();
    expect(calls).toHaveLength(0);
    expect(messages.saved).toHaveLength(0);

    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap1') !== undefined);
    expect(client.responseFor('ap1')!.result).toMatchObject({
      applied: false,
      reason: 'read-only',
      preview: { status: 'proposed' },
    });
    expect(calls).toHaveLength(0);
    expect(messages.saved).toHaveLength(0);
    release();
    await flush();
    host.dispose();
  });

  it('YOLO 模式：收到分类方案即自动应用并渲染结果状态', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { rpc } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
    });
    const { host, client, messages } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc, getTabClassificationPolicy: async () => ({ readOnly: false, yolo: true }) },
    );

    await waitForCondition(() =>
      client
        .ofType('message')
        .some(
          (msg) =>
            msg.message.id === preview.id && msg.message.tabClassification?.status === 'applied',
        ),
    );
    expect(messages.saved.at(-1)?.preview.status).toBe('applied');
    release();
    await flush();
    host.dispose();
  });

  it('取消后状态为 dismissed，之后不可再应用', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { rpc, calls } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
    });
    const { host, client, messages } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc, getTabClassificationPolicy: async () => ({ readOnly: false, yolo: false }) },
    );
    await waitForCondition(() =>
      client.ofType('message').some((msg) => msg.message.id === preview.id),
    );

    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'dismissTabClassification',
      requestId: 'd1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('d1') !== undefined);
    expect(client.responseFor('d1')!.result).toMatchObject({
      applied: false,
      dismissed: true,
      preview: { status: 'dismissed' },
    });
    expect(messages.saved.at(-1)?.preview.status).toBe('dismissed');

    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap1') !== undefined);
    expect(client.responseFor('ap1')!.result).toMatchObject({
      applied: false,
      reason: 'already-settled',
    });
    expect(calls).toHaveLength(0);
    release();
    await flush();
    host.dispose();
  });

  it('运行结束后应用命令从持久化记录读取预览并应用', async () => {
    const preview = makePreview();
    const messages = createMessageStore();
    messages.previews.set(preview.id, preview);
    const { rpc } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
      ],
    });
    const host = new AgentRunHost({
      storage: createArea(),
      messageStore: messages.store,
      rpc,
      getTabClassificationPolicy: async () => ({ readOnly: false, yolo: false }),
      createEngine: () => ({
        run: vi.fn(async () => undefined),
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
      }),
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap1') !== undefined);
    expect(client.responseFor('ap1')!.result).toMatchObject({
      applied: true,
      preview: { status: 'applied' },
    });
    expect(messages.saved.at(-1)).toMatchObject({
      conversationId: 'conv-1',
      messageId: preview.id,
      preview: { status: 'applied' },
    });
    host.dispose();
  });

  it('应用前重新核验并复用同名标签组：pinned 标签被跳过，不修改既有组标题/颜色', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { rpc, calls } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: true, groupId: -1 },
      ],
      groups: [{ id: 50, title: '工作' }],
    });
    const { host, client } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc, getTabClassificationPolicy: async () => ({ readOnly: false, yolo: false }) },
    );
    await waitForCondition(() =>
      client.ofType('message').some((msg) => msg.message.id === preview.id),
    );
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap1') !== undefined);
    const previewResult = (
      client.responseFor('ap1')!.result as { preview: TabClassificationPreview }
    ).preview;
    expect(previewResult.status).toBe('partially-applied');
    expect(previewResult.result?.groups[0]).toMatchObject({
      category: '工作',
      status: 'success',
      reused: true,
      groupId: 50,
      appliedTabIds: [1],
      skippedTabs: [{ tabId: 2, reason: 'pinned' }],
    });
    expect(calls).toContainEqual({ method: 'tabs.group', params: { tabIds: [1], groupId: 50 } });
    expect(calls.some((call) => call.method === 'tabGroups.update')).toBe(false);
    release();
    await flush();
    host.dispose();
  });

  it('部分组失败时状态记为部分应用并持久化明细', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview({
      plan: makePlan({
        categories: ['工作', '学习'],
        groups: [
          {
            category: '工作',
            color: 'blue',
            tabIds: [1, 2],
            tabs: [
              { id: 1, title: '周报', hostname: 'docs.example.com' },
              { id: 2, title: '看板', hostname: 'board.example.com' },
            ],
          },
          {
            category: '学习',
            color: 'cyan',
            tabIds: [3],
            tabs: [{ id: 3, title: '算法题', hostname: 'study.example.org' }],
          },
        ],
      }),
    });
    const { rpc } = createFakeRpc({
      tabs: [
        { id: 1, windowId: 7, pinned: false, groupId: -1 },
        { id: 2, windowId: 7, pinned: false, groupId: -1 },
        { id: 3, windowId: 7, pinned: false, groupId: -1 },
      ],
      failGroupTabId: 1,
    });
    const { host, client, messages } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc, getTabClassificationPolicy: async () => ({ readOnly: false, yolo: false }) },
    );
    await waitForCondition(() =>
      client.ofType('message').some((msg) => msg.message.id === preview.id),
    );
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap1') !== undefined);
    const result = client.responseFor('ap1')!.result as {
      preview: TabClassificationPreview;
    };
    expect(result.preview.status).toBe('partially-applied');
    expect(result.preview.result).toMatchObject({
      appliedGroupCount: 1,
      failedGroupCount: 1,
    });
    expect(result.preview.result?.groups[0]).toMatchObject({
      category: '工作',
      status: 'failed',
      error: 'group failed',
    });
    expect(messages.saved.at(-1)?.preview.status).toBe('partially-applied');
    release();
    await flush();
    host.dispose();
  });
});

function idleEngine(): AgentRunEngineLike {
  return {
    run: vi.fn(async () => undefined),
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
}

describe('AgentRunHost 整理预览分支边界（#548）', () => {
  const liveTabs: RpcTab[] = [
    { id: 1, windowId: 7, pinned: false, groupId: -1 },
    { id: 2, windowId: 7, pinned: false, groupId: -1 },
  ];

  async function sendApply(host: AgentRunHost, requestId: string, messageId: string) {
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId,
      conversationId: 'conv-1',
      messageId,
    });
    await waitForCondition(() => client.responseFor(requestId) !== undefined);
    return client.responseFor(requestId)!;
  }

  it('未提供策略时按普通模式应用；策略抛错时 fail-closed 为只读', async () => {
    const preview = makePreview();
    const messages = createMessageStore();
    messages.previews.set(preview.id, preview);
    const host = new AgentRunHost({
      storage: createArea(),
      messageStore: messages.store,
      rpc: createFakeRpc({ tabs: liveTabs }).rpc,
      createEngine: () => idleEngine(),
    });
    expect((await sendApply(host, 'ap1', preview.id)).result).toMatchObject({ applied: true });
    host.dispose();

    const preview2 = makePreview({ id: 'tab-classify:tc-2' });
    const messages2 = createMessageStore();
    messages2.previews.set(preview2.id, preview2);
    const rpc2 = createFakeRpc({ tabs: liveTabs });
    const host2 = new AgentRunHost({
      storage: createArea(),
      messageStore: messages2.store,
      rpc: rpc2.rpc,
      getTabClassificationPolicy: async () => {
        throw new Error('policy down');
      },
      createEngine: () => idleEngine(),
    });
    expect((await sendApply(host2, 'ap2', preview2.id)).result).toMatchObject({
      applied: false,
      reason: 'read-only',
    });
    expect(rpc2.calls).toHaveLength(0);
    host2.dispose();
  });

  it('无 rpc 时返回 no-rpc；读取预览抛错按 not-found 处理', async () => {
    const preview = makePreview();
    const messages = createMessageStore();
    messages.previews.set(preview.id, preview);
    const noRpc = new AgentRunHost({
      storage: createArea(),
      messageStore: messages.store,
      createEngine: () => idleEngine(),
    });
    expect((await sendApply(noRpc, 'ap1', preview.id)).result).toMatchObject({
      applied: false,
      reason: 'no-rpc',
    });
    noRpc.dispose();

    const failing = new AgentRunHost({
      storage: createArea(),
      messageStore: {
        ...messages.store,
        loadTabClassification: vi.fn(async () => {
          throw new Error('load failed');
        }),
      },
      rpc: createFakeRpc({ tabs: liveTabs }).rpc,
      createEngine: () => idleEngine(),
    });
    expect((await sendApply(failing, 'ap2', preview.id)).result).toMatchObject({
      applied: false,
      reason: 'not-found',
    });
    failing.dispose();
  });

  it('持久化失败不阻断应用响应；active 中找不到消息时不广播更新', async () => {
    const preview = makePreview();
    const messages = createMessageStore();
    messages.previews.set(preview.id, preview);
    const failingStore = {
      ...messages.store,
      saveTabClassification: vi.fn(async () => {
        throw new Error('save failed');
      }),
    };
    const host = new AgentRunHost({
      storage: createArea(),
      messageStore: failingStore,
      rpc: createFakeRpc({ tabs: liveTabs }).rpc,
      createEngine: () => idleEngine(),
    });
    expect((await sendApply(host, 'ap1', preview.id)).result).toMatchObject({ applied: true });
    host.dispose();

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview2 = makePreview({ id: 'tab-classify:tc-2' });
    const msgs2 = createMessageStore();
    msgs2.previews.set(preview2.id, preview2);
    const { host: host2, client } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        await gate;
      },
      { rpc: createFakeRpc({ tabs: liveTabs }).rpc, messageStore: msgs2.store },
    );
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap2',
      conversationId: 'conv-1',
      messageId: preview2.id,
    });
    await waitForCondition(() => client.responseFor('ap2') !== undefined);
    expect(client.responseFor('ap2')!.result).toMatchObject({ applied: true });
    release();
    await flush();
    host2.dispose();
  });

  it('runId 不匹配与非操作端命令被拒绝', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { host, client } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      { rpc: createFakeRpc({ tabs: liveTabs }).rpc },
    );
    await waitForCondition(() =>
      client.ofType('message').some((msg) => msg.message.id === preview.id),
    );

    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'bad-run',
      conversationId: 'conv-1',
      messageId: preview.id,
      runId: 'other-run',
    });
    await waitForCondition(() => client.responseFor('bad-run') !== undefined);
    expect(client.responseFor('bad-run')).toMatchObject({ ok: false });

    const other = connect(host);
    other.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'other-client',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => other.responseFor('other-client') !== undefined);
    expect(other.responseFor('other-client')).toMatchObject({
      ok: false,
      error: '当前界面不是操作端',
    });
    release();
    await flush();
    host.dispose();
  });

  it('并发应用同一预览时第二次返回已结算', async () => {
    let releaseGroup: () => void = () => {};
    const groupGate = new Promise<void>((resolve) => {
      releaseGroup = resolve;
    });
    let releaseRun: () => void = () => {};
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const preview = makePreview();
    const rpc: IJsonRpcClient = {
      request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        switch (method) {
          case 'windows.get':
            return { id: params?.windowId };
          case 'tabs.query':
            return liveTabs;
          case 'tabGroups.query':
            return [];
          case 'tabs.group':
            await groupGate;
            return { groupId: 21 };
          case 'tabGroups.update':
            return { id: 21 };
          default:
            throw new Error(`unexpected RPC ${method}`);
        }
      }),
      notify: vi.fn(),
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      offRequest: vi.fn(),
      offNotification: vi.fn(),
      disconnect: vi.fn(),
      connected: true,
    } as unknown as IJsonRpcClient;
    const { host, client } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await runGate;
      },
      { rpc, getTabClassificationPolicy: async () => ({ readOnly: false, yolo: false }) },
    );
    await waitForCondition(() =>
      client.ofType('message').some((msg) => msg.message.id === preview.id),
    );
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap1',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await flush();
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap2',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap2') !== undefined);
    expect(client.responseFor('ap2')!.result).toMatchObject({
      applied: false,
      reason: 'already-settled',
    });
    releaseGroup();
    await waitForCondition(() => client.responseFor('ap1') !== undefined);
    expect(client.responseFor('ap1')!.result).toMatchObject({ applied: true });
    releaseRun();
    await flush();
    host.dispose();
  });

  it('YOLO 模式忽略无预览消息并避免重复自动应用同一预览', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const preview = makePreview();
    const { host, messages } = await startRun(
      async (hooks) => {
        hooks.onState({
          status: 'running',
          runState: 'running',
          error: null,
          lastRunOutcome: null,
          runningConversationId: 'conv-1',
          runPageTarget: null,
        });
        hooks
          .getCallbacks()
          .onMessage?.(
            { id: 'plain', role: 'assistant', content: 'hi', timestamp: 1, status: 'complete' },
            'conv-1',
          );
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        hooks.getCallbacks().onMessage?.(previewMessage(preview), 'conv-1');
        await gate;
      },
      {
        rpc: createFakeRpc({ tabs: liveTabs }).rpc,
        getTabClassificationPolicy: async () => ({ readOnly: false, yolo: true }),
      },
    );
    await waitForCondition(() => messages.saved.some((item) => item.preview.status === 'applied'));
    expect(messages.saved.filter((item) => item.preview.status === 'applied')).toHaveLength(1);
    release();
    await flush();
    host.dispose();
  });
});

describe('AgentRunHost 整理预览并发保护（#548 复核）', () => {
  it('拿到应用锁后重新读取预览，已结算则返回 already-settled 且不执行 RPC', async () => {
    const preview = makePreview();
    const settled: TabClassificationPreview = { ...preview, status: 'applied', updatedAt: 9 };
    const messages = createMessageStore();
    const rpcState = createFakeRpc({ tabs: [{ id: 1, windowId: 7, pinned: false, groupId: -1 }] });
    const host = new AgentRunHost({
      storage: createArea(),
      messageStore: {
        ...messages.store,
        loadTabClassification: vi.fn().mockResolvedValueOnce(preview).mockResolvedValue(settled),
      },
      rpc: rpcState.rpc,
      createEngine: () => idleEngine(),
    });
    const client = connect(host);
    client.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'applyTabClassification',
      requestId: 'ap-settled',
      conversationId: 'conv-1',
      messageId: preview.id,
    });
    await waitForCondition(() => client.responseFor('ap-settled') !== undefined);
    expect(client.responseFor('ap-settled')!.result).toMatchObject({
      applied: false,
      reason: 'already-settled',
      preview: { status: 'applied' },
    });
    expect(rpcState.calls).toHaveLength(0);
    host.dispose();
  });
});

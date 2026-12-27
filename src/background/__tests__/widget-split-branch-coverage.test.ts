import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SplitView } from '../split-view';
import { WidgetSplitController } from '../widget-split';
import { WidgetTabSessionStore } from '../widget-session';

const CHAT_BASE = 'chrome-extension://ext/sidepanel.html';
const EXT_ID = 'ext';

function makeTab(overrides: Record<string, unknown> = {}) {
  return {
    id: 2,
    index: 0,
    windowId: 10,
    groupId: -1,
    title: '商品页',
    url: 'https://shop.example/order',
    active: true,
    pinned: false,
    discarded: false,
    incognito: false,
    splitViewId: -1,
    ...overrides,
  };
}

async function setup(
  options: {
    initialTabs?: ReturnType<typeof makeTab>[];
    handoffTimeoutMs?: number;
    useDefaultIssueId?: boolean;
    createPaired?: (
      url: string,
      pageTabId: number,
      index: number,
    ) => Promise<ReturnType<typeof makeTab>>;
    getSettings?: () => Promise<{ enabled: boolean; blacklist: string[] } | undefined>;
    notifyTab?: (
      tabId: number,
      session: unknown,
      opts?: { reload?: boolean },
    ) => Promise<boolean> | boolean;
    transferControl?: (params: {
      conversationId: string;
      chatTabId: number;
      windowId: number;
    }) => Promise<{ ok: boolean; detail?: string }> | { ok: boolean; detail?: string };
  } = {},
) {
  const tabs = new Map<number, ReturnType<typeof makeTab>>(
    (options.initialTabs ?? [makeTab()]).map((item) => [item.id as number, { ...item }]),
  );
  const pendingHandoffs: string[] = [];
  const removed: number[] = [];
  const updated: Array<{ id: number; patch: Record<string, unknown> }> = [];
  let seq = 0;
  const adapter = {
    tabs: {
      get: vi.fn(async (id: number) => {
        const found = tabs.get(id);
        if (!found) throw new Error(`No tab ${id}`);
        return { ...found };
      }),
      query: vi.fn(async (query: { windowId?: number } = {}) =>
        [...tabs.values()]
          .filter((tab) => query.windowId === undefined || tab.windowId === query.windowId)
          .map((tab) => ({ ...tab })),
      ),
      update: vi.fn(async (id: number, patch: Record<string, unknown>) => {
        updated.push({ id, patch });
        const found = tabs.get(id);
        if (found) tabs.set(id, { ...found, ...patch });
        return found ? { ...found } : undefined;
      }),
      remove: vi.fn(async (id: number) => {
        removed.push(id);
        tabs.delete(id);
      }),
    },
    windows: {
      update: vi.fn(async () => ({ id: 10 })),
    },
    splitView: {
      isSupported: vi.fn(() => true),
      createPaired: vi.fn(
        options.createPaired ??
          (async (url: string, pageTabId: number) => {
            const parsed = new URL(url).searchParams.get('handoff');
            if (parsed) pendingHandoffs.push(parsed);
            const chatId = 5;
            const created = makeTab({
              id: chatId,
              index: 1,
              url,
              title: '聊天',
              splitViewId: 77,
            });
            tabs.set(chatId, created);
            const page = tabs.get(pageTabId);
            if (page) tabs.set(pageTabId, { ...page, splitViewId: 77 });
            return { ...created };
          }),
      ),
      createSplit: vi.fn(async () => undefined),
      unsplit: vi.fn(async (splitViewId: number) => {
        for (const [id, tab] of tabs) {
          if (tab.splitViewId === splitViewId) tabs.set(id, { ...tab, splitViewId: -1 });
        }
      }),
    },
  };
  const store = new WidgetTabSessionStore(null);
  await store.ensure(2);
  await store.patch(2, { open: true, conversationId: 'conv-camera' });
  const token = (await store.get(2))!.token;
  const notifyTab = vi.fn(options.notifyTab ?? (async () => true));
  const splitView = new SplitView(
    adapter as never,
    () => 100,
    async () => {},
  );
  const controller = new WidgetSplitController({
    splitView,
    store,
    adapter: adapter as never,
    notifyTab,
    now: () => 100,
    ...(options.useDefaultIssueId ? {} : { issueId: () => `handoff-${(seq += 1)}` }),
    handoffTimeoutMs: options.handoffTimeoutMs ?? 1000,
    ...(options.getSettings ? { getSettings: options.getSettings } : {}),
    ...(options.transferControl ? { transferControl: options.transferControl } : {}),
  });
  return {
    tabs,
    adapter,
    store,
    token,
    notifyTab,
    splitView,
    controller,
    pendingHandoffs,
    removed,
    updated,
  };
}

type Env = Awaited<ReturnType<typeof setup>>;

async function expectHandedOff(
  env: Env,
  conversationId: string | null = 'conv-camera',
  chatTabId = 5,
) {
  const expand = env.controller.expand({
    token: env.token,
    conversationId,
    senderTabId: 2,
    senderWindowId: 10,
  });
  await vi.waitFor(() => expect(env.pendingHandoffs.length).toBeGreaterThan(0));
  const handoffId = env.pendingHandoffs[env.pendingHandoffs.length - 1]!;
  await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(chatTabId)).toBe(true));
  const claim = await env.controller.claimHandoff({ handoffId, senderTabId: chatTabId });
  expect(claim.status).toBe('ok');
  const confirm = await env.controller.confirmHandoff({
    handoffId,
    senderTabId: chatTabId,
    trustedWindowId: 10,
    ok: true,
    conversationId,
  });
  expect(confirm.ok).toBe(true);
  const result = await expand;
  return { result, handoffId, claim };
}

beforeEach(() => {
  vi.stubGlobal('browser', {
    runtime: { getURL: (path: string) => `chrome-extension://${EXT_ID}/${path}` },
  });
});

describe('WidgetSplitController 分支补齐', () => {
  it('临时输入缺少 homeDraft 或队列为空时仅保留有效部分', async () => {
    const env1 = await setup();
    const expand1 = env1.controller.expand({
      token: env1.token,
      conversationId: null,
      senderTabId: 2,
      pendingInput: { queue: [{ id: 'q1', conversationId: 'conv-1', text: '排队' }] },
    });
    await vi.waitFor(() => expect(env1.pendingHandoffs.length).toBe(1));
    const id1 = env1.pendingHandoffs[0]!;
    await vi.waitFor(() => expect(env1.controller.hasActiveHandoffForChatTab(5)).toBe(true));
    await env1.controller.claimHandoff({ handoffId: id1, senderTabId: 5 });
    await env1.controller.confirmHandoff({
      handoffId: id1,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    await expand1;
    expect(
      await env1.controller.takePendingInput({
        handoffId: id1,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toEqual({ queue: [{ id: 'q1', conversationId: 'conv-1', text: '排队' }] });

    const env2 = await setup();
    const expand2 = env2.controller.expand({
      token: env2.token,
      conversationId: null,
      senderTabId: 2,
      pendingInput: {
        homeDraft: { conversationId: null, text: '首页草稿' },
        queue: [{ id: '', conversationId: 'conv-1', text: '无效' }],
      },
    });
    await vi.waitFor(() => expect(env2.pendingHandoffs.length).toBe(1));
    const id2 = env2.pendingHandoffs[0]!;
    await vi.waitFor(() => expect(env2.controller.hasActiveHandoffForChatTab(5)).toBe(true));
    await env2.controller.claimHandoff({ handoffId: id2, senderTabId: 5 });
    await env2.controller.confirmHandoff({
      handoffId: id2,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    await expand2;
    expect(
      await env2.controller.takePendingInput({
        handoffId: id2,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toEqual({ homeDraft: { conversationId: null, text: '首页草稿' } });
  });

  it('未注入 issueId 时使用随机 id；未知聊天标签没有活跃交接', async () => {
    const env = await setup({ useDefaultIssueId: true });
    expect(env.controller.hasActiveHandoffForChatTab(999)).toBe(false);
    const { result, handoffId } = await expectHandedOff(env);
    expect(result.status).toBe('handedOff');
    expect(handoffId.length).toBeGreaterThan(0);
    expect(env.controller.hasActiveHandoffForChatTab(result.pair!.chatTabId)).toBe(true);
  });

  it('同页并发展开共享同一次进行中的任务', async () => {
    const env = await setup();
    const first = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(5)).toBe(true));
    const second = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    const handoffId = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    await env.controller.confirmHandoff({
      handoffId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
      conversationId: 'conv-camera',
    });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.status).toBe('handedOff');
    expect(r2).toEqual(r1);
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
  });

  it('同会话另一承载页等待中的任务失败时共享失败结果', async () => {
    const env = await setup({
      initialTabs: [makeTab({ id: 2 }), makeTab({ id: 4, title: 'B', active: false })],
    });
    await env.store.ensure(4);
    await env.store.patch(4, { open: true, conversationId: 'conv-camera' });
    const token4 = (await env.store.get(4))!.token;

    const first = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const handoffId = env.pendingHandoffs[0]!;
    await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(5)).toBe(true));

    const second = env.controller.expand({
      token: token4,
      conversationId: 'conv-camera',
      senderTabId: 4,
      senderWindowId: 10,
    });
    await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    await env.controller.confirmHandoff({
      handoffId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.status).toBe('failed');
    expect(r2).toEqual(r1);
    expect(env.pendingHandoffs).toHaveLength(1);
  });

  it('复用已带交接参数的聊天标签时不重复导航', async () => {
    const env = await setup({
      initialTabs: [
        makeTab({ splitViewId: 77 }),
        makeTab({ id: 5, url: `${CHAT_BASE}?split=1&handoff=handoff-1`, splitViewId: 77 }),
      ],
    });
    env.pendingHandoffs.push('handoff-1');
    const { result } = await expectHandedOff(env);
    expect(result.status).toBe('handedOff');
    expect(env.updated.some((item) => item.id === 5 && 'url' in item.patch)).toBe(false);
  });

  it('待交接阶段配对失效时认领返回 expired 且不关闭标签', async () => {
    const env = await setup({ handoffTimeoutMs: 200 });
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const handoffId = env.pendingHandoffs[0]!;
    await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(5)).toBe(true));
    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });

    const claim = await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    expect(claim).toEqual({ status: 'expired', detail: 'pair-stale' });
    expect(env.tabs.has(5)).toBe(true);
    const result = await expand;
    expect(result.status).toBe('failed');
  });

  it('控制权移交失败且无 detail 时回退默认文案；原会话缺失时回滚使用默认值', async () => {
    const env = await setup({
      handoffTimeoutMs: 200,
      transferControl: async () => ({ ok: false }),
    });
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const handoffId = env.pendingHandoffs[0]!;
    await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(5)).toBe(true));
    await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    await env.store.remove(2);

    const confirm = await env.controller.confirmHandoff({
      handoffId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
      conversationId: 'conv-camera',
    });
    expect(confirm).toEqual({ ok: false, detail: 'control-transfer-failed' });
    expect(await env.store.get(2)).toMatchObject({
      open: true,
      conversationId: 'conv-camera',
    });
    await expand;
  });

  it('返回浮窗省略 conversationId 且配置允许时成功返回并清理其他展开页', async () => {
    const env = await setup({
      getSettings: async () => ({ enabled: true, blacklist: [] }),
    });
    const { result } = await expectHandedOff(env);

    const returned = await env.controller.returnToWidget(
      { pair: result.pair!, senderTabId: 5 },
      10,
    );
    expect(returned.status).toBe('returned');
    expect(await env.store.get(2)).toMatchObject({ open: true, conversationId: null });
    expect(env.removed).toContain(5);
  });

  it('返回浮窗同步失败且原会话缺失时回滚为默认收起状态', async () => {
    const env = await setup({
      notifyTab: (tabId, session) => {
        const snap = session as { open?: boolean };
        if (tabId === 2 && snap.open === true) return false;
        return true;
      },
    });
    const { result } = await expectHandedOff(env);
    await env.store.remove(2);

    const returned = await env.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-camera', senderTabId: 5 },
      10,
    );
    expect(returned).toMatchObject({ status: 'failed', detail: 'widget-sync-failed' });
    expect(await env.store.get(2)).toMatchObject({ open: false, conversationId: null });
  });

  it('点球时定位到已存在配对返回 focus-main；失效配对清理残留交接并返回打开', async () => {
    const paired = await setup({
      initialTabs: [
        makeTab({ splitViewId: 77 }),
        makeTab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
      ],
    });
    paired.adapter.tabs.update.mockClear();
    const located = await paired.controller.handleOpenIntent(
      { token: paired.token, senderTabId: 2 },
      10,
    );
    expect(located).toEqual({ action: 'focus-main' });
    expect(paired.adapter.tabs.update).toHaveBeenCalledWith(5, { active: true });

    const env = await setup();
    const { handoffId } = await expectHandedOff(env);
    expect(
      await env.controller.syncSelection({
        handoffId,
        conversationId: null,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBe(true);
    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });

    const intent = await env.controller.handleOpenIntent({ token: env.token, senderTabId: 2 }, 10);
    expect(intent).toMatchObject({ action: 'open' });
    expect(env.removed).toContain(5);
  });

  it('多份交接并存时移除标签只清理对应记录，其余会话索引保留', async () => {
    let nextChatId = 5;
    const env = await setup({
      initialTabs: [makeTab({ id: 2 }), makeTab({ id: 4, title: 'B', active: false })],
      createPaired: async (url: string, pageTabId: number) => {
        const handoff = new URL(url).searchParams.get('handoff');
        if (handoff) env.pendingHandoffs.push(handoff);
        const chatId = nextChatId++;
        const splitViewId = pageTabId === 2 ? 77 : 88;
        const created = makeTab({
          id: chatId,
          index: 2,
          url,
          title: '聊天',
          splitViewId,
        });
        env.tabs.set(chatId, created);
        const page = env.tabs.get(pageTabId);
        if (page) env.tabs.set(pageTabId, { ...page, splitViewId });
        return { ...created };
      },
    });
    await env.store.ensure(4);
    await env.store.patch(4, { open: true, conversationId: 'conv-other' });
    const token4 = (await env.store.get(4))!.token;

    const expand1 = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id1 = env.pendingHandoffs[0]!;
    await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(5)).toBe(true));
    await env.controller.claimHandoff({ handoffId: id1, senderTabId: 5 });
    await env.controller.confirmHandoff({
      handoffId: id1,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
      conversationId: 'conv-camera',
    });
    await expand1;

    const expand2 = env.controller.expand({
      token: token4,
      conversationId: 'conv-other',
      senderTabId: 4,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(2));
    const id2 = env.pendingHandoffs[1]!;
    await vi.waitFor(() => expect(env.controller.hasActiveHandoffForChatTab(6)).toBe(true));
    await env.controller.claimHandoff({ handoffId: id2, senderTabId: 6 });
    await env.controller.confirmHandoff({
      handoffId: id2,
      senderTabId: 6,
      trustedWindowId: 10,
      ok: true,
      conversationId: 'conv-other',
    });
    await expand2;

    env.controller.handleTabRemoved(5);
    expect(env.controller.hasActiveHandoffForChatTab(6)).toBe(true);
    expect(await env.controller.hasLiveMainForConversation('conv-other')).toBe(true);
  });
});

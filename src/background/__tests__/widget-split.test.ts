import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SplitView } from '../split-view';
import { WidgetSplitController } from '../widget-split';
import { WidgetTabSessionStore } from '../widget-session';
import { AgentRunHost, type AgentRunHostPort } from '../agent-run-host';
import { AGENT_RUN_PROTOCOL } from '@/shared/agent-run';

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

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function setup(options: {
  supported?: boolean;
  initialTabs?: ReturnType<typeof makeTab>[];
  handoffTimeoutMs?: number;
  issueId?: () => string;
  createPaired?: (
    url: string,
    pageTabId: number,
    index: number,
  ) => Promise<ReturnType<typeof makeTab>>;
  getSettings?: () => Promise<{ enabled: boolean; blacklist: string[] } | undefined>;
  canDisplayTab?: (tabId: number) => Promise<boolean>;
  notifyTab?: (
    tabId: number,
    session: unknown,
    options?: { reload?: boolean },
  ) => Promise<boolean> | boolean;
  transferControl?: (params: {
    conversationId: string;
    chatTabId: number;
    windowId: number;
  }) => Promise<{ ok: boolean; detail?: string }> | { ok: boolean; detail?: string };
} = {}) {
  const tabs = new Map<number, ReturnType<typeof makeTab>>(
    (options.initialTabs ?? [makeTab()]).map((item) => [item.id as number, { ...item }]),
  );
  const createdUrls: string[] = [];
  const removed: number[] = [];
  const updated: Array<{ id: number; patch: Record<string, unknown> }> = [];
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
      isSupported: vi.fn(() => options.supported ?? true),
      createPaired: vi.fn(
        options.createPaired ??
          (async (url: string, pageTabId: number) => {
            createdUrls.push(url);
            const chatId = 5;
            const parsed = new URL(url).searchParams.get('handoff');
            if (parsed) {
              // 记录 handoff id 供测试从 URL 认领
              pendingHandoffs.push(parsed);
            }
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
  const pendingHandoffs: string[] = [];
  const store = new WidgetTabSessionStore(null);
  await store.ensure(2);
  await store.patch(2, { open: true, conversationId: 'conv-camera' });
  const token = (await store.get(2))!.token;
  const notifyTab = vi.fn(options.notifyTab ?? (async () => true));
  let seq = 0;
  const splitView = new SplitView(adapter as never, () => 100, async () => {});
  const controller = new WidgetSplitController({
    splitView,
    store,
    adapter: adapter as never,
    notifyTab,
    now: () => 100,
    issueId: options.issueId ?? (() => `handoff-${(seq += 1)}`),
    handoffTimeoutMs: options.handoffTimeoutMs ?? 1000,
    ...(options.getSettings ? { getSettings: options.getSettings } : {}),
    ...(options.canDisplayTab ? { canDisplayTab: options.canDisplayTab } : {}),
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
    createdUrls,
    pendingHandoffs,
    removed,
    updated,
  };
}

async function expectHandedOff(
  env: Awaited<ReturnType<typeof setup>>,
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

describe('WidgetSplitController 展开与交接', () => {
  it('支持环境创建真实配对并等待主界面认领/确认后交接，原页收起只留球', async () => {
    const env = await setup();
    const { result, handoffId, claim } = await expectHandedOff(env);

    expect(result.status).toBe('handedOff');
    expect(result.pair).toEqual({
      splitViewId: 77,
      windowId: 10,
      pageTabId: 2,
      chatTabId: 5,
    });
    expect(result.canExit).toBe(true);
    expect(env.createdUrls[0]).toContain('handoff=');
    expect(env.createdUrls[0]).toContain('split=1');
    expect(claim.status === 'ok' && claim.handoff).toMatchObject({
      handoffId,
      conversationId: 'conv-camera',
      canExit: true,
      pageTarget: { windowId: 10, tabId: 2, url: 'https://shop.example/order' },
    });
    const session = await env.store.get(2);
    expect(session).toMatchObject({ open: false, conversationId: 'conv-camera' });
    expect(env.notifyTab).toHaveBeenCalledWith(
      2,
      expect.objectContaining({ open: false, conversationId: 'conv-camera' }),
      { reload: true },
    );
  });

  it('重复展开相同网页不重复创建配对或运行，只定位已有主界面', async () => {
    const env = await setup();
    await expectHandedOff(env);
    env.adapter.tabs.update.mockClear();

    const again = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });

    expect(again.status).toBe('handedOff');
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
    expect(env.adapter.tabs.update).toHaveBeenCalledWith(5, { active: true });
  });

  it('不支持环境报告 unsupported，不读取或创建任何标签', async () => {
    const env = await setup({ supported: false });
    const result = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(result.status).toBe('unsupported');
    expect(env.adapter.tabs.get).not.toHaveBeenCalled();
    expect(env.adapter.splitView.createPaired).not.toHaveBeenCalled();
  });

  it('原网页已与其他标签分屏时报告 occupied，保持用户布局与浮窗', async () => {
    const env = await setup({
      initialTabs: [
        makeTab({ splitViewId: 55 }),
        makeTab({ id: 9, url: 'https://other.example/', splitViewId: 55 }),
      ],
    });
    const result = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(result.status).toBe('occupied');
    expect(env.adapter.splitView.createPaired).not.toHaveBeenCalled();
    expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
    expect(await env.store.get(2)).toMatchObject({ open: true });
  });

  it('令牌与发送标签不匹配、会话非法或标签失效/受限/移窗时拒绝展开', async () => {
    const env = await setup();
    expect(
      (
        await env.controller.expand({
          token: env.token,
          conversationId: 'conv-camera',
          senderTabId: 99,
        })
      ).status,
    ).toBe('untrustedWindow');
    expect(
      (
        await env.controller.expand({
          token: env.token,
          conversationId: 'x'.repeat(200),
          senderTabId: 2,
        })
      ).status,
    ).toBe('failed');
    expect(
      (await env.controller.expand({ conversationId: 'conv-camera' })).status,
    ).toBe('untrustedWindow');

    const restricted = await setup({
      initialTabs: [makeTab({ url: 'chrome://settings' })],
    });
    expect(
      (
        await restricted.controller.expand({
          token: restricted.token,
          conversationId: 'conv-camera',
          senderTabId: 2,
        })
      ).status,
    ).toBe('restricted');

    const moved = await setup();
    expect(
      (
        await moved.controller.expand({
          token: moved.token,
          conversationId: 'conv-camera',
          senderTabId: 2,
          senderWindowId: 11,
        })
      ).status,
    ).toBe('untrustedWindow');
    moved.tabs.delete(2);
    expect(
      (
        await moved.controller.expand({
          token: moved.token,
          conversationId: 'conv-camera',
          senderTabId: 2,
        })
      ).status,
    ).toBe('missing');
  });

  it('主界面未确认（超时或明确拒绝）时回退：解除本次配对、清理新标签，原浮窗保持可用', async () => {
    const env = await setup({ handoffTimeoutMs: 20 });
    const result = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(result).toMatchObject({ status: 'failed', detail: 'handoff-failed' });
    expect(env.adapter.splitView.unsplit).toHaveBeenCalledWith(77);
    expect(env.removed).toContain(5);
    expect(await env.store.get(2)).toMatchObject({ open: true });
    expect(env.notifyTab).not.toHaveBeenCalledWith(
      2,
      expect.objectContaining({ open: false }),
      expect.anything(),
    );

    const env2 = await setup();
    const second = env2.controller.expand({
      token: env2.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env2.pendingHandoffs.length).toBe(1));
    const id = env2.pendingHandoffs[0]!;
    await env2.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    expect(
      (
        await env2.controller.confirmHandoff({
          handoffId: id,
          senderTabId: 5,
          trustedWindowId: 10,
          ok: false,
        })
      ).ok,
    ).toBe(false);
    expect((await second).status).toBe('failed');
    expect(env2.removed).toContain(5);
    expect(await env2.store.get(2)).toMatchObject({ open: true });
  });

  it('创建失败/核验失败时回退并保留原浮窗，不解除其他分屏', async () => {
    const env = await setup({
      createPaired: async () => {
        throw new Error('Unexpected property');
      },
    });
    const result = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(result).toMatchObject({ status: 'failed', detail: 'create-rejected' });
    expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
    expect(await env.store.get(2)).toMatchObject({ open: true });
  });

  it('主界面购买前认领可等待创建完成，非法/不匹配认领与确认被拒绝', async () => {
    let resolveCreate: ((tab: ReturnType<typeof makeTab>) => void) | undefined;
    const env = await setup({ issueId: () => 'handoff-pending' });
    env.adapter.splitView.createPaired.mockImplementation(
      (url: string, pageTabId: number) =>
        new Promise((resolve) => {
          resolveCreate = (created) => {
            env.pendingHandoffs.push(new URL(url).searchParams.get('handoff')!);
            env.tabs.set(created.id as number, created);
            const page = env.tabs.get(pageTabId);
            if (page) env.tabs.set(pageTabId, { ...page, splitViewId: 77 });
            resolve(created);
          };
        }),
    );
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.adapter.splitView.createPaired).toHaveBeenCalled());
    const claimPromise = env.controller.claimHandoff({
      handoffId: 'handoff-pending',
      senderTabId: 5,
    });
    await flushMicrotasks();
    expect(env.pendingHandoffs).toEqual([]);
    resolveCreate?.(
      makeTab({ id: 5, url: `${CHAT_BASE}?split=1&handoff=handoff-pending`, splitViewId: 77 }),
    );
    const claim = await claimPromise;
    expect(claim.status).toBe('ok');
    expect((await env.controller.claimHandoff({ handoffId: 'missing', senderTabId: 5 })).status).toBe(
      'missing',
    );
    expect(
      (await env.controller.claimHandoff({ handoffId: 'handoff-pending', senderTabId: 99 }))
        .status,
    ).toBe('untrusted');
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: 'handoff-pending',
          senderTabId: 99,
          trustedWindowId: 10,
          ok: true,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: 'bad',
          senderTabId: 5,
          trustedWindowId: 10,
          ok: true,
        })
      ).ok,
    ).toBe(false);
    await env.controller.confirmHandoff({
      handoffId: 'handoff-pending',
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    expect((await expand).status).toBe('handedOff');
  });

  it('创建失败时等待中的认领得到 missing 而不是永久挂起', async () => {
    const env = await setup({ issueId: () => 'handoff-fail' });
    let rejectCreate: ((err: Error) => void) | undefined;
    env.adapter.splitView.createPaired.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectCreate = reject;
        }),
    );
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.adapter.splitView.createPaired).toHaveBeenCalled());
    const claimPromise = env.controller.claimHandoff({
      handoffId: 'handoff-fail',
      senderTabId: 5,
    });
    await flushMicrotasks();
    rejectCreate?.(new Error('boom'));
    expect((await claimPromise).status).toBe('missing');
    expect((await expand).status).toBe('failed');
  });

  it('复用已有未记录的配对：导航聊天标签完成交接，但不允许自动解除', async () => {
    const env = await setup({
      initialTabs: [
        makeTab({ splitViewId: 77 }),
        makeTab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
      ],
    });
    env.pendingHandoffs.push('handoff-paired');
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    // openForWidgetPage 使用传入的 handoffId；此用例固定为 handoff-1
    await vi.waitFor(() => expect(env.adapter.tabs.update).toHaveBeenCalled());
    expect(env.adapter.splitView.createPaired).not.toHaveBeenCalled();
    const urlUpdate = env.updated.find((item) => item.id === 5);
    expect(urlUpdate?.patch.url).toContain('handoff=');
    const handoffId = new URL(String(urlUpdate!.patch.url)).searchParams.get('handoff')!;
    const claim = await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    expect(claim.status === 'ok' && claim.handoff.canExit).toBe(false);
    await env.controller.confirmHandoff({ handoffId, senderTabId: 5, trustedWindowId: 10, ok: true });
    const result = await expand;
    expect(result).toMatchObject({ status: 'handedOff', canExit: false });

    const returned = await env.controller.returnToWidget(
      {
        pair: result.pair!,
        conversationId: 'conv-camera',
        senderTabId: 5,
      },
      10,
    );
    expect(returned.status).toBe('unproven');
    expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
  });
});

describe('WidgetSplitController 定位、同步与返回', () => {
  it('主界面存活时点球只聚焦聊天标签且重复点击幂等', async () => {
    const env = await setup();
    await expectHandedOff(env);
    env.adapter.tabs.update.mockClear();
    env.adapter.windows.update.mockClear();

    const first = await env.controller.handleOpenIntent({ token: env.token, senderTabId: 2 }, 10);
    const second = await env.controller.handleOpenIntent({ token: env.token, senderTabId: 2 }, 10);

    expect(first).toEqual({ action: 'focus-main' });
    expect(second).toEqual({ action: 'focus-main' });
    expect(env.adapter.tabs.update).toHaveBeenCalledWith(5, { active: true });
    expect(env.adapter.tabs.update).toHaveBeenCalledTimes(2);
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
    expect(await env.store.get(2)).toMatchObject({ open: false });
  });

  it('直接关闭聊天标签后点球只打开原会话浮窗，保留最新同步的会话', async () => {
    const env = await setup();
    await expectHandedOff(env);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(true);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 99,
        trustedWindowId: 10,
        conversationId: 'conv-x',
      }),
    ).toBe(false);
    expect(
      await env.controller.syncSelection({
        conversationId: 'conv-x',
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBe(false);

    env.tabs.delete(5);
    env.controller.handleTabRemoved(5);
    const intent = await env.controller.handleOpenIntent(
      { token: env.token, senderTabId: 2 },
      10,
    );

    expect(intent).toEqual({
      action: 'open',
      session: expect.objectContaining({ conversationId: 'conv-flights', open: false }),
    });
    // 不隐式取消/批准，也不新建配对
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
  });

  it('浏览器直接解除分屏（非应用返回）后点球回到浮窗并清理失效配对', async () => {
    const env = await setup();
    await expectHandedOff(env);
    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });
    env.adapter.splitView.unsplit.mockClear();

    const intent = await env.controller.handleOpenIntent(
      { token: env.token, senderTabId: 2 },
      10,
    );

    expect(intent).toMatchObject({ action: 'open' });
    expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
    expect(env.removed).toContain(5);
    expect(await env.store.get(2)).toMatchObject({ conversationId: 'conv-camera' });
  });

  it('主界面显式返回：解除本次配对、在原网页展开当前选中会话并关闭主界面标签', async () => {
    const env = await setup();
    const { result } = await expectHandedOff(env);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(true);
    env.notifyTab.mockClear();

    const returned = await env.controller.returnToWidget(
      {
        pair: result.pair!,
        conversationId: 'conv-flights',
        senderTabId: 5,
      },
      10,
    );

    expect(returned.status).toBe('returned');
    expect(env.adapter.splitView.unsplit).toHaveBeenCalledWith(77);
    expect(await env.store.get(2)).toMatchObject({
      open: true,
      conversationId: 'conv-flights',
    });
    expect(env.notifyTab).toHaveBeenCalledWith(
      2,
      expect.objectContaining({ open: true, conversationId: 'conv-flights' }),
      { reload: true },
    );
    expect(env.adapter.tabs.update).toHaveBeenCalledWith(2, { active: true });
    expect(env.adapter.windows.update).toHaveBeenCalledWith(10, { focused: true });
    expect(env.removed).toContain(5);

    // 再次返回无法证明配对，保守不解除
    env.adapter.splitView.unsplit.mockClear();
    const again = await env.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(again.status).toBe('unproven');
    expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('返回前缺少发送标签时不解除配对，保守保留主界面', async () => {
    const env = await setup();
    const { result } = await expectHandedOff(env);
    const pair = result.pair!;

    expect(
      (await env.controller.returnToWidget({ pair, conversationId: 'conv-camera' }, 10)).status,
    ).toBe('unproven');
    expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
  });

  it('返回的各类拒绝分支不解除分屏、不关闭网页', async () => {
    const env = await setup();
    const { result } = await expectHandedOff(env);
    const pair = result.pair!;

    expect((await env.controller.returnToWidget({}, 10)).status).toBe('unproven');
    expect(
      (await env.controller.returnToWidget({ pair, conversationId: 'c' }, 99)).status,
    ).toBe('unproven');
    expect(
      (
        await env.controller.returnToWidget(
          { pair, conversationId: 'c', senderTabId: 99 },
          10,
        )
      ).status,
    ).toBe('unproven');
    expect(
      (
        await env.controller.returnToWidget(
          { pair, conversationId: 'x'.repeat(200), senderTabId: 5 },
          10,
        )
      ).status,
    ).toBe('failed');

    env.adapter.splitView.unsplit.mockRejectedValueOnce(new Error('unsplit failed'));
    const failed = await env.controller.returnToWidget(
      { pair, conversationId: 'conv-camera', senderTabId: 5 },
      10,
    );
    expect(failed.status).toBe('failed');
    expect(await env.store.get(2)).toMatchObject({ open: false });
  });

  it('返回时非法配对与不支持环境直接拒绝', async () => {
    const env = await setup({ supported: false });
    const result = await env.controller.returnToWidget(
      {
        pair: { splitViewId: 1, windowId: 1, pageTabId: 2, chatTabId: 5 },
        conversationId: 'conv-camera',
      },
      1,
    );
    expect(result.status).toBe('unsupported');
  });

  it('打开意图标识缺失时返回错误，且不打开/创建任何东西', async () => {
    const env = await setup();
    const intent = await env.controller.handleOpenIntent({});
    expect(intent).toEqual({ error: '缺少可核实的标签标识' });
  });

  it('并发展开共享同一次任务；失效的旧交接记录被丢弃后重新配对', async () => {
    const env = await setup();
    let resolveCreate: ((tab: ReturnType<typeof makeTab>) => void) | undefined;
    env.adapter.splitView.createPaired.mockImplementationOnce(
      (url: string, pageTabId: number) =>
        new Promise((resolve) => {
          resolveCreate = (created) => {
            env.pendingHandoffs.push(new URL(url).searchParams.get('handoff')!);
            env.tabs.set(created.id as number, created);
            const page = env.tabs.get(pageTabId);
            if (page) env.tabs.set(pageTabId, { ...page, splitViewId: 77 });
            resolve(created);
          };
        }),
    );
    const first = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    const second = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1));
    resolveCreate?.(
      makeTab({ id: 5, url: `${CHAT_BASE}?split=1&handoff=handoff-1`, splitViewId: 77 }),
    );
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    expect((await env.controller.claimHandoff({ handoffId: 'handoff-1', senderTabId: 5 })).status).toBe('ok');
    await env.controller.confirmHandoff({ handoffId: 'handoff-1', senderTabId: 5, trustedWindowId: 10, ok: true });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.status).toBe('handedOff');
    expect(r2.status).toBe('handedOff');
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);

    // 原配对已失效：丢弃旧交接记录并重新创建
    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });
    const third = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(2));
    const newHandoff = env.pendingHandoffs[1]!;
    expect((await env.controller.claimHandoff({ handoffId: newHandoff, senderTabId: 5 })).status).toBe('ok');
    await env.controller.confirmHandoff({ handoffId: newHandoff, senderTabId: 5, trustedWindowId: 10, ok: true });
    expect((await third).status).toBe('handedOff');
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(2);
  });

  it('交接与返回时收起同会话其他仍展开的浮窗；展示会话切换只改当前会话', async () => {
    const env = await setup();
    await env.store.ensure(3);
    await env.store.patch(3, { open: true, conversationId: 'conv-camera' });

    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    const confirmed = await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
      conversationId: 'conv-camera',
    });
    expect(confirmed.ok).toBe(true);
    const result = await expand;
    expect(result.status).toBe('handedOff');
    expect(await env.store.get(2)).toMatchObject({ conversationId: 'conv-camera' });
    expect(env.notifyTab).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ open: false }),
      { reload: true },
    );

    expect(
      await env.controller.syncSelection({
        handoffId: id,
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-updated',
      }),
    ).toBe(true);
    expect(await env.store.get(2)).toMatchObject({ conversationId: 'conv-updated' });
    // 原交接会话与目标保持不变，只有当前展示会话变化
    const claimAgain = await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    expect(claimAgain).toMatchObject({
      status: 'restored',
      handoff: {
        conversationId: 'conv-camera',
        currentConversationId: 'conv-updated',
        pageTarget: { tabId: 2, url: 'https://shop.example/order' },
      },
    });

    await env.store.patch(3, { open: true, conversationId: 'conv-flights' });
    env.notifyTab.mockClear();
    const returned = await env.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(returned.status).toBe('returned');
    expect(env.notifyTab).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ open: false }),
      { reload: true },
    );
  });

  it('同步选择严格校验 handoffId/发送标签/可信窗口，并在存储失败时回滚展示会话', async () => {
    const env = await setup();
    await expectHandedOff(env);

    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'x'.repeat(200),
      }),
    ).toBe(false);
    // 错误 handoffId 不得回退按 chatTab 命中其他记录
    expect(
      await env.controller.syncSelection({
        handoffId: 'wrong-handoff',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(false);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 99,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(false);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 99,
        conversationId: 'conv-flights',
      }),
    ).toBe(false);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(true);
    vi.spyOn(env.store, 'patch').mockRejectedValueOnce(new Error('storage failed'));
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-camera',
      }),
    ).toBe(false);
    expect(await env.store.get(2)).toMatchObject({ conversationId: 'conv-flights' });
  });

  it('展开失败结果带配对详情时原样透传；异常收敛为 failed 且不留挂起认领', async () => {
    const env = await setup();
    const pair = { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 };
    vi.spyOn(env.splitView, 'openForWidgetPage').mockResolvedValueOnce({
      status: 'failed',
      capability: { supported: true },
      pair,
      canExit: true,
      detail: 'custom-failure',
    });
    const withPair = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(withPair).toMatchObject({
      status: 'failed',
      detail: 'custom-failure',
      pair,
      canExit: true,
    });

    vi.spyOn(env.splitView, 'openForWidgetPage').mockRejectedValueOnce(new Error('boom'));
    const thrown = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(thrown).toMatchObject({ status: 'failed', detail: 'boom' });
  });

  it('无法识别的令牌/未知令牌与无会话记录的打开意图返回错误或空会话', async () => {
    const env = await setup();
    expect(await env.controller.handleOpenIntent({ token: 'x'.repeat(200), senderTabId: 2 })).toEqual(
      { error: '缺少可核实的标签标识' },
    );
    expect(await env.controller.handleOpenIntent({ token: 'unknown', senderTabId: 2 })).toEqual({
      error: '缺少可核实的标签标识',
    });
    // 发送标签存在但尚未建立标签会话记录：仍按打开处理，不携带伪造会话
    const bare = await setup();
    await bare.store.remove(2);
    const intent = await bare.controller.handleOpenIntent({ senderTabId: 2 }, 10);
    expect(intent).toEqual({ action: 'open' });
  });

  it('移除原网页标签也清理交接记录；复用已有分屏超时不关闭用户配对', async () => {
    const env = await setup();
    await expectHandedOff(env);
    env.tabs.delete(2);
    env.controller.handleTabRemoved(2);
    // 原网页标签移除后不再能定位主界面
    const intent = await env.controller.handleOpenIntent({ senderTabId: 2 }, 10);
    expect(intent).toMatchObject({ action: 'open' });

    const pairedEnv = await setup({
      initialTabs: [
        makeTab({ splitViewId: 77 }),
        makeTab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
      ],
      handoffTimeoutMs: 15,
    });
    const paired = await pairedEnv.controller.expand({
      token: pairedEnv.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    expect(paired.status).toBe('failed');
    expect(pairedEnv.adapter.splitView.unsplit).not.toHaveBeenCalled();
    expect(pairedEnv.removed).toEqual([]);
  });

  it('分屏解除失败时返回 failed；不匹配的配对信息返回 invalid-pair', async () => {
    const env = await setup();
    const { result } = await expectHandedOff(env);
    expect(
      (await env.controller.returnToWidget({ pair: {}, conversationId: 'conv-camera' }, 10))
        .status,
    ).toBe('unproven');

    env.adapter.splitView.unsplit.mockRejectedValueOnce(new Error('unsplit failed'));
    const failed = await env.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-camera', senderTabId: 5 },
      10,
    );
    expect(failed).toMatchObject({ status: 'failed', detail: 'unsplit-rejected' });
  });

  it('返回时无交接记录（工具栏并排）仍可释放本次配对；退出状态映射透传', async () => {
    const pair = { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 };
    const store = new WidgetTabSessionStore(null);
    await store.ensure(2);
    await store.patch(2, { open: false, conversationId: 'conv-camera' });
    const pageTab = makeTab({ id: 2, windowId: 10, splitViewId: 77 });
    const chatTab = makeTab({
      id: 5,
      windowId: 10,
      url: `${CHAT_BASE}?split=1`,
      splitViewId: 77,
    });
    const adapter = {
      tabs: {
        get: vi.fn(async (id: number) => {
          if (id === 2) return { ...pageTab };
          if (id === 5) return { ...chatTab };
          throw new Error('missing');
        }),
        update: vi.fn(async () => ({})),
        remove: vi.fn(async () => undefined),
      },
      windows: { update: vi.fn(async () => ({})) },
    };
    const splitView = {
      capability: () => ({ supported: true }),
      getRecord: () => ({
        ...pair,
        createdAt: 1,
        createdChatTab: true,
      }),
      verifyLivePair: vi.fn(async () => true),
      exitPair: vi.fn(async () => ({ status: 'released', capability: { supported: true } })),
    };
    const controller = new WidgetSplitController({
      splitView: splitView as never,
      store,
      adapter: adapter as never,
      notifyTab: vi.fn(async () => true),
    });
    const returned = await controller.returnToWidget(
      { pair, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(returned.status).toBe('returned');
    expect(adapter.tabs.remove).toHaveBeenCalledWith(5);
    expect(await store.get(2)).toMatchObject({ open: true, conversationId: 'conv-flights' });

    splitView.exitPair.mockResolvedValueOnce({ status: 'unproven', capability: { supported: true } });
    const unproven = await controller.returnToWidget(
      { pair, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(unproven.status).toBe('unproven');

    splitView.exitPair.mockResolvedValueOnce({
      status: 'unsupported',
      capability: { supported: true },
    });
    const unsupported = await controller.returnToWidget(
      { pair, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(unsupported.status).toBe('unsupported');

    splitView.exitPair.mockResolvedValueOnce({
      status: 'failed',
      capability: { supported: true },
      detail: 'retry',
    } as never);
    const failed = await controller.returnToWidget(
      { pair, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(failed).toMatchObject({ status: 'failed', detail: 'retry' });

    splitView.getRecord = vi.fn(() => null) as never;
    const missing = await controller.returnToWidget(
      { pair, conversationId: 'conv-flights', senderTabId: 5 },
      10,
    );
    expect(missing.status).toBe('unproven');
  });

  it('复用已有分屏后浏览器解除分屏：不删除用户聊天标签但清理交接记录', async () => {
    const env = await setup({
      initialTabs: [
        makeTab({ splitViewId: 77 }),
        makeTab({ id: 5, url: `${CHAT_BASE}?split=1`, splitViewId: 77 }),
      ],
    });
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.adapter.tabs.update).toHaveBeenCalled());
    const url = env.updated.find((item) => item.id === 5)?.patch.url as string;
    const handoffId = new URL(url).searchParams.get('handoff')!;
    env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    await env.controller.confirmHandoff({ handoffId, senderTabId: 5, trustedWindowId: 10, ok: true });
    await expand;

    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });
    const intent = await env.controller.handleOpenIntent(
      { token: env.token, senderTabId: 2 },
      10,
    );
    expect(intent).toMatchObject({ action: 'open' });
    expect(env.removed).not.toContain(5);
  });

  it('空会话展开、非 Error 异常与无效交接参数都保守处理', async () => {
    const env = await setup();
    const expand = env.controller.expand({
      token: env.token,
      conversationId: null,
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    expect(
      (
        await env.controller.claimHandoff({
          handoffId: id,
          senderTabId: 5,
        })
      ).status,
    ).toBe('ok');
    await env.controller.confirmHandoff({ handoffId: id, senderTabId: 5, trustedWindowId: 10, ok: true });
    expect((await expand).status).toBe('handedOff');
    expect(await env.store.get(2)).toMatchObject({ open: false, conversationId: null });

    const fresh = await setup();
    vi.spyOn(fresh.splitView, 'openForWidgetPage').mockRejectedValueOnce('not-an-error');
    const nonError = await fresh.controller.expand({
      token: fresh.token,
      conversationId: null,
      senderTabId: 2,
    });
    expect(nonError).toMatchObject({ status: 'failed', detail: 'expand-failed' });

    expect((await env.controller.claimHandoff({})).status).toBe('missing');
    expect((await env.controller.confirmHandoff({})).ok).toBe(false);
    expect(
      await env.controller.syncSelection({
        conversationId: 'conv-1',
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBe(false);
    expect(
      await env.controller.syncSelection({
        handoffId: id,
        conversationId: null,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBe(true);
    expect(await env.store.get(2)).toMatchObject({ conversationId: null });
  });

  it('网页没有标题时仍建立交接目标，并支持仅凭发送标签同步会话', async () => {
    const env = await setup({
      initialTabs: [makeTab({ title: undefined })],
    });
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    const claim = await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    expect(claim.status === 'ok' && claim.handoff.pageTarget.title).toBeUndefined();
    await env.controller.confirmHandoff({ handoffId: id, senderTabId: 5, trustedWindowId: 10, ok: true });
    await expand;
    expect(
      await env.controller.syncSelection({
        handoffId: id,
        conversationId: 'conv-flights',
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBe(true);
  });
});

describe('WidgetSplitController 审查修复回归（#450）', () => {
  it('失效配对清理只清理记录：聊天标签已导航普通网页或移窗时绝不关闭', async () => {
    const navigated = await setup();
    await expectHandedOff(navigated);
    navigated.tabs.set(2, { ...navigated.tabs.get(2)!, splitViewId: -1 });
    navigated.tabs.set(5, {
      ...navigated.tabs.get(5)!,
      url: 'https://user.example/important-notes',
    });
    const intent = await navigated.controller.handleOpenIntent(
      { token: navigated.token, senderTabId: 2 },
      10,
    );
    expect(intent).toMatchObject({ action: 'open' });
    expect(navigated.removed).not.toContain(5);
    expect(navigated.tabs.has(5)).toBe(true);

    const moved = await setup();
    await expectHandedOff(moved);
    moved.tabs.set(2, { ...moved.tabs.get(2)!, splitViewId: -1 });
    moved.tabs.set(5, { ...moved.tabs.get(5)!, windowId: 11 });
    const movedIntent = await moved.controller.handleOpenIntent(
      { token: moved.token, senderTabId: 2 },
      10,
    );
    expect(movedIntent).toMatchObject({ action: 'open' });
    expect(moved.removed).not.toContain(5);
    expect(moved.tabs.has(5)).toBe(true);
  });

  it('等待期间解除分屏/超时后迟到 confirm 失败，不触发控制权移交', async () => {
    const transfer = vi.fn(async () => ({ ok: true }));
    const env = await setup({ transferControl: transfer, handoffTimeoutMs: 20 });
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    expect((await expand).status).toBe('failed');
    expect(transfer).not.toHaveBeenCalled();
    const late = await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    expect(late.ok).toBe(false);
    expect(transfer).not.toHaveBeenCalled();

    const unsplitEnv = await setup({ transferControl: transfer, handoffTimeoutMs: 500 });
    const unsplitExpand = unsplitEnv.controller.expand({
      token: unsplitEnv.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(unsplitEnv.pendingHandoffs.length).toBe(1));
    const unsplitId = unsplitEnv.pendingHandoffs[0]!;
    await unsplitEnv.controller.claimHandoff({ handoffId: unsplitId, senderTabId: 5 });
    // 用户直接解除分屏：实时配对核验失败，confirm 必须拒绝且不转移控制权
    unsplitEnv.tabs.set(2, { ...unsplitEnv.tabs.get(2)!, splitViewId: -1 });
    const stale = await unsplitEnv.controller.confirmHandoff({
      handoffId: unsplitId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    expect(stale).toMatchObject({ ok: false, detail: 'pair-stale' });
    expect(transfer).not.toHaveBeenCalled();
    await unsplitEnv.controller.confirmHandoff({
      handoffId: unsplitId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    expect((await unsplitExpand).status).toBe('failed');
  });

  it('控制权移交失败时回滚原页浮窗并保留原控制器；成功后由后台移交', async () => {
    const failing = vi.fn(async () => ({ ok: false, detail: 'client-missing' }));
    const env = await setup({ transferControl: failing });
    env.notifyTab.mockClear();
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    const failed = await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    expect(failed).toMatchObject({ ok: false, detail: 'client-missing' });
    expect(failing).toHaveBeenCalledWith({
      conversationId: 'conv-camera',
      chatTabId: 5,
      windowId: 10,
    });
    // 原页浮窗被回滚为打开状态，配对仍属于本次创建（expand 最终失败后释放）
    expect(await env.store.get(2)).toMatchObject({ open: true });
    await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    expect((await expand).status).toBe('failed');
    expect(env.adapter.splitView.unsplit).toHaveBeenCalledWith(77);

    const transfer = vi.fn(async () => ({ ok: true }));
    const okEnv = await setup({ transferControl: transfer });
    const { result, handoffId } = await expectHandedOffWith(okEnv, transfer);
    expect(result.status).toBe('handedOff');
    expect(transfer).toHaveBeenCalledTimes(1);
    const restored = await okEnv.controller.claimHandoff({
      handoffId,
      senderTabId: 5,
    });
    expect(restored.status).toBe('restored');
    // 无 handoff 参数的刷新按聊天标签恢复已消费态
    const restoredByTab = await okEnv.controller.claimHandoff({ senderTabId: 5 });
    expect(restoredByTab.status).toBe('restored');
  });

  async function expectHandedOffWith(
    env: Awaited<ReturnType<typeof setup>>,
    _transfer: unknown,
  ) {
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBeGreaterThan(0));
    const handoffId = env.pendingHandoffs[env.pendingHandoffs.length - 1]!;
    await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    const confirm = await env.controller.confirmHandoff({
      handoffId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    expect(confirm.ok).toBe(true);
    return { result: await expand, handoffId };
  }

  it('返回前发现受限页/黑名单/浮窗禁用/content 未注入/同步失败时保留主界面与配对', async () => {
    const base = await setup();
    const { result } = await expectHandedOff(base);
    const pair = result.pair!;
    const expectFailed = async (
      env: Awaited<ReturnType<typeof setup>>,
      detail: string,
    ) => {
      env.adapter.splitView.unsplit.mockClear();
      const returned = await env.controller.returnToWidget(
        { pair, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      );
      expect(returned).toMatchObject({ status: 'failed', detail });
      expect(env.adapter.splitView.unsplit).not.toHaveBeenCalled();
      expect(env.splitView.getRecord(pair)).not.toBeNull();
      expect(env.tabs.has(5)).toBe(true);
      expect(await env.store.get(2)).toMatchObject({ open: false });
    };

    // 受限页
    const restricted = await setup();
    await expectHandedOff(restricted);
    restricted.tabs.set(2, { ...restricted.tabs.get(2)!, url: 'chrome://settings' });
    await expectFailed(restricted, 'page-restricted');

    // 黑名单
    const blocked = await setup({
      getSettings: async () => ({ enabled: true, blacklist: ['shop.example'] }),
    });
    await expectHandedOff(blocked);
    await expectFailed(blocked, 'widget-unavailable');

    // 浮动控件禁用
    const disabled = await setup({
      getSettings: async () => ({ enabled: false, blacklist: [] }),
    });
    await expectHandedOff(disabled);
    await expectFailed(disabled, 'widget-unavailable');

    // 配置读取失败保守失败
    const settingsFail = await setup({
      getSettings: async () => {
        throw new Error('read failed');
      },
    });
    await expectHandedOff(settingsFail);
    await expectFailed(settingsFail, 'widget-settings-failed');

    // content script 未注入/不可接收
    const noContent = await setup({ canDisplayTab: async () => false });
    await expectHandedOff(noContent);
    await expectFailed(noContent, 'content-unavailable');

    // 同步消息未确认应用
    const syncFail = await setup({
      notifyTab: async (tabId, session) => {
        const snap = session as { open?: boolean; conversationId?: string | null };
        // 交接收起原页成功；返回展开浮窗的同步失败
        if (tabId === 2 && snap.open === true) return false;
        return true;
      },
    });
    await expectHandedOff(syncFail);
    await expectFailed(syncFail, 'widget-sync-failed');
  });

  it('一次性取回首页草稿/排队消息：仅当前交接聊天标签可消费一次', async () => {
    const env = await setup();
    const expand = env.controller.expand({
      token: env.token,
      conversationId: null,
      senderTabId: 2,
      pendingInput: {
        homeDraft: { conversationId: null, text: '首页草稿' },
        queue: [
          { id: 'q1', conversationId: 'conv-1', text: '排队消息' },
          { id: '', conversationId: 'conv-1', text: 'invalid' },
        ],
      },
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    await expand;

    expect(
      await env.controller.takePendingInput({
        handoffId: id,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toEqual({
      homeDraft: { conversationId: null, text: '首页草稿' },
      queue: [{ id: 'q1', conversationId: 'conv-1', text: '排队消息' }],
    });
    expect(
      await env.controller.takePendingInput({
        handoffId: id,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBeNull();
    expect(
      await env.controller.takePendingInput({
        handoffId: id,
        senderTabId: 99,
        trustedWindowId: 10,
      }),
    ).toBeNull();
    expect(
      await env.controller.takePendingInput({
        handoffId: id,
        senderTabId: 5,
        trustedWindowId: 99,
      }),
    ).toBeNull();
  });

  it('同会话跟随到另一承载标签后：点球/展开只定位已存在主界面，不重复配对', async () => {
    const env = await setup({
      initialTabs: [makeTab({ id: 2 }), makeTab({ id: 4, title: 'B', active: false })],
    });
    await env.store.ensure(4);
    await env.store.patch(4, { open: true, conversationId: 'conv-camera' });
    const tokenB = (await env.store.get(4))!.token;
    // A 保留会话记录但已收起（#449 跟随结果）
    await env.store.patch(2, { open: false, conversationId: 'conv-camera' });

    const expand = env.controller.expand({
      token: tokenB,
      conversationId: 'conv-camera',
      senderTabId: 4,
      senderWindowId: 10,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const handoffId = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId, senderTabId: 5 });
    await env.controller.confirmHandoff({
      handoffId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    const handedOff = await expand;
    expect(handedOff.status).toBe('handedOff');
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
    expect(await env.controller.hasLiveMainForConversation('conv-camera')).toBe(true);

    env.adapter.tabs.update.mockClear();
    const intentFromA = await env.controller.handleOpenIntent(
      { token: env.token, senderTabId: 2 },
      10,
    );
    expect(intentFromA).toEqual({ action: 'focus-main' });
    expect(env.adapter.tabs.update).toHaveBeenCalledWith(5, { active: true });

    const expandFromA = await env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
      senderWindowId: 10,
    });
    expect(expandFromA).toMatchObject({
      status: 'handedOff',
      pair: { pageTabId: 4, chatTabId: 5 },
    });
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(1);
    expect(env.removed).not.toContain(2);
  });

  it('主界面已参与分屏时后台拒绝为另一网页创建第二个分屏配对', async () => {
    const env = await setup({
      initialTabs: [makeTab({ id: 2 }), makeTab({ id: 4, title: 'B', active: false })],
    });
    const { result } = await expectHandedOff(env);
    expect(env.controller.hasActiveHandoffForChatTab(result.pair!.chatTabId)).toBe(true);
    const createPairedCalls = env.adapter.splitView.createPaired.mock.calls.length;
    const { PageTargets } = await import('../page-targets');
    const targets = new PageTargets(
      {
        tabs: env.adapter.tabs,
        windows: { get: vi.fn().mockResolvedValue({ id: 10 }) },
      } as never,
      10,
      5,
    );
    // 聊天标签已与网页 2 分屏：即使目标网页 4 未分屏也拒绝新建第二个配对
    const second = await env.splitView.open(targets, {
      binding: { windowId: 10, tabId: 4, url: 'https://shop.example/order', boundAt: 1 },
    });
    expect(second).toMatchObject({ status: 'occupied', detail: 'chat-tab-split' });
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(createPairedCalls);
    expect(env.adapter.tabs.remove).not.toHaveBeenCalled();
  });

  it('真实协调器 + 宿主控制权交接集成：成功移交保留待审批；失败/超时原操作端仍可继续', async () => {
    function connect(host: AgentRunHost, sender: { tab?: { id?: number; windowId?: number }; url?: string }) {
      const sent: any[] = [];
      let onMsg: ((m: unknown) => void) | undefined;
      let onDisc: (() => void) | undefined;
      const port: AgentRunHostPort = {
        onMessage: { addListener: (fn) => { onMsg = fn; } },
        onDisconnect: { addListener: (fn) => { onDisc = fn; } },
        postMessage: (msg) => sent.push(msg),
      };
      host.connectPort(port, sender);
      return {
        sent,
        send: (cmd: unknown) => onMsg?.(cmd),
        disconnect: () => onDisc?.(),
        ofType: (type: string) =>
          sent.filter((m) => m?.type === type),
      };
    }
    const makeHost = () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let hooksRef: any;
      const engine = {
        run: vi.fn(async () => {
          hooksRef.onState({
            status: 'running',
            runState: 'running',
            error: null,
            lastRunOutcome: null,
            runningConversationId: 'conv-camera',
            runPageTarget: null,
          });
          hooksRef.getCallbacks().onConfirm?.({
            toolName: 'tabs_remove',
            params: {},
            affectedObjects: [],
            warnings: [],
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
        storage: null,
        createEngine: (hooks) => {
          hooksRef = hooks;
          return engine as never;
        },
      });
      return { host, release, engine };
    };
    const payload = {
      conversationId: 'conv-camera',
      userMessage: 'hi',
      providerConfig: {
        id: 'p',
        name: 'P',
        endpoint: 'https://api.example.com',
        apiKey: 'k',
        models: { m: { id: 'm', name: 'M' } },
        isLocal: false,
      },
      model: 'm',
    };

    const { host, release } = makeHost();
    const source = connect(host, {
      tab: { id: 2, windowId: 10 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    const main = connect(host, {
      tab: { id: 5, windowId: 10 },
      url: 'chrome-extension://ext/sidepanel.html?split=1',
    });
    source.send({ protocol: AGENT_RUN_PROTOCOL, type: 'attach', requestId: 'a1', conversationId: 'conv-camera' });
    main.send({ protocol: AGENT_RUN_PROTOCOL, type: 'attach', requestId: 'b1', conversationId: 'conv-camera' });
    await flushMicrotasks();
    source.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload });
    await flushMicrotasks();
    await flushMicrotasks();
    const pending = source.ofType('confirm').find((m: any) => m.request)?.request?.pendingRequestId;
    expect(pending).toBeTruthy();

    const env = await setup({
      transferControl: ({ conversationId, chatTabId, windowId }) => {
        const res = host.transferControlToTab({ conversationId, tabId: chatTabId, windowId });
        return res.granted ? { ok: true } : { ok: false, detail: res.reason };
      },
    });
    const { result } = await expectHandedOff(env);
    expect(result.status).toBe('handedOff');
    await flushMicrotasks();
    expect(main.ofType('control').at(-1)).toMatchObject({ control: true });
    expect(source.ofType('control').at(-1)).toMatchObject({ control: false });
    // 待审批请求保留并由新操作端继续呈现，不自动批准
    expect(main.ofType('confirm').find((m: any) => m.request)?.request?.pendingRequestId).toBe(pending);
    expect(host.transferControlToTab({ conversationId: 'conv-camera', tabId: 999, windowId: 10 })).toMatchObject({
      granted: false,
      reason: 'client-missing',
    });
    release();
    await flushMicrotasks();
    await flushMicrotasks();

    // 目标连接缺失（失败）与超时场景：原控制器继续保持可操作
    const failedHost = makeHost();
    const src2 = connect(failedHost.host, {
      tab: { id: 2, windowId: 10 },
      url: 'chrome-extension://ext/sidepanel.html?embedded=1',
    });
    src2.send({ protocol: AGENT_RUN_PROTOCOL, type: 'attach', requestId: 'a1', conversationId: 'conv-camera' });
    await flushMicrotasks();
    src2.send({ protocol: AGENT_RUN_PROTOCOL, type: 'start', requestId: 's1', payload });
    await flushMicrotasks();
    await flushMicrotasks();
    const transferFail = failedHost.host.transferControlToTab({
      conversationId: 'conv-camera',
      tabId: 5,
      windowId: 10,
    });
    expect(transferFail).toMatchObject({ granted: false, reason: 'client-missing' });
    // 原控制器仍可收到/处理命令（abort 成功）
    const runId =
      (src2.ofType('response').find((r: any) => r.requestId === 's1')?.result as any)?.runId ?? '';
    src2.send({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      requestId: 'abort-ok',
      conversationId: 'conv-camera',
      runId,
    });
    await flushMicrotasks();
    expect(src2.ofType('response').find((r: any) => r.requestId === 'abort-ok')?.ok).toBe(true);
    failedHost.release();
    await flushMicrotasks();
    await flushMicrotasks();
  });
});

describe('WidgetSplitController 校验与边界（#450 审查修复）', () => {
  it('交接临时输入规范化：丢弃畸形项并保留合法草稿/队列与 @ 标签', async () => {
    const env = await setup();
    const expand = env.controller.expand({
      token: env.token,
      conversationId: null,
      senderTabId: 2,
      pendingInput: {
        homeDraft: { conversationId: null, text: '首页草稿' },
        queue: [
          null,
          'bad',
          { id: 'x'.repeat(129), conversationId: 'conv-1', text: 'bad id' },
          { id: 'q-bad-conv', conversationId: 'x'.repeat(129), text: 'bad conv' },
          { id: 'q-empty', conversationId: 'conv-1', text: '' },
          { id: 'q-long', conversationId: 'conv-1', text: 'x'.repeat(20001) },
          {
            id: 'q-ok',
            conversationId: 'conv-1',
            text: '排队消息',
            tabs: [
              null,
              { id: 'bad' },
              { id: 7 },
              { id: 8, windowId: 10, title: '标题', url: 'https://example.com/' },
            ],
          },
          { id: 'q-ok2', conversationId: 'conv-1', text: '无标签', tabs: [] },
        ],
      },
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    await expand;
    const input = await env.controller.takePendingInput({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
    });
    expect(input).toEqual({
      homeDraft: { conversationId: null, text: '首页草稿' },
      queue: [
        {
          id: 'q-ok',
          conversationId: 'conv-1',
          text: '排队消息',
          tabs: [
            { id: 7 },
            { id: 8, windowId: 10, title: '标题', url: 'https://example.com/' },
          ],
        },
        { id: 'q-ok2', conversationId: 'conv-1', text: '无标签' },
      ],
    });
  });

  it('根临时输入不是对象或全为畸形项时按无输入处理', async () => {
    for (const pendingInput of [
      'not-object',
      null,
      { homeDraft: { conversationId: 'x'.repeat(129), text: 'bad' }, queue: 'no' },
      { homeDraft: { conversationId: null, text: 'x'.repeat(20001) } },
    ]) {
      const env = await setup();
      const expand = env.controller.expand({
        token: env.token,
        conversationId: null,
        senderTabId: 2,
        pendingInput,
      });
      await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
      const id = env.pendingHandoffs[0]!;
      await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
      await env.controller.confirmHandoff({
        handoffId: id,
        senderTabId: 5,
        trustedWindowId: 10,
        ok: true,
      });
      await expand;
      expect(
        await env.controller.takePendingInput({
          handoffId: id,
          senderTabId: 5,
          trustedWindowId: 10,
        }),
      ).toBeNull();
    }
  });

  it('认领/确认/同步/取输入/返回的非法参数与过期配对分支均拒绝且不抛错', async () => {
    const env = await setup();
    expect(
      (await env.controller.claimHandoff({ handoffId: 'x'.repeat(200), senderTabId: 5 })).status,
    ).toBe('missing');
    expect((await env.controller.claimHandoff({})).status).toBe('missing');
    expect((await env.controller.claimHandoff({ senderTabId: 99 })).status).toBe('missing');
    expect(
      (await env.controller.confirmHandoff({ handoffId: 'x'.repeat(200), senderTabId: 5 })).ok,
    ).toBe(false);
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: 'missing',
          senderTabId: 5,
          trustedWindowId: 10,
        })
      ).ok,
    ).toBe(false);
    expect(await env.controller.takePendingInput({ handoffId: 'bad' })).toBeNull();

    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    expect((await env.controller.claimHandoff({ senderTabId: 5 })).status).toBe('missing');
    expect(
      await env.controller.takePendingInput({
        handoffId: id,
        senderTabId: 5,
        trustedWindowId: 10,
      }),
    ).toBeNull();
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: id,
          senderTabId: 5,
          trustedWindowId: 10,
        })
      ).ok,
    ).toBe(true);
    expect((await expand).status).toBe('handedOff');
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: id,
          senderTabId: 5,
          trustedWindowId: 10,
        })
      ).ok,
    ).toBe(false);

    // 配对已失效：再次认领返回 expired 并清理
    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });
    const expired = await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    expect(expired).toMatchObject({ status: 'expired', detail: 'pair-stale' });
    expect(env.removed).toContain(5);
  });

  it('等待期间页面受限、存储/同步/控制权移交异常时确认失败且不改变原控制端', async () => {
    const restricted = await setup();
    const exp1 = restricted.controller.expand({
      token: restricted.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(restricted.pendingHandoffs.length).toBe(1));
    const id1 = restricted.pendingHandoffs[0]!;
    await restricted.controller.claimHandoff({ handoffId: id1, senderTabId: 5 });
    restricted.tabs.set(2, { ...restricted.tabs.get(2)!, url: 'chrome://settings' });
    expect(
      await restricted.controller.confirmHandoff({
        handoffId: id1,
        senderTabId: 5,
        trustedWindowId: 10,
        ok: true,
      }),
    ).toMatchObject({ ok: false, detail: 'page-restricted' });
    await restricted.controller.confirmHandoff({
      handoffId: id1,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    expect((await exp1).status).toBe('failed');

    const storeFail = await setup();
    const exp2 = storeFail.controller.expand({
      token: storeFail.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(storeFail.pendingHandoffs.length).toBe(1));
    const id2 = storeFail.pendingHandoffs[0]!;
    await storeFail.controller.claimHandoff({ handoffId: id2, senderTabId: 5 });
    vi.spyOn(storeFail.store, 'patch').mockRejectedValueOnce(new Error('patch failed'));
    expect(
      await storeFail.controller.confirmHandoff({
        handoffId: id2,
        senderTabId: 5,
        trustedWindowId: 10,
        ok: true,
      }),
    ).toMatchObject({ ok: false, detail: 'page-session-failed' });
    await storeFail.controller.confirmHandoff({
      handoffId: id2,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    expect((await exp2).status).toBe('failed');

    const syncFail = await setup({
      notifyTab: async () => {
        throw new Error('sync failed');
      },
    });
    const exp3 = syncFail.controller.expand({
      token: syncFail.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(syncFail.pendingHandoffs.length).toBe(1));
    const id3 = syncFail.pendingHandoffs[0]!;
    await syncFail.controller.claimHandoff({ handoffId: id3, senderTabId: 5 });
    expect(
      await syncFail.controller.confirmHandoff({
        handoffId: id3,
        senderTabId: 5,
        trustedWindowId: 10,
        ok: true,
      }),
    ).toMatchObject({ ok: false, detail: 'page-sync-failed' });
    await syncFail.controller.confirmHandoff({
      handoffId: id3,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    expect((await exp3).status).toBe('failed');

    const transferThrow = await setup({
      transferControl: async () => {
        throw new Error('control failed');
      },
    });
    const exp4 = transferThrow.controller.expand({
      token: transferThrow.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(transferThrow.pendingHandoffs.length).toBe(1));
    const id4 = transferThrow.pendingHandoffs[0]!;
    await transferThrow.controller.claimHandoff({ handoffId: id4, senderTabId: 5 });
    expect(
      await transferThrow.controller.confirmHandoff({
        handoffId: id4,
        senderTabId: 5,
        trustedWindowId: 10,
        ok: true,
      }),
    ).toMatchObject({ ok: false, detail: 'control-transfer-failed' });
    await transferThrow.controller.confirmHandoff({
      handoffId: id4,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    expect((await exp4).status).toBe('failed');
  });

  it('返回校验分支：待确认交接、配对失效、可操作页缺失、配置缺失/异常、content 异常、同步异常与会话写入失败', async () => {
    const pendingEnv = await setup({ handoffTimeoutMs: 500 });
    const exp = pendingEnv.controller.expand({
      token: pendingEnv.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(pendingEnv.pendingHandoffs.length).toBe(1));
    const hid = pendingEnv.pendingHandoffs[0]!;
    await pendingEnv.controller.claimHandoff({ handoffId: hid, senderTabId: 5 });
    const pendingPair = { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 };
    expect(
      await pendingEnv.controller.returnToWidget(
        { pair: pendingPair, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      ),
    ).toMatchObject({ status: 'unproven', detail: 'handoff-pending' });
    await pendingEnv.controller.confirmHandoff({
      handoffId: hid,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    await exp;

    const stale = await setup();
    const { result } = await expectHandedOff(stale);
    stale.tabs.set(2, { ...stale.tabs.get(2)!, splitViewId: -1 });
    expect(
      await stale.controller.returnToWidget(
        { pair: result.pair!, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      ),
    ).toMatchObject({ status: 'unproven', detail: 'pair-stale' });

    const noSettings = await setup({ getSettings: async () => undefined });
    const { result: r2 } = await expectHandedOff(noSettings);
    expect(
      (
        await noSettings.controller.returnToWidget(
          { pair: r2.pair!, conversationId: 'conv-camera', senderTabId: 5 },
          10,
        )
      ).status,
    ).toBe('returned');

    const contentThrow = await setup({
      canDisplayTab: async () => {
        throw new Error('ping failed');
      },
    });
    const { result: r3 } = await expectHandedOff(contentThrow);
    expect(
      await contentThrow.controller.returnToWidget(
        { pair: r3.pair!, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      ),
    ).toMatchObject({ status: 'failed', detail: 'content-unavailable' });

    const syncThrow = await setup({
      notifyTab: async (tabId, session) => {
        const snap = session as { open?: boolean };
        if (tabId === 2 && snap.open === true) throw new Error('sync failed');
        return true;
      },
    });
    const { result: r4 } = await expectHandedOff(syncThrow);
    expect(
      await syncThrow.controller.returnToWidget(
        { pair: r4.pair!, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      ),
    ).toMatchObject({ status: 'failed', detail: 'widget-sync-failed' });

    const patchFail = await setup();
    const { result: r5 } = await expectHandedOff(patchFail);
    vi.spyOn(patchFail.store, 'patch').mockRejectedValueOnce(new Error('write failed'));
    expect(
      await patchFail.controller.returnToWidget(
        { pair: r5.pair!, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      ),
    ).toMatchObject({ status: 'failed', detail: 'page-session-failed' });
  });

  it('返回解除分屏期间聊天标签被导航普通网页：返回成功但不关闭该标签', async () => {
    const env = await setup();
    const { result } = await expectHandedOff(env);
    env.adapter.splitView.unsplit.mockImplementationOnce(async () => {
      env.tabs.set(5, {
        ...env.tabs.get(5)!,
        url: 'https://user.example/unsaved-draft',
        splitViewId: -1,
      });
    });
    const returned = await env.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-camera', senderTabId: 5 },
      10,
    );
    expect(returned.status).toBe('returned');
    expect(env.removed).not.toContain(5);
    expect(env.tabs.has(5)).toBe(true);
  });

  it('返回期间页面标签被移窗/缺失时保留主界面；同步会话在配对失效时回滚', async () => {
    const env = await setup();
    const { result } = await expectHandedOff(env);
    // 聊天标签在解除后窗口变化：仍返回成功且不关闭
    env.adapter.splitView.unsplit.mockImplementationOnce(async () => {
      env.tabs.set(5, { ...env.tabs.get(5)!, windowId: 12, splitViewId: -1 });
    });
    const returned = await env.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-camera', senderTabId: 5 },
      10,
    );
    expect(returned.status).toBe('returned');
    expect(env.removed).not.toContain(5);

    const syncEnv = await setup();
    await expectHandedOff(syncEnv);
    syncEnv.tabs.set(2, { ...syncEnv.tabs.get(2)!, splitViewId: -1 });
    expect(
      await syncEnv.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(false);

    const noRecord = await setup();
    await expectHandedOff(noRecord);
    vi.spyOn(noRecord.splitView, 'getRecord').mockReturnValueOnce(null);
    expect(
      await noRecord.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 5,
        trustedWindowId: 10,
        conversationId: 'conv-flights',
      }),
    ).toBe(false);
  });
});

describe('WidgetSplitController 补充边界（#450 审查修复）', () => {
  it('同网页已有交接记录但传入空会话：定位存活主界面；失效时清理后重新展开失败', async () => {
    const env = await setup();
    await expectHandedOff(env);
    env.adapter.tabs.update.mockClear();
    const located = await env.controller.expand({
      token: env.token,
      conversationId: null,
      senderTabId: 2,
      senderWindowId: 10,
    });
    expect(located).toMatchObject({ status: 'handedOff', pair: { chatTabId: 5 } });
    expect(env.adapter.tabs.update).toHaveBeenCalledWith(5, { active: true });

    vi.spyOn(env.splitView, 'verifyLivePair').mockResolvedValueOnce(false);
    vi.spyOn(env.splitView, 'openForWidgetPage').mockResolvedValueOnce({
      status: 'failed',
      capability: { supported: true },
      detail: 'forced',
    });
    const failed = await env.controller.expand({
      token: env.token,
      conversationId: null,
      senderTabId: 2,
      senderWindowId: 10,
    });
    expect(failed).toMatchObject({ status: 'failed', detail: 'forced' });
  });

  it('确认交接校验可信窗口与会话一致；无效 handoffId 取回临时输入返回 null', async () => {
    const env = await setup();
    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: id,
          senderTabId: 5,
          trustedWindowId: 99,
          ok: true,
        })
      ).detail,
    ).toBe('untrusted-window');
    expect(
      (
        await env.controller.confirmHandoff({
          handoffId: id,
          senderTabId: 5,
          trustedWindowId: 10,
          conversationId: 'conv-other',
          ok: true,
        })
      ).detail,
    ).toBe('conversation-mismatch');
    expect(await env.controller.takePendingInput({ handoffId: 'x'.repeat(200) })).toBeNull();
    await env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: false,
    });
    await expand;
  });

  it('返回前页面标签已缺失时保留配对；解除期间聊天标签 id/URL/分屏状态变化时不关闭', async () => {
    const missing = await setup();
    const { result } = await expectHandedOff(missing);
    vi.spyOn(missing.splitView, 'verifyLivePair').mockResolvedValueOnce(true);
    missing.tabs.delete(2);
    const failed = await missing.controller.returnToWidget(
      { pair: result.pair!, conversationId: 'conv-camera', senderTabId: 5 },
      10,
    );
    expect(failed).toMatchObject({ status: 'failed', detail: 'page-missing' });

    for (const mutate of [
      (env: Awaited<ReturnType<typeof setup>>) => {
        env.tabs.set(5, { ...env.tabs.get(5)!, id: 6, splitViewId: -1 });
      },
      (env: Awaited<ReturnType<typeof setup>>) => {
        env.tabs.set(5, { ...env.tabs.get(5)!, url: undefined as unknown as string, splitViewId: -1 });
      },
      (env: Awaited<ReturnType<typeof setup>>) => {
        env.tabs.set(5, { ...env.tabs.get(5)!, splitViewId: 88 });
      },
      (env: Awaited<ReturnType<typeof setup>>) => {
        env.tabs.delete(2);
        env.tabs.set(5, { ...env.tabs.get(5)!, splitViewId: -1 });
      },
    ]) {
      const env = await setup();
      const { result: r } = await expectHandedOff(env);
      env.adapter.splitView.unsplit.mockImplementationOnce(async () => {
        mutate(env);
      });
      const returned = await env.controller.returnToWidget(
        { pair: r.pair!, conversationId: 'conv-camera', senderTabId: 5 },
        10,
      );
      expect(returned.status).toBe('returned');
      expect(env.removed).not.toContain(5);
    }
  });

  it('等待期间标签关闭会结算失败并清理挂起状态，同页面随后可重新展开', async () => {
    const env = await setup({ handoffTimeoutMs: 500 });
    const first = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const firstId = env.pendingHandoffs[0]!;
    await env.controller.claimHandoff({ handoffId: firstId, senderTabId: 5 });
    env.tabs.delete(5);
    env.controller.handleTabRemoved(5);
    expect((await first).status).toBe('failed');
    expect((await env.controller.claimHandoff({ handoffId: firstId, senderTabId: 5 })).status).toBe(
      'missing',
    );

    // 清理失效配对后同一网页可重新展开，不复用悬挂的 in-flight Promise
    env.tabs.set(2, { ...env.tabs.get(2)!, splitViewId: -1 });
    const second = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(2));
    const secondId = env.pendingHandoffs[1]!;
    expect((await env.controller.claimHandoff({ handoffId: secondId, senderTabId: 5 })).status).toBe(
      'ok',
    );
    await env.controller.confirmHandoff({
      handoffId: secondId,
      senderTabId: 5,
      trustedWindowId: 10,
      ok: true,
    });
    expect((await second).status).toBe('handedOff');
  });
});

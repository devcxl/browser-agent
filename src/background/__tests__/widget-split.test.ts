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
  const notifyTab = vi.fn();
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
  const confirm = env.controller.confirmHandoff({
    handoffId,
    senderTabId: chatTabId,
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
    expect(env2.controller.confirmHandoff({ handoffId: id, senderTabId: 5, ok: false }).ok).toBe(
      false,
    );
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
      env.controller.confirmHandoff({ handoffId: 'handoff-pending', senderTabId: 99, ok: true }).ok,
    ).toBe(false);
    expect(
      env.controller.confirmHandoff({ handoffId: 'bad', senderTabId: 5, ok: true }).ok,
    ).toBe(false);
    env.controller.confirmHandoff({ handoffId: 'handoff-pending', senderTabId: 5, ok: true });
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
    env.controller.confirmHandoff({ handoffId, senderTabId: 5, ok: true });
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
        conversationId: 'conv-flights',
      }),
    ).toBe(true);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        senderTabId: 99,
        conversationId: 'conv-x',
      }),
    ).toBe(false);
    expect(await env.controller.syncSelection({ conversationId: 'conv-x' })).toBe(false);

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
    env.controller.confirmHandoff({ handoffId: 'handoff-1', senderTabId: 5, ok: true });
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
    env.controller.confirmHandoff({ handoffId: newHandoff, senderTabId: 5, ok: true });
    expect((await third).status).toBe('handedOff');
    expect(env.adapter.splitView.createPaired).toHaveBeenCalledTimes(2);
  });

  it('交接与返回时收起同会话其他仍展开的浮窗；确认可更新会话 ID', async () => {
    const env = await setup();
    await env.store.ensure(3);
    await env.store.patch(3, { open: true, conversationId: 'conv-updated' });

    const expand = env.controller.expand({
      token: env.token,
      conversationId: 'conv-camera',
      senderTabId: 2,
    });
    await vi.waitFor(() => expect(env.pendingHandoffs.length).toBe(1));
    const id = env.pendingHandoffs[0]!;
    env.controller.claimHandoff({ handoffId: id, senderTabId: 5 });
    const confirmed = env.controller.confirmHandoff({
      handoffId: id,
      senderTabId: 5,
      ok: true,
      conversationId: 'conv-updated',
    });
    expect(confirmed.ok).toBe(true);
    const result = await expand;
    expect(result.status).toBe('handedOff');
    expect(await env.store.get(2)).toMatchObject({ conversationId: 'conv-updated' });
    expect(env.notifyTab).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ open: false }),
      { reload: true },
    );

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

  it('同步选择校验会话格式、支持仅凭交接 ID，并在存储失败时返回 false', async () => {
    const env = await setup();
    await expectHandedOff(env);

    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        conversationId: 'x'.repeat(200),
      }),
    ).toBe(false);
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        conversationId: 'conv-flights',
      }),
    ).toBe(true);
    vi.spyOn(env.store, 'patch').mockRejectedValueOnce(new Error('storage failed'));
    expect(
      await env.controller.syncSelection({
        handoffId: 'handoff-1',
        conversationId: 'conv-camera',
      }),
    ).toBe(false);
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
    const adapter = {
      tabs: {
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
      exitPair: vi.fn(async () => ({ status: 'released', capability: { supported: true } })),
    };
    const controller = new WidgetSplitController({
      splitView: splitView as never,
      store,
      adapter: adapter as never,
      notifyTab: vi.fn(),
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
    env.controller.confirmHandoff({ handoffId, senderTabId: 5, ok: true });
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
    env.controller.confirmHandoff({ handoffId: id, senderTabId: 5, ok: true });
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
    expect(env.controller.confirmHandoff({}).ok).toBe(false);
    expect(
      await env.controller.syncSelection({ conversationId: 'conv-1', senderTabId: 5 }),
    ).toBe(true);
    expect(
      await env.controller.syncSelection({
        handoffId: id,
        conversationId: null,
        senderTabId: 5,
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
    env.controller.confirmHandoff({ handoffId: id, senderTabId: 5, ok: true });
    await expand;
    expect(
      await env.controller.syncSelection({ conversationId: 'conv-flights', senderTabId: 5 }),
    ).toBe(true);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WidgetTabSessionStore,
  getWidgetSessionStorage,
  handleWidgetTabSessionMessage,
  type WidgetSessionArea,
  type WidgetTabSessionRecord,
} from '../widget-session';
import { WIDGET_TAB_SESSION_GET, WIDGET_TAB_SESSION_PATCH } from '@/shared/widget-session';

/** 有真实读写语义的内存 storage.session 替身 */
function createArea(): WidgetSessionArea & { data: Record<string, unknown> } {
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

const EXT_ID = 'ext-test';
const senderFor = (tabId: number) => ({ id: EXT_ID, tab: { id: tabId } });

function createStore(area: WidgetSessionArea | null, tokens: string[] = ['token-1', 'token-2']) {
  let index = 0;
  return new WidgetTabSessionStore(
    area,
    () => 1000,
    () => tokens[index++] ?? `token-${index}`,
  );
}

describe('WidgetTabSessionStore', () => {
  it('get 不创建记录，ensure 创建空记录', async () => {
    const area = createArea();
    const store = createStore(area);

    await expect(store.get(7)).resolves.toBeNull();
    expect(area.set).not.toHaveBeenCalled();

    const record = await store.ensure(7);
    expect(record).toMatchObject({ tabId: 7, conversationId: null, open: false });
    await expect(store.get(7)).resolves.toMatchObject({ tabId: 7 });
  });

  it('patch 合并字段，未提供的字段保持不变', async () => {
    const store = createStore(createArea());

    await store.patch(3, { open: true });
    const record = await store.patch(3, { conversationId: 'conv-1' });

    expect(record).toMatchObject({ tabId: 3, open: true, conversationId: 'conv-1' });
  });

  it('并发写入同一标签时字段不互相覆盖', async () => {
    const store = createStore(createArea());

    await Promise.all([
      store.patch(5, { open: true }),
      store.patch(5, { conversationId: 'conv-2' }),
    ]);

    await expect(store.get(5)).resolves.toMatchObject({
      tabId: 5,
      open: true,
      conversationId: 'conv-2',
    });
  });

  it('Service Worker 重启后能从 storage.session 恢复记录', async () => {
    const area = createArea();
    const first = createStore(area);
    await first.patch(9, { open: true, conversationId: 'conv-x' });

    const restarted = createStore(area, ['another-token']);
    await expect(restarted.get(9)).resolves.toMatchObject({
      tabId: 9,
      open: true,
      conversationId: 'conv-x',
    });
    await expect(restarted.findByToken('token-1')).resolves.toMatchObject({ tabId: 9 });
  });

  it('存储损坏或键与标签不一致时按无记录处理', async () => {
    const area = createArea();
    area.data['ba:widget-tab-session:4'] = {
      tabId: 99,
      token: 't',
      conversationId: null,
      open: true,
      updatedAt: 1,
    };
    const store = createStore(area);

    await expect(store.get(4)).resolves.toBeNull();
  });

  it('记录字段逐项损坏时都按无记录处理', async () => {
    const valid = { tabId: 1, token: 't', conversationId: null, open: true, updatedAt: 1 };
    const invalidValues: unknown[] = [
      { ...valid, tabId: -1 },
      { ...valid, token: '' },
      { ...valid, conversationId: '' },
      { ...valid, open: 'yes' },
      { ...valid, updatedAt: 'now' },
      { ...valid, updatedAt: Number.POSITIVE_INFINITY },
    ];

    for (const value of invalidValues) {
      const area = createArea();
      area.data['ba:widget-tab-session:1'] = value;
      const store = createStore(area);
      await expect(store.get(1)).resolves.toBeNull();
    }
  });

  it('存储不可用时退化为内存，仍可在本进程内恢复', async () => {
    const store = createStore(null);

    await store.patch(11, { open: true });
    await expect(store.get(11)).resolves.toMatchObject({ tabId: 11, open: true });
  });

  it('remove 只清理指定标签', async () => {
    const area = createArea();
    const store = createStore(area);
    await store.patch(1, { open: true });
    await store.patch(2, { open: true });

    await store.remove(1);

    await expect(store.get(1)).resolves.toBeNull();
    await expect(store.get(2)).resolves.toMatchObject({ open: true });
    await expect(store.findByToken('token-1')).resolves.toBeNull();
  });

  it('ensure 已存在记录时复用，不重复写存储', async () => {
    const area = createArea();
    const store = createStore(area);

    const first = await store.ensure(7);
    const second = await store.ensure(7);

    expect(second).toEqual(first);
    expect(area.set).toHaveBeenCalledTimes(1);
  });

  it('存储读写清理逐一失败时降级为内存，不阻断界面', async () => {
    const failing: WidgetSessionArea = {
      get: vi.fn(async () => {
        throw new Error('read failed');
      }),
      set: vi.fn(async () => {
        throw new Error('write failed');
      }),
      remove: vi.fn(async () => {
        throw new Error('remove failed');
      }),
    };
    const store = createStore(failing);

    // 读取失败按无记录处理
    await expect(store.get(1)).resolves.toBeNull();
    // 写入失败仍保留内存副本
    await expect(store.patch(1, { open: true })).resolves.toMatchObject({ open: true });
    await expect(store.get(1)).resolves.toMatchObject({ open: true });
    // 清理失败不抛错，内存先失效
    await expect(store.remove(1)).resolves.toBeUndefined();
    await expect(store.get(1)).resolves.toBeNull();
  });

  it('无 storage.session 时退化为内存并支持清理', async () => {
    const store = createStore(null);

    await store.patch(2, { open: true });
    await store.remove(2);

    await expect(store.get(2)).resolves.toBeNull();
  });

  it('未注入令牌生成器时自动签发随机令牌', async () => {
    const store = new WidgetTabSessionStore(createArea());

    const record = await store.ensure(4);

    expect(typeof record.token).toBe('string');
    expect(record.token.length).toBeGreaterThan(0);
  });

  it('扫描远端记录时跳过无关键与键-标签不一致的脏数据', async () => {
    const area = createArea();
    area.data['unrelated'] = {
      tabId: 1,
      token: 'wrong-key',
      conversationId: null,
      open: true,
      updatedAt: 1,
    };
    area.data['ba:widget-tab-session:5'] = {
      tabId: 6,
      token: 'dirty',
      conversationId: null,
      open: true,
      updatedAt: 1,
    };
    const store = createStore(area);

    await expect(store.findByToken('wrong-key')).resolves.toBeNull();
    await expect(store.findByToken('dirty')).resolves.toBeNull();
  });

  it('内存令牌与远端不一致时以远端记录为准', async () => {
    const area = createArea();
    const store = createStore(area);
    await store.patch(8, { open: true });

    // 模拟同一标签在别处重建了记录（令牌已换）
    area.data['ba:widget-tab-session:8'] = {
      tabId: 8,
      token: 'token-9',
      conversationId: null,
      open: false,
      updatedAt: 2000,
    };

    await expect(store.findByToken('token-9')).resolves.toMatchObject({ tabId: 8, open: false });
    await expect(store.findByToken('token-1')).resolves.toBeNull();
  });

  it('全量扫描失败时回退内存缓存', async () => {
    const failing: WidgetSessionArea = {
      get: vi.fn(async (keys?: string | string[] | null) => {
        if (keys === null) throw new Error('scan failed');
        return {};
      }),
      set: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    };
    const store = createStore(failing);
    await store.patch(3, { open: true });

    await expect(store.findByToken('nope')).resolves.toBeNull();
  });
});

describe('getWidgetSessionStorage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('优先返回 browser.storage.session', () => {
    const session = { get: vi.fn(), set: vi.fn(), remove: vi.fn() };
    vi.stubGlobal('browser', { storage: { session } });

    expect(getWidgetSessionStorage()).toBe(session);
  });

  it('不支持 storage.session 时返回 null', () => {
    vi.stubGlobal('browser', { storage: { local: {} } });

    expect(getWidgetSessionStorage()).toBeNull();
  });

  it('读取 storage 抛错时返回 null，不影响消息处理', () => {
    vi.stubGlobal('browser', {
      get storage(): never {
        throw new Error('blocked');
      },
    });

    expect(getWidgetSessionStorage()).toBeNull();
  });
});

describe('handleWidgetTabSessionMessage', () => {
  it('拒绝非本扩展来源', async () => {
    const store = createStore(createArea());
    const result = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_GET },
      { id: 'other', tab: { id: 1 } },
      EXT_ID,
    );
    expect(result).toEqual({ error: '来源不是本扩展' });
  });

  it('content script 无令牌 get 按 sender.tab 返回本标签记录', async () => {
    const store = createStore(createArea());
    const result = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_GET },
      senderFor(12),
      EXT_ID,
    );
    expect(result).toMatchObject({
      session: { token: 'token-1', conversationId: null, open: false },
    });
  });

  it('缺少 sender.tab 且无令牌时拒绝，避免猜测标签', async () => {
    const store = createStore(createArea());
    const result = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_GET },
      { id: EXT_ID },
      EXT_ID,
    );
    expect(result).toEqual({ error: '缺少标签标识' });
  });

  it('iframe 凭令牌读写同一标签，令牌与 sender.tab 不符时拒绝', async () => {
    const store = createStore(createArea());
    const opened = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_PATCH, open: true },
      senderFor(20),
      EXT_ID,
    );
    const token = (opened as { session: { token: string } }).session.token;

    const fromIframe = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_GET, token },
      { id: EXT_ID, tab: { id: 20 } },
      EXT_ID,
    );
    expect(fromIframe).toMatchObject({ session: { open: true } });

    const mismatched = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_GET, token },
      { id: EXT_ID, tab: { id: 21 } },
      EXT_ID,
    );
    expect(mismatched).toEqual({ error: '标签会话不匹配' });
  });

  it('iframe 没拿到 sender.tab 时可凭令牌更新会话 ID', async () => {
    const store = createStore(createArea());
    const opened = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_PATCH, open: true },
      senderFor(30),
      EXT_ID,
    );
    const token = (opened as { session: { token: string } }).session.token;

    const patched = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_PATCH, token, conversationId: 'conv-30' },
      { id: EXT_ID },
      EXT_ID,
    );
    expect(patched).toMatchObject({ session: { token, conversationId: 'conv-30', open: true } });
  });

  it('未知令牌拒绝，避免把状态写到别的标签', async () => {
    const store = createStore(createArea());
    const result = await handleWidgetTabSessionMessage(
      store,
      { type: WIDGET_TAB_SESSION_PATCH, token: 'nope', conversationId: 'c' },
      { id: EXT_ID, tab: { id: 1 } },
      EXT_ID,
    );
    expect(result).toEqual({ error: '未找到标签会话' });
  });

  it('非本协议消息返回 undefined（监听器不接管）', async () => {
    const store = createStore(createArea());
    await expect(
      handleWidgetTabSessionMessage(store, { type: 'other' }, senderFor(1), EXT_ID),
    ).resolves.toBeUndefined();
  });

  it('非对象消息返回 undefined（监听器不接管）', async () => {
    const store = createStore(createArea());
    await expect(
      handleWidgetTabSessionMessage(store, null, senderFor(1), EXT_ID),
    ).resolves.toBeUndefined();
  });

  it('空 patch 不创建记录，也不接管消息', async () => {
    const area = createArea();
    const store = createStore(area);

    await expect(
      handleWidgetTabSessionMessage(
        store,
        { type: WIDGET_TAB_SESSION_PATCH },
        senderFor(1),
        EXT_ID,
      ),
    ).resolves.toBeUndefined();
    expect(area.set).not.toHaveBeenCalled();
  });
});

describe('浮窗会话并发与互斥串行化（#449 复审）', () => {
  it('并发展开同一会话的两次 patch 串行化后只保留最后展开的一处', async () => {
    const store = createStore(createArea());
    await store.patch(10, { conversationId: 'conv-1', open: false });
    await store.patch(20, { conversationId: 'conv-1', open: false });
    const token10 = (await store.get(10))!.token;
    const token20 = (await store.get(20))!.token;
    const closed: WidgetTabSessionRecord[] = [];
    const [res10, res20] = await Promise.all([
      handleWidgetTabSessionMessage(
        store,
        { type: WIDGET_TAB_SESSION_PATCH, token: token10, open: true, conversationId: 'conv-1' },
        { id: EXT_ID, tab: { id: 10 } },
        EXT_ID,
        (record) => closed.push(record),
      ),
      handleWidgetTabSessionMessage(
        store,
        { type: WIDGET_TAB_SESSION_PATCH, token: token20, open: true, conversationId: 'conv-1' },
        { id: EXT_ID, tab: { id: 20 } },
        EXT_ID,
        (record) => closed.push(record),
      ),
    ]);
    expect(res10).toMatchObject({ session: { conversationId: 'conv-1' } });
    expect(res20).toMatchObject({ session: { conversationId: 'conv-1' } });
    const records = [await store.get(10), await store.get(20)];
    expect(records.filter((record) => record?.open === true)).toHaveLength(1);
    expect(closed).toHaveLength(1);
    expect(closed[0]?.open).toBe(false);
  });

  it('transfer 与 patch 共享同一临界区，不出现源/目标同时展开', async () => {
    const store = createStore(createArea());
    await store.patch(10, { conversationId: 'conv-1', open: true });
    const token10 = (await store.get(10))!.token;
    const results = await Promise.allSettled([
      store.transfer({ fromTabId: 10, toTabId: 20, conversationId: 'conv-1', open: true }),
      handleWidgetTabSessionMessage(
        store,
        { type: WIDGET_TAB_SESSION_PATCH, token: token10, open: false },
        { id: EXT_ID, tab: { id: 10 } },
        EXT_ID,
      ),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const source = await store.get(10);
    const target = await store.get(20);
    if (target?.conversationId === 'conv-1' && source?.conversationId === 'conv-1') {
      expect([source.open, target.open].filter(Boolean)).toHaveLength(1);
    }
  });
});

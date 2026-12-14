import { describe, expect, it, vi } from 'vitest';
import {
  WidgetTabSessionStore,
  handleWidgetTabSessionMessage,
  type WidgetSessionArea,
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
});

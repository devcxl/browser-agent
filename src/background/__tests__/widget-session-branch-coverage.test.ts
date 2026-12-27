import { describe, expect, it, vi } from 'vitest';
import { WidgetTabSessionStore, type WidgetSessionArea } from '../widget-session';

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

describe('WidgetTabSessionStore 分支补齐', () => {
  it('remove 未知标签时仍清理存储且不抛错', async () => {
    const area = createArea();
    const store = new WidgetTabSessionStore(
      area,
      () => 1000,
      () => 'tok-1',
    );
    await expect(store.remove(99)).resolves.toBeUndefined();
    expect(area.remove).toHaveBeenCalledWith('ba:widget-tab-session:99');
  });

  it('remove 存储清理失败不抛错', async () => {
    const area = createArea();
    area.remove = vi.fn(async () => {
      throw new Error('remove failed');
    });
    const store = new WidgetTabSessionStore(
      area,
      () => 1000,
      () => 'tok-1',
    );
    await store.patch(1, { open: true });
    await expect(store.remove(1)).resolves.toBeUndefined();
    await expect(store.get(1)).resolves.toMatchObject({ tabId: 1 });
  });
});

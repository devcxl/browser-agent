import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { ToolResult } from '@/shared/types';
import {
  createPageReadManyTool,
  normalizeReadManyTabIds,
  PAGE_READ_MANY_LIMITS,
  type PageReadManyItem,
} from '../page-read-many';

interface TabInfo {
  title?: string;
  url?: string;
}

function mockRpc(tabs: Record<number, TabInfo>): IJsonRpcClient {
  return {
    request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method !== 'tabs.get') throw new Error(`unexpected method: ${method}`);
      const tabId = params?.tabId as number;
      const info = tabs[tabId];
      if (!info) throw new Error('No tab with id');
      return { id: tabId, ...info };
    }),
  } as unknown as IJsonRpcClient;
}

function contentExecuteFn(textFor: (tabId: number) => string = (id) => `content-${id}`) {
  return vi.fn(async (params: Record<string, unknown>): Promise<ToolResult> => ({
    success: true,
    data: { title: `page-${params.tabId}`, textContent: textFor(params.tabId as number) },
  }));
}

function itemsOf(result: ToolResult): PageReadManyItem[] {
  return result.data as PageReadManyItem[];
}

/** 截断标记之前的正文字符数（预算只约束正文）。 */
function bodyLength(content: string): number {
  const markerIndex = content.indexOf('\n…[已截断');
  return markerIndex >= 0 ? markerIndex : content.length;
}

describe('page_read_many 工具元数据', () => {
  it('声明高风险管理工具所需的全部字段', () => {
    const tool = createPageReadManyTool(contentExecuteFn(), mockRpc({}));

    expect(tool.name).toBe('page_read_many');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('high');
    expect(tool.sideEffect).toBe('none');
    expect(tool.siteScoped).toBe(true);
    expect(tool.confirmationRequired).toBe(true);
    expect(tool.resultSensitivity).toBe('sensitive');
    expect(tool.requireContentScript).toBe(true);
    expect(tool.maxResultChars).toBeGreaterThanOrEqual(8_000);
    expect(tool.schema.required).toEqual(['tabIds']);
    expect(tool.schema.properties.mode?.enum).toEqual(['content', 'markdown', 'metadata']);
  });

  it('描述中说明 multi-tab 上限与预算', () => {
    const tool = createPageReadManyTool(contentExecuteFn(), mockRpc({}));
    expect(tool.description).toContain('1–5');
    expect(tool.description).toContain('8000');
    expect(tool.description).toContain('2000');
    expect(tool.description).toContain('metadata');
  });
});

describe('page_read_many 参数归一化', () => {
  it('去重并保留输入顺序，丢弃非整数/负数', () => {
    expect(normalizeReadManyTabIds([3, 1, 3, 2, 1])).toEqual([3, 1, 2]);
    expect(normalizeReadManyTabIds([1, 1.5, -2, '3', null, 0])).toEqual([1, 0]);
    expect(normalizeReadManyTabIds('1,2')).toEqual([]);
    expect(normalizeReadManyTabIds(undefined)).toEqual([]);
  });

  it('空列表 / 非数组 / 去重后超过 5 个都拒绝执行', async () => {
    const tool = createPageReadManyTool(contentExecuteFn(), mockRpc({}));

    for (const tabIds of [[], 'nope', [1, 2, 3, 4, 5, 6]]) {
      const result = await tool.execute({ tabIds });
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
    }

    const allInvalid = await tool.execute({ tabIds: [1.5, 'x'] });
    expect(allInvalid.success).toBe(false);
  });

  it('不支持的 mode 直接返回结构化失败', async () => {
    const tool = createPageReadManyTool(contentExecuteFn(), mockRpc({}));
    const result = await tool.execute({ tabIds: [1], mode: 'html' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('html');
  });

  it('缺省 mode 使用 content', async () => {
    const executeFn = contentExecuteFn();
    const tool = createPageReadManyTool(executeFn, mockRpc({ 1: { url: 'https://a.test/' } }));
    await tool.execute({ tabIds: [1] });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 1,
      method: 'page.getContent',
      params: {},
    });
  });
});

describe('page_read_many 读取与来源', () => {
  it('去重后逐标签读取，返回带来源的数组', async () => {
    const executeFn = contentExecuteFn();
    const rpc = mockRpc({
      1: { title: 'Tab One', url: 'https://one.test/a' },
      2: { title: 'Tab Two', url: 'https://two.test/b' },
    });
    const tool = createPageReadManyTool(executeFn, rpc);

    const result = await tool.execute({ tabIds: [1, 1, 2] });

    expect(result.success).toBe(true);
    const items = itemsOf(result);
    expect(items.map((item) => item.tabId)).toEqual([1, 2]);
    expect(items[0]).toMatchObject({
      ok: true,
      title: 'Tab One',
      url: 'https://one.test/a',
      content: 'content-1',
      source: { tabId: 1, title: 'Tab One', url: 'https://one.test/a' },
    });
    expect(typeof items[0]!.source.fetchedAt).toBe('number');
    expect(executeFn).toHaveBeenCalledTimes(2);
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 1,
      method: 'page.getContent',
      params: {},
    });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 2,
      method: 'page.getContent',
      params: {},
    });
  });

  it('markdown / metadata 使用各自的提取方法并按字符串返回正文', async () => {
    const executeFn = vi.fn(async (params: Record<string, unknown>): Promise<ToolResult> => ({
      success: true,
      data:
        params.method === 'page.getMarkdown'
          ? '# Head'
          : { title: 'Meta', url: 'https://meta.test/', description: 'desc' },
    }));
    const rpc = mockRpc({
      1: { title: 'Meta', url: 'https://meta.test/' },
      2: { title: 'Meta', url: 'https://meta.test/' },
    });
    const tool = createPageReadManyTool(executeFn, rpc);

    const markdown = await tool.execute({ tabIds: [1], mode: 'markdown' });
    expect(itemsOf(markdown)[0]!.content).toBe('# Head');
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 1,
      method: 'page.getMarkdown',
      params: {},
    });

    const metadata = await tool.execute({ tabIds: [2], mode: 'metadata' });
    expect(itemsOf(metadata)[0]!.content).toContain('"description":"desc"');
  });

  it('缺少 rpc 时仍可读取，来源 URL 回退到页面元数据或空串', async () => {
    const executeFn = vi.fn(async (): Promise<ToolResult> => ({
      success: true,
      data: { title: 'Only title', url: 'https://fallback.test/' },
    }));
    const tool = createPageReadManyTool(executeFn);

    const result = await tool.execute({ tabIds: [7], mode: 'metadata' });
    const item = itemsOf(result)[0]!;
    expect(item.title).toBe('Only title');
    expect(item.url).toBe('https://fallback.test/');
    expect(item.source.url).toBe('https://fallback.test/');
  });

  it('content 模式缺少 textContent 时回退为 JSON，空提取结果为空串', async () => {
    const objectExec = vi.fn(async (): Promise<ToolResult> => ({
      success: true,
      data: { title: 'Only title' },
    }));
    const objectResult = await createPageReadManyTool(objectExec, mockRpc({})).execute({
      tabIds: [1],
      mode: 'content',
    });
    expect(itemsOf(objectResult)[0]!.content).toContain('"title":"Only title"');
    expect(itemsOf(objectResult)[0]!.title).toBe('Only title');

    const emptyDataExec = vi.fn(async (): Promise<ToolResult> => ({
      success: true,
      data: undefined,
    }));
    const emptyData = await createPageReadManyTool(emptyDataExec).execute({
      tabIds: [1],
      mode: 'content',
    });
    expect(itemsOf(emptyData)[0]).toMatchObject({ content: '', title: '', url: '' });
  });

  it('字符串/非对象提取结果按原样转换正文', async () => {
    const stringExec = vi.fn(async (): Promise<ToolResult> => ({
      success: true,
      data: 'plain text',
    }));
    const stringResult = await createPageReadManyTool(stringExec, mockRpc({})).execute({
      tabIds: [1],
      mode: 'markdown',
    });
    expect(itemsOf(stringResult)[0]!.content).toBe('plain text');

    const numberExec = vi.fn(async (): Promise<ToolResult> => ({ success: true, data: 42 }));
    const numberResult = await createPageReadManyTool(numberExec, mockRpc({})).execute({
      tabIds: [1],
      mode: 'markdown',
    });
    expect(itemsOf(numberResult)[0]!.content).toBe('42');

    const emptyExec = vi.fn(async (): Promise<ToolResult> => ({ success: true, data: null }));
    const emptyResult = await createPageReadManyTool(emptyExec, mockRpc({})).execute({
      tabIds: [1],
      mode: 'markdown',
    });
    expect(itemsOf(emptyResult)[0]!.content).toBe('');
  });
});

describe('page_read_many 预算与截断', () => {
  it('单标签正文超过 2000 字符时截断并标注原始长度', async () => {
    const executeFn = contentExecuteFn(() => 'x'.repeat(2_500));
    const tool = createPageReadManyTool(executeFn, mockRpc({ 1: { url: 'https://a.test/' } }));

    const result = await tool.execute({ tabIds: [1] });
    const item = itemsOf(result)[0]!;

    expect(item.truncated).toBe(true);
    expect(item.originalLength).toBe(2_500);
    expect(item.content).toContain('已截断');
    expect(item.content).toContain('原始长度 2500');
    expect(bodyLength(item.content)).toBeLessThanOrEqual(PAGE_READ_MANY_LIMITS.contentPerTabChars);
  });

  it('总正文预算 8000 字符：后续标签按剩余配额截断', async () => {
    const executeFn = contentExecuteFn(() => 'y'.repeat(2_500));
    const rpc = mockRpc({
      1: { url: 'https://a.test/' },
      2: { url: 'https://b.test/' },
      3: { url: 'https://c.test/' },
      4: { url: 'https://d.test/' },
      5: { url: 'https://e.test/' },
    });
    const tool = createPageReadManyTool(executeFn, rpc);

    const result = await tool.execute({ tabIds: [1, 2, 3, 4, 5] });
    const items = itemsOf(result);
    const totalBody = items.reduce((sum, item) => sum + bodyLength(item.content), 0);

    expect(totalBody).toBeLessThanOrEqual(PAGE_READ_MANY_LIMITS.contentTotalChars);
    // 前 4 个标签各 2000，最后 1 个配额为 0，只剩截断标记。
    expect(bodyLength(items[4]!.content)).toBe(0);
    expect(items.every((item) => item.truncated === true)).toBe(true);
  });

  it('metadata 模式使用独立上限', async () => {
    const executeFn = vi.fn(async (): Promise<ToolResult> => ({
      success: true,
      data: { title: 'T', description: 'd'.repeat(3_000) },
    }));
    const rpc = mockRpc({
      1: { title: 'T1', url: 'https://a.test/' },
      2: { title: 'T2', url: 'https://b.test/' },
      3: { title: 'T3', url: 'https://c.test/' },
      4: { title: 'T4', url: 'https://d.test/' },
    });
    const tool = createPageReadManyTool(executeFn, rpc);

    const result = await tool.execute({ tabIds: [1, 2, 3, 4], mode: 'metadata' });
    const items = itemsOf(result);
    const totalBody = items.reduce((sum, item) => sum + bodyLength(item.content), 0);

    expect(totalBody).toBeLessThanOrEqual(PAGE_READ_MANY_LIMITS.metadataTotalChars);
    for (const item of items) {
      expect(bodyLength(item.content)).toBeLessThanOrEqual(
        PAGE_READ_MANY_LIMITS.metadataPerTabChars,
      );
    }
  });
});

describe('page_read_many 部分失败', () => {
  it('单个标签抛错只影响该项，其余标签仍返回', async () => {
    const executeFn = vi.fn(async (params: Record<string, unknown>): Promise<ToolResult> => {
      if (params.tabId === 2) throw new Error('script unreachable');
      return { success: true, data: { textContent: 'ok' } };
    });
    const rpc = mockRpc({
      1: { title: 'One', url: 'https://one.test/' },
      2: { title: 'Two', url: 'https://two.test/' },
    });
    const tool = createPageReadManyTool(executeFn, rpc);

    const result = await tool.execute({ tabIds: [1, 2] });
    const items = itemsOf(result);

    expect(result.success).toBe(true);
    expect(items[0]!.ok).toBe(true);
    expect(items[1]).toMatchObject({ ok: false, tabId: 2, error: 'script unreachable' });
    expect(items[1]!.source.url).toBe('https://two.test/');
  });

  it('工具返回 success:false 时转成该项失败', async () => {
    const executeFn = vi.fn(async (params: Record<string, unknown>): Promise<ToolResult> => {
      if (params.tabId === 2) return { success: false, error: '页面脚本不可达' };
      return { success: true, data: { textContent: 'ok' } };
    });
    const rpc = mockRpc({ 1: { url: 'https://a.test/' }, 2: { url: 'https://b.test/' } });
    const tool = createPageReadManyTool(executeFn, rpc);

    const result = await tool.execute({ tabIds: [1, 2] });
    const item = itemsOf(result)[1]!;
    expect(result.success).toBe(true);
    expect(item.ok).toBe(false);
    expect(item.error).toBe('页面脚本不可达');
  });

  it('非 Error 抛出与缺少 error 的失败结果都能转成该项失败', async () => {
    const executeFn = vi.fn(async (params: Record<string, unknown>): Promise<ToolResult> => {
      if (params.tabId === 1) throw 'string failure';
      if (params.tabId === 2) return { success: false };
      return { success: true, data: { textContent: 'ok' } };
    });
    const rpc = mockRpc({ 1: { url: 'https://one.test/' }, 2: { url: 'https://two.test/' } });
    const tool = createPageReadManyTool(executeFn, rpc);

    const result = await tool.execute({ tabIds: [1, 2, 3] });
    const items = itemsOf(result);

    expect(items[0]).toMatchObject({ ok: false, error: '页面脚本不可达' });
    expect(items[1]).toMatchObject({ ok: false, error: '读取失败' });
    expect(items[2]!.ok).toBe(true);
  });

  it('executeFn 返回 undefined 时按失败处理', async () => {
    const executeFn = vi.fn(async (params: Record<string, unknown>) =>
      params.tabId === 1
        ? undefined
        : ({ success: true, data: { textContent: 'ok' } } as ToolResult),
    );
    const rpc = mockRpc({ 1: { url: 'https://one.test/' }, 2: { url: 'https://two.test/' } });
    const tool = createPageReadManyTool(executeFn as never, rpc);

    const result = await tool.execute({ tabIds: [1, 2] });
    expect(itemsOf(result)[0]).toMatchObject({ ok: false, error: '读取失败' });
    expect(itemsOf(result)[1]!.ok).toBe(true);
  });

  it('全部失败时整体失败且不返回页面数据', async () => {
    const executeFn = vi.fn(async (): Promise<ToolResult> => ({ success: false, error: 'boom' }));
    const tool = createPageReadManyTool(executeFn, mockRpc({}));

    const result = await tool.execute({ tabIds: [1, 2] });
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.error).toContain('均读取失败');
  });
});

describe('page_read_many preflight', () => {
  it('列出全部目标标签及其标题/URL', async () => {
    const rpc = mockRpc({
      1: { title: 'One', url: 'https://one.test/' },
      2: { title: 'Two', url: 'https://two.test/' },
    });
    const tool = createPageReadManyTool(contentExecuteFn(), rpc);

    const preflight = await tool.preflight!({ tabIds: [1, 1, 2], mode: 'markdown' });

    expect(preflight.affectedObjects).toHaveLength(2);
    expect(preflight.affectedObjects[0]).toMatchObject({
      type: 'page',
      id: '1',
      title: 'One',
      url: 'https://one.test/',
    });
    expect(preflight.affectedObjects[1]!.reason).toContain('markdown');
    expect(preflight.warnings.some((warning) => warning.includes('敏感'))).toBe(true);
  });

  it('超过 5 个目标时给出数量警告，单个查询失败仍列出 id', async () => {
    const rpc = mockRpc({ 1: { title: 'One', url: 'https://one.test/' } });
    const tool = createPageReadManyTool(contentExecuteFn(), rpc);

    const preflight = await tool.preflight!({ tabIds: [1, 2, 3, 4, 5, 6] });
    expect(preflight.warnings.some((warning) => warning.includes('最多'))).toBe(true);
    expect(preflight.affectedObjects).toHaveLength(5);
    expect(preflight.affectedObjects[1]).toMatchObject({ type: 'page', id: '2' });
  });

  it('没有 rpc 时仍列出目标 id', async () => {
    const tool = createPageReadManyTool(contentExecuteFn());
    const preflight = await tool.preflight!({ tabIds: [3] });
    expect(preflight.affectedObjects).toEqual([expect.objectContaining({ type: 'page', id: '3' })]);
  });
});

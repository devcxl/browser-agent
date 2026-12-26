import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { JevSettings, TabClassificationSettings } from '@/shared/types/storage';
import {
  DEFAULT_TAB_CLASSIFICATION_SETTINGS,
  TAB_CLASSIFICATION_COLORS,
  defaultTabClassificationSettings,
} from '@/shared/tab-classification-settings';
import {
  JEV_MODEL,
  JevApiError,
  type JevClassification,
  type JevNoulQuestion,
} from '@/agent/jev-api-client';
import {
  createTabClassifyTool,
  TAB_CLASSIFY_TOOL_NAME,
  type TabClassifyToolOptions,
} from '../tab-classify';

interface RpcTab {
  id: number;
  windowId?: number;
  title?: string;
  url?: string;
  pinned?: boolean;
  groupId?: number;
}

function createRpc() {
  const request = vi.fn();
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
  return { rpc, request };
}

function setupRpc(tabs: RpcTab[], options: { lastFocusedWindowId?: number } = {}) {
  const { rpc, request } = createRpc();
  request.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'windows.getLastFocused') {
      return { id: options.lastFocusedWindowId ?? 100 };
    }
    if (method === 'tabs.query') {
      const queryInfo = (params?.queryInfo ?? {}) as { windowId?: number };
      if (typeof queryInfo.windowId === 'number') {
        return tabs.filter((tab) => tab.windowId === queryInfo.windowId);
      }
      return tabs;
    }
    throw new Error(`unexpected RPC ${method}`);
  });
  return { rpc, request };
}

function enabledJev(overrides: Partial<JevSettings> = {}): JevSettings {
  return { enabled: true, apiKey: 'ts-secret', ...overrides };
}

function makeJev(
  probabilities: (state: string) => Record<string, number> | Promise<Record<string, number>>,
) {
  return {
    classifyWithQuestions: vi.fn(
      async (state: string, _questions: Record<string, JevNoulQuestion>) => ({
        model: JEV_MODEL,
        probabilities: await probabilities(state),
      }),
    ),
  };
}

function probabilitiesFor(
  scores: Record<string, number>,
  categories: string[] = DEFAULT_TAB_CLASSIFICATION_SETTINGS.candidateCategories.map((c) => c.name),
): Record<string, number> {
  return Object.fromEntries(categories.map((name) => [name, scores[name] ?? 0.01]));
}

function titleOf(state: string): string {
  return (JSON.parse(state) as { title: string }).title;
}

function makeTool(
  rpc: IJsonRpcClient,
  jev: ReturnType<typeof makeJev>,
  overrides: Partial<TabClassifyToolOptions> = {},
) {
  return createTabClassifyTool(rpc, {
    jevClient: jev,
    getJevSettings: vi.fn().mockResolvedValue(enabledJev()),
    getTabClassificationSettings: vi.fn().mockResolvedValue(defaultTabClassificationSettings()),
    ...overrides,
  });
}

const SAMPLE_TABS: RpcTab[] = [
  {
    id: 1,
    windowId: 7,
    title: '周报文档',
    url: 'https://docs.example.com/work/weekly?token=secret#frag',
    pinned: false,
    groupId: -1,
  },
  {
    id: 2,
    windowId: 7,
    title: '算法题',
    url: 'https://study.example.org/problem/42',
    pinned: false,
    groupId: -1,
  },
];

describe('tab_classify 工具契约', () => {
  it('声明只读、低风险、tabGroups 类别、敏感结果与参数 schema', () => {
    const { rpc } = setupRpc([]);
    const tool = makeTool(
      rpc,
      makeJev(() => ({})),
    );

    expect(tool).toMatchObject({
      name: TAB_CLASSIFY_TOOL_NAME,
      category: 'tabGroups',
      riskLevel: 'low',
      sideEffect: 'none',
      siteScoped: false,
      confirmationRequired: false,
      resultSensitivity: 'sensitive',
      requireBackground: true,
    });
    expect(tool.schema.properties).toHaveProperty('windowId');
    expect(tool.schema.properties).toHaveProperty('tabIds');
    expect(tool.schema.properties).toHaveProperty('categories');
    expect(tool.schema.required).toBeUndefined();
  });
});

describe('tab_classify 参数校验', () => {
  it('windowId 与 tabIds 同时提供返回参数错误', async () => {
    const { rpc, request } = setupRpc(SAMPLE_TABS);
    const jev = makeJev(() => ({}));
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7, tabIds: [1] });

    expect(result).toMatchObject({ success: false });
    expect(result.error).toContain('不能同时提供');
    expect(request).not.toHaveBeenCalled();
    expect(jev.classifyWithQuestions).not.toHaveBeenCalled();
  });

  it.each([
    ['非数组', { categories: '工作' }],
    ['空数组', { categories: [] }],
    ['含非字符串', { categories: ['工作', 1] }],
    ['含空字符串', { categories: ['工作', '   '] }],
    ['超过 30 个', { categories: Array.from({ length: 31 }, (_, i) => `类${i}`) }],
  ])('categories %s 返回参数错误', async (_label, params) => {
    const { rpc } = setupRpc(SAMPLE_TABS);
    const tool = makeTool(
      rpc,
      makeJev(() => ({})),
    );

    const result = await tool.execute(params);

    expect(result).toMatchObject({ success: false });
    expect(result.error).toMatch(/categories/);
  });

  it('tabIds 为空或含非法值返回参数错误', async () => {
    const { rpc } = setupRpc(SAMPLE_TABS);
    const tool = makeTool(
      rpc,
      makeJev(() => ({})),
    );

    expect(await tool.execute({ tabIds: [] })).toMatchObject({ success: false });
    expect(await tool.execute({ tabIds: ['1'] })).toMatchObject({ success: false });
  });
});

describe('tab_classify 范围与跳过', () => {
  it('默认使用最近聚焦窗口并只发送 hostname + 标题', async () => {
    const { rpc, request } = setupRpc(SAMPLE_TABS, { lastFocusedWindowId: 7 });
    const jev = makeJev((state) => {
      const title = titleOf(state);
      return title === '周报文档'
        ? probabilitiesFor({ 工作: 0.92 })
        : probabilitiesFor({ 学习: 0.91 });
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({});

    expect(request).toHaveBeenCalledWith('windows.getLastFocused', {});
    expect(request).toHaveBeenCalledWith('tabs.query', { queryInfo: { windowId: 7 } });
    expect(result.success).toBe(true);
    const plan = result.data as {
      windowId: number;
      categories: string[];
      groups: Array<{
        category: string;
        color: string;
        tabIds: number[];
        tabs: Array<{ id: number; title: string; hostname: string }>;
      }>;
      unclassified: unknown[];
      failed: unknown[];
      skipped: { pinned: number; grouped: number };
      sentFields: string[];
    };
    expect(plan.windowId).toBe(7);
    expect(plan.categories).toEqual(
      DEFAULT_TAB_CLASSIFICATION_SETTINGS.candidateCategories.map((c) => c.name),
    );
    expect(plan.sentFields).toEqual(['hostname', 'title']);
    expect(plan.skipped).toEqual({ pinned: 0, grouped: 0 });
    expect(plan.failed).toEqual([]);
    expect(plan.unclassified).toEqual([]);
    expect(plan.groups).toEqual([
      {
        category: '工作',
        color: 'blue',
        tabIds: [1],
        tabs: [{ id: 1, title: '周报文档', hostname: 'docs.example.com' }],
      },
      {
        category: '学习',
        color: 'cyan',
        tabIds: [2],
        tabs: [{ id: 2, title: '算法题', hostname: 'study.example.org' }],
      },
    ]);

    // 每标签页一次请求；state 仅含 hostname + title，不含 path/query/fragment
    expect(jev.classifyWithQuestions).toHaveBeenCalledTimes(2);
    for (const [state, questions] of jev.classifyWithQuestions.mock.calls) {
      const parsed = JSON.parse(state) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(['hostname', 'title']);
      expect(state).not.toContain('secret');
      expect(state).not.toContain('/work/');
      expect(state).not.toContain('#frag');
      expect(Object.keys(questions)).toEqual(plan.categories);
    }
  });

  it('windowId 限定范围且不查询最近聚焦窗口', async () => {
    const tabs: RpcTab[] = [
      { id: 1, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
      { id: 2, windowId: 8, title: 'B', url: 'https://b.com', groupId: -1 },
    ];
    const { rpc, request } = setupRpc(tabs);
    const tool = makeTool(
      rpc,
      makeJev(() => probabilitiesFor({ 工作: 0.9 })),
    );

    const result = await tool.execute({ windowId: 8 });

    expect(request).not.toHaveBeenCalledWith('windows.getLastFocused', {});
    expect(request).toHaveBeenCalledWith('tabs.query', { queryInfo: { windowId: 8 } });
    expect(result.data).toMatchObject({ windowId: 8 });
    expect((result.data as { groups: Array<{ tabIds: number[] }> }).groups[0]!.tabIds).toEqual([2]);
  });

  it('tabIds 只取指定标签页，不存在的 ID 计入 skipped.missing', async () => {
    const tabs: RpcTab[] = [
      { id: 1, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
      { id: 2, windowId: 7, title: 'B', url: 'https://b.com', groupId: -1 },
      { id: 3, windowId: 7, title: 'C', url: 'https://c.com', groupId: -1 },
    ];
    const { rpc, request } = setupRpc(tabs);
    const jev = makeJev(() => probabilitiesFor({ 学习: 0.9 }));
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ tabIds: [3, 999, 3] });

    expect(request).toHaveBeenCalledWith('tabs.query', { queryInfo: {} });
    expect(jev.classifyWithQuestions).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      windowId: 7,
      skipped: { pinned: 0, grouped: 0, missing: 1 },
    });
    expect((result.data as { groups: Array<{ tabIds: number[] }> }).groups[0]!.tabIds).toEqual([3]);
  });

  it('排除 pinned 与已分组标签页并计入 skipped，不发送给 Jev', async () => {
    const tabs: RpcTab[] = [
      { id: 1, windowId: 7, title: '固定', url: 'https://pinned.com', pinned: true, groupId: -1 },
      {
        id: 2,
        windowId: 7,
        title: '已分组',
        url: 'https://grouped.com',
        pinned: false,
        groupId: 5,
      },
      { id: 3, windowId: 7, title: '可分类', url: 'https://ok.com', pinned: false, groupId: -1 },
    ];
    const { rpc } = setupRpc(tabs);
    const jev = makeJev((state) =>
      titleOf(state) === '可分类' ? probabilitiesFor({ 开发: 0.95 }) : probabilitiesFor({}),
    );
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(jev.classifyWithQuestions).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      skipped: { pinned: 1, grouped: 1 },
    });
    expect((result.data as { groups: Array<{ category: string }> }).groups[0]!.category).toBe(
      '开发',
    );
  });

  it('没有可分类标签页时返回成功提示且不调用 Jev', async () => {
    const tabs: RpcTab[] = [
      { id: 1, windowId: 7, title: '固定', url: 'https://pinned.com', pinned: true, groupId: -1 },
      {
        id: 2,
        windowId: 7,
        title: '已分组',
        url: 'https://grouped.com',
        pinned: false,
        groupId: 3,
      },
    ];
    const { rpc } = setupRpc(tabs);
    const jev = makeJev(() => probabilitiesFor({ 工作: 0.9 }));
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(result).toMatchObject({
      success: true,
      data: {
        message: '没有可分类的标签页',
        skipped: { pinned: 1, grouped: 1 },
      },
    });
    expect(jev.classifyWithQuestions).not.toHaveBeenCalled();
  });

  it('无法确定最近聚焦窗口时返回结构化错误', async () => {
    const { rpc, request } = createRpc();
    request.mockImplementation(async (method: string) => {
      if (method === 'windows.getLastFocused') return {};
      throw new Error(`unexpected RPC ${method}`);
    });
    const jev = makeJev(() => probabilitiesFor({}));
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({});

    expect(result).toMatchObject({ success: false, error: '无法确定最近聚焦窗口' });
    expect(jev.classifyWithQuestions).not.toHaveBeenCalled();
  });

  it('读取标签页失败时返回结构化错误', async () => {
    const { rpc, request } = createRpc();
    request.mockImplementation(async (method: string) => {
      if (method === 'windows.getLastFocused') return { id: 7 };
      if (method === 'tabs.query') throw new Error('rpc down');
      throw new Error(`unexpected RPC ${method}`);
    });
    const jev = makeJev(() => probabilitiesFor({}));
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(result).toMatchObject({ success: false, error: '读取标签页失败：rpc down' });
    expect(jev.classifyWithQuestions).not.toHaveBeenCalled();
  });

  it('tabIds 标签页缺少 windowId 时窗口记为 -1', async () => {
    const tabs: RpcTab[] = [
      { id: 5, title: '无窗口', url: 'https://a.example.com', pinned: false, groupId: -1 },
    ];
    const { rpc } = setupRpc(tabs);
    const jev = makeJev(() => probabilitiesFor({ 开发: 0.9 }));
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ tabIds: [5] });

    expect(result.success).toBe(true);
    expect((result.data as { windowId: number }).windowId).toBe(-1);
  });
});

describe('tab_classify 判定与失败语义', () => {
  it('阈值 0.8：取最高且 ≥ 0.8，并列按候选类别顺序，低于归入未分类', async () => {
    const tabs: RpcTab[] = [
      { id: 1, windowId: 7, title: 'boundary', url: 'https://a.com', groupId: -1 },
      { id: 2, windowId: 7, title: 'tie', url: 'https://b.com', groupId: -1 },
      { id: 3, windowId: 7, title: 'higher', url: 'https://c.com', groupId: -1 },
      { id: 4, windowId: 7, title: 'low', url: 'https://d.com', groupId: -1 },
    ];
    const { rpc } = setupRpc(tabs);
    const jev = makeJev((state) => {
      const title = titleOf(state);
      if (title === 'boundary') return probabilitiesFor({ 工作: 0.8, 学习: 0.2 });
      if (title === 'tie') return probabilitiesFor({ 工作: 0.9, 学习: 0.9 });
      if (title === 'higher') return probabilitiesFor({ 工作: 0.85, 学习: 0.95 });
      return probabilitiesFor({ 工作: 0.79 });
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    const plan = result.data as {
      groups: Array<{ category: string; tabIds: number[] }>;
      unclassified: Array<{ id: number; reason: string }>;
    };
    expect(plan.groups).toEqual([
      expect.objectContaining({ category: '工作', tabIds: [1, 2] }),
      expect.objectContaining({ category: '学习', tabIds: [3] }),
    ]);
    expect(plan.unclassified).toEqual([
      { id: 4, title: 'low', hostname: 'd.com', reason: 'low-confidence' },
    ]);
  });

  it('categories 临时覆盖：校验去重、匹配设置同名颜色、否则按色板循环', async () => {
    const tabs: RpcTab[] = [
      { id: 1, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
      { id: 2, windowId: 7, title: 'B', url: 'https://b.com', groupId: -1 },
    ];
    const { rpc } = setupRpc(tabs);
    const jev = makeJev((state) => {
      const title = titleOf(state);
      return title === 'A' ? { 工作: 0.9, 自定义: 0.01 } : { 工作: 0.01, 自定义: 0.9 };
    });
    const settings: TabClassificationSettings = defaultTabClassificationSettings();
    const tool = makeTool(rpc, jev, {
      getTabClassificationSettings: vi.fn().mockResolvedValue(settings),
    });

    const result = await tool.execute({ windowId: 7, categories: [' 工作 ', '自定义', '工作'] });

    const plan = result.data as {
      categories: string[];
      groups: Array<{ category: string; color: string }>;
    };
    expect(plan.categories).toEqual(['工作', '自定义']);
    expect(jev.classifyWithQuestions.mock.calls[0]![1]).toEqual(
      expect.objectContaining({
        工作: expect.objectContaining({ type: 'noul' }),
        自定义: expect.objectContaining({ type: 'noul' }),
      }),
    );
    expect(plan.groups).toEqual([
      expect.objectContaining({ category: '工作', color: 'blue' }),
      expect.objectContaining({
        category: '自定义',
        color: TAB_CLASSIFICATION_COLORS[1],
      }),
    ]);
  });

  it('部分失败时仍返回方案并标注失败项', async () => {
    const { rpc } = setupRpc(SAMPLE_TABS);
    const jev = makeJev((state) => {
      if (titleOf(state) === '周报文档') return probabilitiesFor({ 工作: 0.9 });
      throw new JevApiError('http', 500);
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(result.success).toBe(true);
    const plan = result.data as {
      groups: Array<{ tabIds: number[] }>;
      failed: Array<{ id: number; title: string; hostname: string; reason: string }>;
    };
    expect(plan.groups[0]!.tabIds).toEqual([1]);
    expect(plan.failed).toEqual([
      { id: 2, title: '算法题', hostname: 'study.example.org', reason: 'http' },
    ]);
  });

  it('全部失败返回结构化失败且不降级', async () => {
    const { rpc } = setupRpc(SAMPLE_TABS);
    const jev = makeJev(() => {
      throw new JevApiError('network');
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(result).toMatchObject({
      success: false,
      reason: 'all-failed',
      data: {
        failed: [
          { id: 1, reason: 'network' },
          { id: 2, reason: 'network' },
        ],
      },
    });
  });

  it('Jev 关闭或无 API key 返回配置失败且不读取标签页', async () => {
    const { rpc, request } = setupRpc(SAMPLE_TABS);
    const jev = makeJev(() => probabilitiesFor({ 工作: 0.9 }));
    for (const settings of [enabledJev({ enabled: false }), enabledJev({ apiKey: '   ' })]) {
      const tool = makeTool(rpc, jev, {
        getJevSettings: vi.fn().mockResolvedValue(settings),
      });
      const result = await tool.execute({ windowId: 7 });
      expect(result).toMatchObject({ success: false, reason: 'configuration' });
    }
    expect(request).not.toHaveBeenCalled();
    expect(jev.classifyWithQuestions).not.toHaveBeenCalled();
  });

  it('取消信号生效：不再发起请求并按取消失败返回', async () => {
    const { rpc } = setupRpc(SAMPLE_TABS);
    const jev = makeJev(() => probabilitiesFor({ 工作: 0.9 }));
    const controller = new AbortController();
    controller.abort();
    const tool = makeTool(rpc, jev, { getAbortSignal: () => controller.signal });

    const result = await tool.execute({ windowId: 7 });

    expect(jev.classifyWithQuestions).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      success: false,
      reason: 'cancelled',
      data: {
        failed: [
          { id: 1, reason: 'cancelled' },
          { id: 2, reason: 'cancelled' },
        ],
      },
    });
  });

  it('并发受控在 4–8 区间（默认 6）且每个标签页一次请求', async () => {
    const tabs: RpcTab[] = Array.from({ length: 8 }, (_, i) => ({
      id: i + 1,
      windowId: 7,
      title: `tab-${i + 1}`,
      url: `https://t${i + 1}.com`,
      groupId: -1,
    }));
    const { rpc } = setupRpc(tabs);
    let inFlight = 0;
    let maxInFlight = 0;
    const pending: Array<() => void> = [];
    const jev = {
      classifyWithQuestions: vi.fn(
        () =>
          new Promise<JevClassification>((resolve) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            pending.push(() => {
              inFlight -= 1;
              resolve({ model: JEV_MODEL, probabilities: probabilitiesFor({ 工作: 0.9 }) });
            });
          }),
      ),
    };
    const tool = createTabClassifyTool(rpc, {
      jevClient: jev,
      getJevSettings: vi.fn().mockResolvedValue(enabledJev()),
      getTabClassificationSettings: vi.fn().mockResolvedValue(defaultTabClassificationSettings()),
    });

    const promise = tool.execute({ windowId: 7 });
    await vi.waitFor(() => expect(jev.classifyWithQuestions).toHaveBeenCalledTimes(6));
    expect(maxInFlight).toBe(6);
    expect(inFlight).toBe(6);

    for (let guard = 0; guard < 20; guard += 1) {
      const batch = pending.splice(0);
      for (const resolve of batch) resolve();
      await Promise.resolve();
      await Promise.resolve();
      if (jev.classifyWithQuestions.mock.calls.length === 8 && pending.length === 0) break;
    }

    const result = await promise;
    expect(jev.classifyWithQuestions).toHaveBeenCalledTimes(8);
    expect(maxInFlight).toBeLessThanOrEqual(8);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(result.success).toBe(true);
  });
});

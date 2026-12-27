import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import type { JevSettings, TabClassificationSettings } from '@/shared/types/storage';
import { ConfigStore } from '@/shared/storage';
import { defaultTabClassificationSettings } from '@/shared/tab-classification-settings';
import { JEV_MODEL, type JevNoulQuestion } from '@/agent/jev-api-client';
import { createTabClassifyTool, type TabClassifyToolOptions } from '../tab-classify';

interface RpcTab {
  id?: number;
  windowId?: number;
  title?: string;
  url?: string;
  pinned?: boolean;
  groupId?: number;
  [key: string]: unknown;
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

function probabilitiesFor(scores: Record<string, number>): Record<string, number> {
  const categories = defaultTabClassificationSettings().candidateCategories.map((c) => c.name);
  return Object.fromEntries(categories.map((name) => [name, scores[name] ?? 0.01]));
}

function titleOf(state: string): string {
  return (JSON.parse(state) as { title?: string }).title ?? '';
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

describe('tab_classify 分支覆盖', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    ConfigStore.resetInstance();
  });

  it('windowId 非数字或非有限值时返回参数错误', async () => {
    const { rpc } = setupRpc([]);
    const tool = makeTool(
      rpc,
      makeJev(() => ({})),
    );

    for (const windowId of ['7', Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = await tool.execute({ windowId });
      expect(result).toMatchObject({ success: false, error: 'windowId 必须是数字' });
    }
  });

  it('未注入配置读取函数时从 ConfigStore 读取 Jev 与分类设置', async () => {
    const storedSettings: TabClassificationSettings = {
      candidateCategories: [{ name: '工作', color: 'blue' }],
    };
    vi.stubGlobal('browser', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            if (key === 'jevSettings') return { jevSettings: enabledJev() };
            if (key === 'tabClassificationSettings') {
              return { tabClassificationSettings: storedSettings };
            }
            return {};
          }),
        },
      },
    });
    ConfigStore.resetInstance();
    const { rpc } = setupRpc([
      { id: 1, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
    ]);
    const jev = makeJev(() => ({ 工作: 0.9 }));
    const tool = createTabClassifyTool(rpc, { jevClient: jev });

    const result = await tool.execute({ windowId: 7 });

    expect(result.success).toBe(true);
    expect((result.data as { categories: string[] }).categories).toEqual(['工作']);
  });

  it('未注入 jevClient 时使用默认 JevApiClient 构造工具', async () => {
    const { rpc } = setupRpc([]);
    const tool = createTabClassifyTool(rpc, {
      getJevSettings: vi.fn().mockResolvedValue(enabledJev({ enabled: false })),
      getTabClassificationSettings: vi.fn().mockResolvedValue(defaultTabClassificationSettings()),
    });

    expect(await tool.execute({ windowId: 7 })).toMatchObject({
      success: false,
      reason: 'configuration',
    });
  });

  it('读取 Jev 配置失败时区分 Error 与非 Error 消息', async () => {
    const { rpc } = setupRpc([]);
    const errorTool = makeTool(
      rpc,
      makeJev(() => ({})),
      {
        getJevSettings: vi.fn().mockRejectedValue(new Error('storage down')),
      },
    );
    expect(await errorTool.execute({})).toMatchObject({
      success: false,
      error: '读取 Jev 配置失败：storage down',
      reason: 'configuration',
    });

    const nonErrorTool = makeTool(
      rpc,
      makeJev(() => ({})),
      {
        getJevSettings: vi.fn().mockRejectedValue('bad config'),
      },
    );
    expect(await nonErrorTool.execute({})).toMatchObject({
      success: false,
      error: '读取 Jev 配置失败：Unknown error',
      reason: 'configuration',
    });
  });

  it('读取候选类别失败时区分 Error 与非 Error 消息', async () => {
    const { rpc } = setupRpc([]);
    const errorTool = makeTool(
      rpc,
      makeJev(() => ({})),
      {
        getTabClassificationSettings: vi.fn().mockRejectedValue(new Error('bad settings')),
      },
    );
    expect(await errorTool.execute({})).toMatchObject({
      success: false,
      error: '读取候选类别失败：bad settings',
    });

    const nonErrorTool = makeTool(
      rpc,
      makeJev(() => ({})),
      {
        getTabClassificationSettings: vi.fn().mockRejectedValue(42),
      },
    );
    expect(await nonErrorTool.execute({})).toMatchObject({
      success: false,
      error: '读取候选类别失败：Unknown error',
    });
  });

  it('非 JevApiError 的失败对象按 reason 字段归一化', async () => {
    const { rpc } = setupRpc([
      { id: 1, windowId: 7, title: 'valid', url: 'https://a.com', groupId: -1 },
      { id: 2, windowId: 7, title: 'invalid', url: 'https://b.com', groupId: -1 },
      { id: 3, windowId: 7, title: 'primitive', url: 'https://c.com', groupId: -1 },
      { id: 4, windowId: 7, title: 'nullish', url: 'https://d.com', groupId: -1 },
    ]);
    const jev = makeJev((state) => {
      const title = titleOf(state);
      if (title === 'valid') return probabilitiesFor({ 工作: 0.9 });
      if (title === 'invalid') throw { reason: 'not-a-reason' };
      if (title === 'primitive') throw 'boom';
      throw null;
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(result.success).toBe(true);
    const plan = result.data as { failed: Array<{ id: number; reason: string }> };
    expect(plan.failed).toEqual([
      { id: 2, title: 'invalid', hostname: 'b.com', reason: 'network' },
      { id: 3, title: 'primitive', hostname: 'c.com', reason: 'network' },
      { id: 4, title: 'nullish', hostname: 'd.com', reason: 'network' },
    ]);
  });

  it('普通对象携带合法 reason 时保留该失败原因', async () => {
    const { rpc } = setupRpc([
      { id: 1, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
    ]);
    const jev = makeJev(() => {
      throw { reason: 'cancelled' };
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    expect(result).toMatchObject({
      success: false,
      reason: 'cancelled',
      data: { failed: [{ id: 1, reason: 'cancelled' }] },
    });
  });

  it('pickCategory 跳过非数字、NaN、Infinity 与缺失概率', async () => {
    const { rpc } = setupRpc([
      { id: 1, windowId: 7, title: 'nan', url: 'https://a.com', groupId: -1 },
      { id: 2, windowId: 7, title: 'missing', url: 'https://b.com', groupId: -1 },
      { id: 3, windowId: 7, title: 'inf', url: 'https://c.com', groupId: -1 },
    ]);
    const jev = makeJev((state): Record<string, number> => {
      const title = titleOf(state);
      if (title === 'nan') return { 工作: Number.NaN, 学习: 0.9 };
      if (title === 'missing') return { 工作: 'bad' as unknown as number };
      return { 工作: Number.POSITIVE_INFINITY, 学习: 0.85 };
    });
    const tool = makeTool(rpc, jev);

    const result = await tool.execute({ windowId: 7 });

    const plan = result.data as {
      groups: Array<{ category: string; tabIds: number[] }>;
      unclassified: Array<{ id: number; reason: string }>;
    };
    expect(plan.groups).toEqual([expect.objectContaining({ category: '学习', tabIds: [1, 3] })]);
    expect(plan.unclassified).toEqual([
      { id: 2, title: 'missing', hostname: 'b.com', reason: 'low-confidence' },
    ]);
  });

  it('tabIds 模式下 tabs.query 返回空值或无 id 标签页时安全处理', async () => {
    const { rpc, request } = createRpc();
    request.mockResolvedValueOnce(null);
    const jev = makeJev(() => ({}));
    const tool = makeTool(rpc, jev);

    const nullResult = await tool.execute({ tabIds: [1] });
    expect(nullResult).toMatchObject({
      success: true,
      data: { message: '没有可分类的标签页', skipped: { missing: 1 } },
    });

    request.mockResolvedValueOnce([
      { id: 1, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
      { title: 'no id', url: 'https://b.com' },
    ]);
    const withMissingId = await tool.execute({ tabIds: [1] });
    expect(withMissingId.success).toBe(true);
  });

  it('窗口模式下 tabs.query 返回空值、无 id 标签页或缺失 url/title 时安全降级', async () => {
    const { rpc, request } = createRpc();
    request.mockResolvedValueOnce(null);
    const jev = makeJev(() => ({ 工作: 0.9 }));
    const tool = makeTool(rpc, jev);

    const nullResult = await tool.execute({ windowId: 7 });
    expect(nullResult).toMatchObject({
      success: true,
      data: { message: '没有可分类的标签页' },
    });

    request.mockResolvedValueOnce([
      { title: 'no id', url: 'https://no-id.com' },
      { id: 2, windowId: 7, title: 'A', url: 'https://a.com', groupId: -1 },
      { id: 3, windowId: 7, url: 'not a valid url', groupId: -1 },
      { id: 4, windowId: 7, title: 'no url', groupId: -1 },
    ]);
    const degraded = await tool.execute({ windowId: 7 });

    expect(degraded.success).toBe(true);
    const plan = degraded.data as {
      groups: Array<{
        category: string;
        tabs: Array<{ id: number; title: string; hostname: string }>;
      }>;
    };
    const tabs = plan.groups[0]!.tabs;
    expect(tabs).toEqual([
      { id: 2, title: 'A', hostname: 'a.com' },
      { id: 3, title: '', hostname: '' },
      { id: 4, title: 'no url', hostname: '' },
    ]);
  });

  it('读取标签页抛出非 Error 时返回 Unknown error', async () => {
    const { rpc, request } = createRpc();
    request.mockRejectedValue('rpc exploded');
    const tool = makeTool(
      rpc,
      makeJev(() => ({})),
    );

    const result = await tool.execute({ windowId: 7 });

    expect(result).toMatchObject({
      success: false,
      error: '读取标签页失败：Unknown error',
    });
  });
});

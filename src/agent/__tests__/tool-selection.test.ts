import { describe, it, expect, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { GuardrailContext } from '@/shared/types/guardrail';
import type { ToolClassifier } from '../tool-classifier';
import { DISCOVERY_TOOL_NAME, ToolSelector } from '../tool-selection';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';

const MODEL = {} as LanguageModel;

function makeTool(
  name: string,
  category: ToolDefinition['category'],
  overrides: Partial<ToolDefinition> = {},
): ToolDefinition {
  return {
    name,
    description: name,
    schema: { type: 'object', properties: {} },
    category,
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(),
    ...overrides,
  };
}

const DEFAULT_TOOLS: ToolDefinition[] = [
  makeTool('tab_search', 'tabs'),
  makeTool('window_list', 'windows'),
  makeTool('group_list', 'tabGroups'),
  makeTool('page_read', 'page'),
  makeTool('bookmark_search', 'bookmarks'),
  makeTool('management_list', 'management'),
  makeTool('privacy_clear', 'privacy', { expertOnly: true }),
  makeTool('skill', 'system'),
  makeTool('skill_run', 'system', {
    riskLevel: 'high',
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
  }),
];

function makeRegistry(tools: ToolDefinition[]): IToolRegistry {
  const map = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    getAllTools: vi.fn().mockReturnValue(tools),
    getTool: vi.fn().mockImplementation((name: string) => map.get(name)),
    register: vi.fn(),
    registerAll: vi.fn(),
    getToolsByCategory: vi.fn().mockReturnValue([]),
    unregisterCategory: vi.fn(),
    get size() {
      return tools.length;
    },
  };
}

function makeContext(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    providerId: 'test-provider',
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    ...overrides,
  };
}

function setup(
  options: {
    categories?: string[];
    tools?: ToolDefinition[];
    context?: Partial<GuardrailContext>;
  } = {},
) {
  const tools = options.tools ?? DEFAULT_TOOLS;
  const context = makeContext(options.context);
  const classify = vi.fn().mockResolvedValue(options.categories ?? ['tabs']);
  const selector = new ToolSelector({
    registry: makeRegistry(tools),
    classifier: { classify } as unknown as ToolClassifier,
    getGuardrailContext: () => context,
    getJevSettings: () => ({ enabled: false, apiKey: '' }),
    getAbortSignal: () => undefined,
  });
  return { selector, context, classify };
}

describe('ToolSelector', () => {
  it('第 0 步分类后包含核心类别、命中类别与常驻元工具', async () => {
    const { selector, classify } = setup({ categories: ['tabs'] });

    const result = await selector.classifyAndFilter(
      [{ role: 'user', content: '整理标签页' }],
      0,
      MODEL,
    );

    expect(classify).toHaveBeenCalledTimes(1);
    expect(result.activeTools).toEqual(
      expect.arrayContaining([
        'tab_search',
        'window_list',
        'group_list',
        'page_read',
        'skill',
        'skill_run',
        DISCOVERY_TOOL_NAME,
      ]),
    );
    expect(result.activeTools).not.toContain('bookmark_search');
  });

  it('核心工具 skill_run 不随类别过滤被移除，且只读模式保留', async () => {
    const { selector } = setup({
      categories: ['bookmarks'],
      context: { readOnlyMode: true },
    });

    const names = selector.getBaseTools().map((tool) => tool.name);
    expect(names).toContain('skill_run');

    const result = await selector.classifyAndFilter(
      [{ role: 'user', content: '整理书签' }],
      0,
      MODEL,
    );
    expect(result.activeTools).toContain('skill_run');
    expect(result.activeTools).not.toContain('management_list');
  });

  it('后续步骤继承同一子集，不重复分类', async () => {
    const { selector, classify } = setup({ categories: ['tabs'] });

    const first = await selector.classifyAndFilter(
      [{ role: 'user', content: '整理标签页' }],
      0,
      MODEL,
    );
    const second = await selector.classifyAndFilter([], 1, MODEL);

    expect(second.activeTools).toEqual(first.activeTools);
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('按需请求的类别合并到后续步骤', async () => {
    const { selector } = setup();
    await selector.classifyAndFilter([{ role: 'user', content: '整理标签页' }], 0, MODEL);

    const result = selector.requestCategories(['bookmarks']);
    const next = await selector.classifyAndFilter([], 1, MODEL);

    expect(result.data.accepted).toEqual(['bookmarks']);
    expect(result.data.addedTools).toEqual(['bookmark_search']);
    expect(result.data.rejected).toEqual([]);
    expect(next.activeTools).toContain('bookmark_search');
  });

  it('未授予权限的类别被拒绝并不扩大候选集', async () => {
    const { selector } = setup();
    await selector.classifyAndFilter([{ role: 'user', content: '整理标签页' }], 0, MODEL);

    const result = selector.requestCategories(['management']);
    const next = await selector.classifyAndFilter([], 1, MODEL);

    expect(result.data.accepted).toEqual([]);
    expect(result.data.rejected).toEqual([
      { category: 'management', reason: expect.stringContaining('缺少权限') },
    ]);
    expect(next.activeTools).not.toContain('management_list');
  });

  it('已授予权限的类别可以按需追加', async () => {
    const { selector, context } = setup();
    context.grantedPermissions = ['management'];
    await selector.classifyAndFilter([{ role: 'user', content: '整理标签页' }], 0, MODEL);

    const result = selector.requestCategories(['management']);

    expect(result.data.accepted).toEqual(['management']);
    expect(result.data.addedTools).toEqual(['management_list']);
  });

  it('未知类别返回原因', async () => {
    const { selector } = setup();
    await selector.classifyAndFilter([{ role: 'user', content: '整理标签页' }], 0, MODEL);

    const result = selector.requestCategories(['not-a-category']);

    expect(result.data.accepted).toEqual([]);
    expect(result.data.rejected).toEqual([{ category: 'not-a-category', reason: '未知类别' }]);
  });

  it('Expert 类别在未开启 Expert Mode 时被拒绝，开启后可追加', async () => {
    const { selector, context } = setup();
    await selector.classifyAndFilter([{ role: 'user', content: '整理标签页' }], 0, MODEL);

    const blocked = selector.requestCategories(['privacy']);
    expect(blocked.data.rejected).toEqual([{ category: 'privacy', reason: '需要 Expert Mode' }]);

    context.expertModeEnabled = true;
    const allowed = selector.requestCategories(['privacy']);
    expect(allowed.data.accepted).toEqual(['privacy']);
    expect(allowed.data.addedTools).toEqual(['privacy_clear']);
  });

  it('重复请求幂等，不重复添加工具', async () => {
    const { selector } = setup();
    await selector.classifyAndFilter([{ role: 'user', content: '整理标签页' }], 0, MODEL);

    await selector.requestCategories(['bookmarks']);
    const again = selector.requestCategories(['bookmarks']);

    expect(again.data.accepted).toEqual(['bookmarks']);
    expect(again.data.addedTools).toEqual([]);
  });

  it('分类为空时降级到可用工具，并保留常驻元工具', async () => {
    const { selector } = setup({ categories: [] });

    const result = await selector.classifyAndFilter(
      [{ role: 'user', content: '未知任务' }],
      0,
      MODEL,
    );

    expect(result.activeTools).toEqual(
      expect.arrayContaining([
        'tab_search',
        'bookmark_search',
        'skill',
        'skill_run',
        DISCOVERY_TOOL_NAME,
        TASK_PROPOSE_PLAN_TOOL_NAME,
      ]),
    );
    expect(result.activeTools).not.toContain('management_list');
    expect(result.activeTools).not.toContain('privacy_clear');
  });

  it('getBaseTools 同时按权限与 Expert 过滤', () => {
    const { selector, context } = setup();

    let names = selector.getBaseTools().map((tool) => tool.name);
    expect(names).not.toContain('management_list');
    expect(names).not.toContain('privacy_clear');

    context.grantedPermissions = ['management'];
    context.expertModeEnabled = true;
    names = selector.getBaseTools().map((tool) => tool.name);
    expect(names).toContain('management_list');
    expect(names).toContain('privacy_clear');
  });

  it('只读模式只暴露 sideEffect=none 的工具', async () => {
    const tools = [
      makeTool('tab_search', 'tabs'),
      makeTool('tab_close', 'tabs', { sideEffect: 'write' }),
      makeTool('page_read', 'page'),
      makeTool('page_click', 'page', { sideEffect: 'write' }),
      makeTool('skill', 'system'),
    ];
    const { selector } = setup({ tools, context: { readOnlyMode: true } });

    const names = selector.getBaseTools().map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['tab_search', 'page_read', 'skill']));
    expect(names).not.toContain('tab_close');
    expect(names).not.toContain('page_click');

    const result = await selector.classifyAndFilter(
      [{ role: 'user', content: '关闭标签页' }],
      0,
      MODEL,
    );
    expect(result.activeTools).not.toContain('tab_close');
    expect(result.activeTools).not.toContain('page_click');
  });

  it('只读模式下按需发现只合并 none 工具，并拒绝纯变更类别', () => {
    const tools = [
      makeTool('tab_search', 'tabs'),
      makeTool('tab_close', 'tabs', { sideEffect: 'write' }),
      makeTool('bookmark_add', 'bookmarks', { sideEffect: 'write' }),
      makeTool('bookmark_remove', 'bookmarks', { sideEffect: 'destructive' }),
    ];
    const { selector } = setup({ tools, context: { readOnlyMode: true } });

    const result = selector.requestCategories(['tabs', 'bookmarks']);

    expect(result.data.accepted).toContain('tabs');
    expect(result.data.rejected).toContainEqual({
      category: 'bookmarks',
      reason: '只读模式不授予变更类工具',
    });
    expect(result.data.addedTools).not.toContain('tab_close');
    expect(result.data.addedTools).not.toContain('bookmark_add');
  });
});

describe('ToolSelector YOLO 模式', () => {
  it('暴露无权限与 Expert 工具，但只读模式仍过滤变更类工具', () => {
    const tools = [
      makeTool('tab_search', 'tabs'),
      makeTool('tab_close', 'tabs', { sideEffect: 'write' }),
      makeTool('management_list', 'management'),
      makeTool('privacy_clear', 'privacy', { expertOnly: true }),
    ];
    const yolo = setup({ tools, context: { yoloMode: true } });
    const names = yolo.selector.getBaseTools().map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(['tab_search', 'tab_close', 'management_list', 'privacy_clear']),
    );

    const readonly = setup({
      tools,
      context: { yoloMode: true, readOnlyMode: true },
    });
    const readonlyNames = readonly.selector.getBaseTools().map((tool) => tool.name);
    expect(readonlyNames).toContain('management_list');
    expect(readonlyNames).not.toContain('tab_close');
  });
});

import { describe, it, expect, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { GuardrailContext } from '@/shared/types/guardrail';
import type { ToolClassifier } from '../tool-classifier';
import { DISCOVERY_TOOL_NAME, ToolSelector } from '../tool-selection';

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
    tools?: ToolDefinition[];
    context?: Partial<GuardrailContext>;
    classify?: ToolClassifier['classify'];
  } = {},
) {
  const tools = options.tools ?? [
    makeTool('tab_search', 'tabs'),
    makeTool('bookmark_search', 'bookmarks'),
    makeTool('skill', 'system'),
  ];
  const context = makeContext(options.context);
  const classify = options.classify ?? vi.fn().mockResolvedValue(['tabs']);
  const selector = new ToolSelector({
    registry: makeRegistry(tools),
    classifier: { classify } as unknown as ToolClassifier,
    getGuardrailContext: () => context,
    getJevSettings: () => ({ enabled: false, apiKey: '' }),
    getAbortSignal: () => undefined,
  });
  return { selector, context, classify };
}

describe('ToolSelector 分支覆盖', () => {
  it('分类器抛出非 Error 值时降级到可用工具', async () => {
    const classify = vi.fn().mockRejectedValue('string failure');
    const { selector } = setup({ classify: classify as unknown as ToolClassifier['classify'] });

    const result = await selector.classifyAndFilter(
      [{ role: 'user', content: '整理标签页' }],
      0,
      MODEL,
    );

    expect(result.activeTools).toContain('tab_search');
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('getBaseTools 对已批准计划按 readOnly 标志过滤', () => {
    const tools = [
      makeTool('tab_search', 'tabs'),
      makeTool('tab_close', 'tabs', { sideEffect: 'write' }),
    ];
    const planBase = {
      id: 'p',
      goal: 'g',
      sites: [],
      allowedTools: [],
      steps: [],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };

    const readonly = setup({
      tools,
      context: { approvedPlan: { ...planBase, readOnly: true } },
    });
    expect(readonly.selector.getBaseTools().map((t) => t.name)).toEqual(['tab_search']);

    const writable = setup({
      tools,
      context: { approvedPlan: { ...planBase, readOnly: false } },
    });
    expect(writable.selector.getBaseTools().map((t) => t.name)).toEqual([
      'tab_search',
      'tab_close',
    ]);
  });

  it('requestCategories 非数组入参视为空列表', () => {
    const { selector } = setup();
    const result = selector.requestCategories('tabs' as unknown as string[]);
    expect(result.data.accepted).toEqual([]);
    expect(result.data.rejected).toEqual([]);
  });

  it('requestCategories 忽略重复请求的类别', () => {
    const { selector } = setup();
    const result = selector.requestCategories(['tabs', 'tabs']);
    expect(result.data.accepted).toEqual(['tabs']);
    expect(result.data.rejected).toEqual([]);
  });

  it('requestCategories 合法但注册表无工具时拒绝为没有可用工具', () => {
    const { selector } = setup();
    const result = selector.requestCategories(['history']);
    expect(result.data.rejected).toEqual([{ category: 'history', reason: '没有可用工具' }]);
  });

  it('只读与 Expert 过滤后无匹配工具且无缺失权限时拒绝为没有可用工具', () => {
    const tools = [
      makeTool('expert_read', 'tabs', { expertOnly: true, sideEffect: 'none' }),
      makeTool('tab_close', 'tabs', { sideEffect: 'write' }),
    ];
    const { selector } = setup({ tools, context: { readOnlyMode: true } });

    const result = selector.requestCategories(['tabs']);
    expect(result.data.accepted).toEqual([]);
    expect(result.data.rejected).toEqual([{ category: 'tabs', reason: '没有可用工具' }]);
  });

  it('注册表中已包含常驻元工具时不重复追加', async () => {
    const tools = [makeTool('tab_search', 'tabs'), makeTool(DISCOVERY_TOOL_NAME, 'tabs')];
    const { selector } = setup({ tools });

    const result = await selector.classifyAndFilter(
      [{ role: 'user', content: '整理标签页' }],
      0,
      MODEL,
    );

    expect(result.activeTools?.filter((name) => name === DISCOVERY_TOOL_NAME)).toHaveLength(1);
  });
});

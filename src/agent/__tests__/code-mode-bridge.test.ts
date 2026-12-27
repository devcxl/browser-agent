import { describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../tool-executor';
import type { GuardrailContext, IGuardrail } from '@/shared/types/guardrail';
import type { SiteContext } from '@/shared/site';
import type { IToolRegistry, ToolDefinition } from '@/shared/types/tool';
import { DuplicateCallGuard } from '../duplicate-call-guard';

function makeTool(
  overrides: Partial<ToolDefinition> & Pick<ToolDefinition, 'name'>,
): ToolDefinition {
  return {
    description: overrides.name,
    schema: {
      type: 'object',
      properties: { tabId: { type: 'number' }, query: { type: 'string' } },
    },
    category: 'tabs',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(async () => ({ success: true, data: { ok: 1 } })),
    ...overrides,
  };
}

function setup(
  options: {
    tools?: ToolDefinition[];
    guardrailCheck?: (
      name: string,
      params: Record<string, unknown>,
      ctx: GuardrailContext,
    ) => unknown;
    context?: Partial<GuardrailContext>;
    verifyRunTool?: (
      tool: ToolDefinition,
      params: Record<string, unknown>,
    ) => Promise<{ valid: boolean; reason?: string }>;
    verifyPageToolTargets?: (
      tool: ToolDefinition,
      params: Record<string, unknown>,
    ) => Promise<{ valid: boolean; reason?: string }>;
    resolveSite?: (
      tool: ToolDefinition,
      params: Record<string, unknown>,
    ) => SiteContext | undefined;
    resolveSites?: (
      tool: ToolDefinition,
      params: Record<string, unknown>,
    ) => Array<SiteContext | undefined> | undefined;
  } = {},
) {
  const tools = options.tools ?? [makeTool({ name: 'tab_search' })];
  const registry: IToolRegistry = {
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: () => tools,
    getTool: (name: string) => tools.find((tool) => tool.name === name),
    getToolsByCategory: (category: ToolDefinition['category']) =>
      tools.filter((tool) => tool.category === category),
    unregisterCategory: vi.fn(),
    clear: vi.fn(),
    size: tools.length,
  } as unknown as IToolRegistry;

  let context: GuardrailContext = {
    providerId: 'p',
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    readOnlyMode: false,
    suspiciousContentSeen: false,
    approvedPlan: null,
    handoverCancelled: false,
    runReadOnly: false,
    ...options.context,
  };
  const guardrail: IGuardrail = {
    check: vi.fn(async (name, params, ctx) =>
      options.guardrailCheck
        ? options.guardrailCheck(name, params, ctx)
        : {
            allowed: true,
            riskLevel: 'low',
            requiresPreflight: false,
            reason: '允许执行',
            dataSensitivity: 'low',
          },
    ),
    filterResultForRemote: vi.fn((_tool, result) => result),
  } as unknown as IGuardrail;

  const onPlanRequired = vi.fn();
  const executor = new ToolExecutor({
    registry,
    guardrail,
    getGuardrailContext: () => context,
    duplicateGuard: new DuplicateCallGuard(),
    getBoundTabId: () => 42,
    verifyRunTool: options.verifyRunTool,
    verifyPageToolTargets: options.verifyPageToolTargets,
    resolveSite: options.resolveSite,
    resolveSites: options.resolveSites,
    onPlanRequired,
  });
  return {
    executor,
    guardrail,
    onPlanRequired,
    setContext: (patch: Partial<GuardrailContext>) => {
      context = { ...context, ...patch };
    },
    tools,
  };
}

describe('ToolExecutor.executeCodeModeTool（只读桥接）', () => {
  it('允许只读工具并返回 data', async () => {
    const search = makeTool({ name: 'tab_search' });
    const { executor } = setup({ tools: [search] });
    const result = await executor.executeCodeModeTool('tab_search', { query: 'x' });
    expect(result).toEqual({ ok: true, result: { ok: 1 } });
    expect(search.execute).toHaveBeenCalledWith({ query: 'x' });
  });

  it('拒绝不存在、系统类、写工具、code_run 与 skill_run', async () => {
    const { executor } = setup({
      tools: [
        makeTool({ name: 'tab_close', sideEffect: 'write' }),
        makeTool({ name: 'skill_run', category: 'system', sideEffect: 'none' }),
        makeTool({ name: 'code_run', category: 'system', sideEffect: 'none' }),
      ],
    });
    for (const name of ['missing', 'tab_close', 'skill_run', 'code_run']) {
      expect(await executor.executeCodeModeTool(name, {})).toMatchObject({
        ok: false,
        code: 'unavailable-tool',
      });
    }
  });

  it('参数不是对象时返回 invalid-params', async () => {
    const { executor } = setup();
    for (const args of [null, [], 'x', 1]) {
      expect(await executor.executeCodeModeTool('tab_search', args)).toMatchObject({
        ok: false,
        code: 'invalid-params',
      });
    }
  });

  it('页面工具缺省 tabId 时注入运行绑定标签页', async () => {
    const pageTool = makeTool({ name: 'page_snapshot', category: 'page' });
    const { executor } = setup({ tools: [pageTool] });
    await executor.executeCodeModeTool('page_snapshot', {});
    expect(pageTool.execute).toHaveBeenCalledWith({ tabId: 42 });
  });

  it('运行级校验与页面目标核验失败时拒绝执行', async () => {
    const search = makeTool({ name: 'tab_search' });
    const { executor } = setup({
      tools: [search],
      verifyRunTool: async () => ({ valid: false, reason: '页面已改道' }),
    });
    expect(await executor.executeCodeModeTool('tab_search', {})).toEqual({
      ok: false,
      code: 'denied',
      error: '页面已改道',
    });
    expect(search.execute).not.toHaveBeenCalled();

    const pageTool = makeTool({ name: 'page_snapshot', category: 'page' });
    const second = setup({
      tools: [pageTool],
      verifyPageToolTargets: async () => ({ valid: false, reason: '目标关闭' }),
    });
    expect(await second.executor.executeCodeModeTool('page_snapshot', {})).toMatchObject({
      ok: false,
      code: 'denied',
      error: expect.stringContaining('目标关闭'),
    });
    expect(pageTool.execute).not.toHaveBeenCalled();
  });

  it('Guardrail 拒绝时返回 denied 并记录计划失败', async () => {
    const search = makeTool({ name: 'tab_search' });
    const { executor, onPlanRequired } = setup({
      tools: [search],
      guardrailCheck: () => ({
        allowed: false,
        riskLevel: 'low',
        requiresPreflight: false,
        requiresPlan: true,
        reason: '需要计划',
        dataSensitivity: 'low',
      }),
    });
    expect(await executor.executeCodeModeTool('tab_search', {})).toEqual({
      ok: false,
      code: 'denied',
      error: '需要计划',
    });
    expect(onPlanRequired).toHaveBeenCalled();
    expect(search.execute).not.toHaveBeenCalled();
  });

  it('Guardrail 抛错时返回 denied', async () => {
    const { executor } = setup({
      guardrailCheck: () => {
        throw new Error('guardrail down');
      },
    });
    expect(await executor.executeCodeModeTool('tab_search', {})).toEqual({
      ok: false,
      code: 'denied',
      error: 'guardrail down',
    });
  });

  it('站点询问、需确认、需 preflight 或高风险只读工具返回 requires-manual-call', async () => {
    const cases = [
      {
        name: 'site ask',
        check: {
          allowed: true,
          riskLevel: 'low',
          requiresPreflight: false,
          reason: 'ask',
          dataSensitivity: 'low',
          sitePolicy: { key: 'a.test', axis: 'read', decision: 'ask' },
        },
      },
      {
        name: 'multi site ask',
        check: {
          allowed: true,
          riskLevel: 'low',
          requiresPreflight: false,
          reason: 'ask',
          dataSensitivity: 'low',
          sitePolicies: [{ key: 'a.test', axis: 'read', decision: 'ask' }],
        },
      },
      {
        name: 'requiresConfirmation',
        check: {
          allowed: true,
          riskLevel: 'low',
          requiresPreflight: false,
          requiresConfirmation: true,
          reason: '确认',
          dataSensitivity: 'low',
        },
      },
      {
        name: 'requiresPreflight',
        check: {
          allowed: true,
          riskLevel: 'medium',
          requiresPreflight: true,
          reason: '预检',
          dataSensitivity: 'low',
        },
      },
      {
        name: 'high risk',
        check: {
          allowed: true,
          riskLevel: 'high',
          requiresPreflight: false,
          reason: '高风险',
          dataSensitivity: 'low',
        },
      },
    ];
    for (const item of cases) {
      const search = makeTool({ name: 'tab_search' });
      const { executor } = setup({
        tools: [search],
        guardrailCheck: () => item.check,
      });
      const result = await executor.executeCodeModeTool('tab_search', {});
      expect(result, item.name).toMatchObject({ ok: false, code: 'requires-manual-call' });
      expect(search.execute, item.name).not.toHaveBeenCalled();
    }
  });

  it('YOLO 模式跳过交互式确认检查但仍受 Guardrail 闸门约束', async () => {
    const search = makeTool({ name: 'tab_search' });
    const { executor } = setup({
      tools: [search],
      context: { yoloMode: true },
      guardrailCheck: () => ({
        allowed: true,
        riskLevel: 'high',
        requiresPreflight: true,
        requiresConfirmation: true,
        reason: 'YOLO',
        dataSensitivity: 'low',
      }),
    });
    expect(await executor.executeCodeModeTool('tab_search', {})).toEqual({
      ok: true,
      result: { ok: 1 },
    });
  });

  it('工具返回失败或抛错时返回 tool-failed', async () => {
    const failing = makeTool({
      name: 'tab_search',
      execute: vi.fn(async () => ({ success: false, error: '查询失败' })),
    });
    const { executor } = setup({ tools: [failing] });
    expect(await executor.executeCodeModeTool('tab_search', {})).toEqual({
      ok: false,
      code: 'tool-failed',
      error: '查询失败',
    });

    const throwing = makeTool({
      name: 'history_search',
      execute: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const second = setup({ tools: [throwing] });
    expect(await second.executor.executeCodeModeTool('history_search', {})).toEqual({
      ok: false,
      code: 'tool-failed',
      error: 'boom',
    });
  });

  it('站点解析回调传给 Guardrail 上下文', async () => {
    const search = makeTool({ name: 'tab_search', siteScoped: true });
    const resolveSite = vi.fn(() => ({
      key: 'a.test',
      host: 'a.test',
      origin: 'https://a.test',
      scheme: 'https',
    }));
    const guardrailCheck = vi.fn(() => ({
      allowed: true,
      riskLevel: 'low',
      requiresPreflight: false,
      reason: 'ok',
      dataSensitivity: 'low',
    }));
    const { executor } = setup({ tools: [search], guardrailCheck, resolveSite });
    await executor.executeCodeModeTool('tab_search', { query: 'x' });
    expect(guardrailCheck).toHaveBeenCalledWith(
      'tab_search',
      { query: 'x' },
      expect.objectContaining({
        site: { key: 'a.test', host: 'a.test', origin: 'https://a.test', scheme: 'https' },
      }),
    );
  });
});

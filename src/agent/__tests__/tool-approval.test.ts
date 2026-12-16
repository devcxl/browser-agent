import { describe, it, expect, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { IGuardrail, GuardrailCheck } from '@/shared/types/guardrail';
import type { SiteContext } from '@/shared/site';
import type { ToolApprovalRequest } from '../tool-loop-types';
import { Guardrail } from '@/guardrail/guardrail';
import { createToolApprovalHandler } from '../tool-approval';

const siteA: SiteContext = {
  key: 'a.com',
  host: 'a.com',
  origin: 'https://a.com',
  scheme: 'https',
};
const siteB: SiteContext = {
  key: 'b.com',
  host: 'b.com',
  origin: 'https://b.com',
  scheme: 'https',
};

function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'page_read_many',
    description: 'read many',
    schema: { type: 'object', properties: {} },
    category: 'page',
    riskLevel: 'high',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
    execute: vi.fn(),
    ...overrides,
  };
}

function makeRegistry(tool: ToolDefinition | undefined): IToolRegistry {
  return {
    getTool: vi.fn().mockReturnValue(tool),
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: vi.fn().mockReturnValue(tool ? [tool] : []),
    getToolsByCategory: vi.fn().mockReturnValue([]),
    unregisterCategory: vi.fn(),
    size: tool ? 1 : 0,
  };
}

function makeGuardrail(check: GuardrailCheck): IGuardrail {
  return {
    check: vi.fn().mockResolvedValue(check),
    filterResultForRemote: vi.fn(),
  };
}

const baseCheck: GuardrailCheck = {
  allowed: true,
  riskLevel: 'high',
  requiresPreflight: true,
  reason: '高风险操作',
  dataSensitivity: 'sensitive',
};

describe('createToolApprovalHandler 多站点', () => {
  it('多目标 ask 合并为一次确认，sites 只含待确认站点且不伪装成单站点票据', async () => {
    const tool = makeTool({
      preflight: vi.fn().mockResolvedValue({
        affectedObjects: [
          { type: 'page', id: '1', title: 'One', url: 'https://a.com/' },
          { type: 'page', id: '2', title: 'Two', url: 'https://b.com/' },
        ],
        warnings: [],
      }),
    });
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false },
      sitePolicies: [
        // 计划只覆盖 a.com：它已被放宽为 run 级 allow，不应再出现在待确认列表。
        { key: 'a.com', axis: 'read', decision: 'allow', fromPolicy: true, viaPlan: true },
        { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false, sensitive: true },
      ],
    });
    const onRequestApproval = vi.fn().mockResolvedValue('allow-once');
    let captured: ToolApprovalRequest | undefined;
    onRequestApproval.mockImplementation(async (request: ToolApprovalRequest) => {
      captured = request;
      return 'allow-once';
    });

    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval,
      resolveSite: vi.fn().mockReturnValue(siteA),
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'approved' });
    const [, , context] = vi.mocked(guardrail.check).mock.calls[0]!;
    expect(context.sites).toEqual([siteA, siteB]);
    expect(context.site).toBeUndefined();
    expect(captured?.site).toBeUndefined();
    expect(captured?.siteKey).toBeUndefined();
    // 已 allow 的 a.com 不进入站点决定列表，避免被本次 block/always-allow 改写。
    expect(captured?.sites).toEqual([
      { key: 'b.com', host: 'b.com', axis: 'read', sensitive: true },
    ]);
    // 全部目标仍通过 preflight affectedObjects 展示给用户。
    expect(captured?.affectedObjects).toHaveLength(2);
  });

  it('计划覆盖全部站点时不再要求站点决定，只保留风险确认', async () => {
    const tool = makeTool();
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: null, axis: 'read', decision: 'allow', fromPolicy: true, viaPlan: true },
      sitePolicies: [
        { key: 'a.com', axis: 'read', decision: 'allow', fromPolicy: true, viaPlan: true },
        { key: 'b.com', axis: 'read', decision: 'allow', fromPolicy: true, viaPlan: true },
      ],
    });
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'approve';
      },
      resolveSite: vi.fn().mockReturnValue(siteA),
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(captured?.sites).toBeUndefined();
    expect(captured?.site).toBeUndefined();
  });

  it('多站点阻止决定原样返回，原因指向合并站点', async () => {
    const tool = makeTool();
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false },
      sitePolicies: [
        { key: 'a.com', axis: 'read', decision: 'allow', fromPolicy: true },
        { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false },
      ],
    });
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: vi.fn().mockResolvedValue('block'),
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'denied', reason: '站点 b.com 已被用户阻止' });
  });

  it('逐站点判定数量与目标不一致时 fail closed，不静默贴错站点', async () => {
    const tool = makeTool();
    const cases = [
      // 缺少逐站点判定
      undefined,
      // 数量少于目标
      [{ key: 'a.com', axis: 'read', decision: 'ask', fromPolicy: false }],
    ] as const;

    for (const sitePolicies of cases) {
      const guardrail = makeGuardrail({
        ...baseCheck,
        sitePolicy: { key: null, axis: 'read', decision: 'ask', fromPolicy: false },
        ...(sitePolicies ? { sitePolicies: [...sitePolicies] } : {}),
      });
      const onRequestApproval = vi.fn();
      const handler = createToolApprovalHandler({
        guardrail,
        registry: makeRegistry(tool),
        getGuardrailContext: () => ({
          providerId: 'p',
          isLocal: false,
          expertModeEnabled: false,
          expertSwitches: {},
          grantedPermissions: [],
          sensitiveDataGrants: {},
        }),
        onRequestApproval,
        resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
      });

      const decision = await handler({
        toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
      });

      expect(decision).toEqual({
        type: 'denied',
        reason: '多站点判定与目标数量不一致，已拒绝本次操作（内部错误）',
      });
      expect(onRequestApproval).not.toHaveBeenCalled();
    }
  });

  it('站点无法解析时阻止/拒绝使用通用文案', async () => {
    const tool = makeTool();
    const context = () => ({
      providerId: 'p',
      isLocal: false,
      expertModeEnabled: false,
      expertSwitches: {},
      grantedPermissions: [],
      sensitiveDataGrants: {},
    });

    const blockHandler = createToolApprovalHandler({
      guardrail: makeGuardrail({
        ...baseCheck,
        sitePolicy: { key: null, axis: 'read', decision: 'ask', fromPolicy: false },
        sitePolicies: [{ key: null, axis: 'read', decision: 'ask', fromPolicy: false }],
      }),
      registry: makeRegistry(tool),
      getGuardrailContext: context,
      onRequestApproval: vi.fn().mockResolvedValue('block'),
      resolveSites: vi.fn().mockReturnValue([undefined]),
    });
    const blocked = await blockHandler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1] } },
    });
    expect(blocked).toEqual({ type: 'denied', reason: '用户阻止了目标站点' });

    const denyHandler = createToolApprovalHandler({
      guardrail: makeGuardrail({
        ...baseCheck,
        sitePolicy: { key: null, axis: 'read', decision: 'ask', fromPolicy: false },
        sitePolicies: [{ key: null, axis: 'read', decision: 'ask', fromPolicy: false }],
      }),
      registry: makeRegistry(tool),
      getGuardrailContext: context,
      onRequestApproval: vi.fn().mockResolvedValue('deny'),
      resolveSites: vi.fn().mockReturnValue([undefined]),
    });
    const denied = await denyHandler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1] } },
    });
    expect(denied).toEqual({
      type: 'denied',
      reason: '用户拒绝了站点 （未知站点） 的本次操作',
    });
  });

  it('单站点工具不产生 sites 字段，保留 siteKey 票据语义', async () => {
    const tool = makeTool({
      name: 'page_read_content',
      schema: { type: 'object', properties: { tabId: { type: 'number' } } },
    });
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: 'a.com', axis: 'read', decision: 'ask', fromPolicy: false },
    });
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'allow-once';
      },
      resolveSite: vi.fn().mockReturnValue(siteA),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_content', input: { tabId: 1 } },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(captured?.siteKey).toBe('a.com');
    expect(captured?.site).toMatchObject({ key: 'a.com', axis: 'read' });
    expect(captured?.sites).toBeUndefined();
  });

  it('真实 Guardrail：计划覆盖全部站点时 high 风险只弹风险确认，不含站点决定', async () => {
    const tool = makeTool();
    const registry = makeRegistry(tool);
    const guardrail = new Guardrail(registry);
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry,
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
        approvedPlan: {
          id: 'plan-1',
          goal: '读取多个页面',
          sites: ['a.com', 'b.com'],
          allowedTools: ['page_read_many'],
          steps: [],
          expectedChanges: [],
          status: 'approved',
          createdAt: 1,
        },
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'approve';
      },
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(captured?.sites).toBeUndefined();
    expect(captured?.site).toBeUndefined();
    expect(captured?.siteKey).toBeUndefined();
  });

  it('真实 Guardrail：计划只覆盖部分站点时只保留未覆盖站点的 ask', async () => {
    const tool = makeTool();
    const registry = makeRegistry(tool);
    const guardrail = new Guardrail(registry);
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry,
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
        approvedPlan: {
          id: 'plan-2',
          goal: '读取多个页面',
          sites: ['a.com'],
          allowedTools: ['page_read_many'],
          steps: [],
          expectedChanges: [],
          status: 'approved',
          createdAt: 1,
        },
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'allow-once';
      },
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(captured?.sites).toEqual([{ key: 'b.com', host: 'b.com', axis: 'read' }]);
  });
});

describe('createToolApprovalHandler 网页目标失效', () => {
  function baseDeps(tool: ToolDefinition, overrides: Record<string, unknown> = {}) {
    return {
      guardrail: makeGuardrail(baseCheck),
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      resolveSite: vi.fn().mockReturnValue(siteA),
      ...overrides,
    };
  }

  it('目标失效时在请求用户确认与策略检查前拒绝页面操作', async () => {
    const tool = makeTool();
    const onRequestApproval = vi.fn();
    const verifyPageToolTargets = vi.fn().mockResolvedValue({
      valid: false,
      reason: '标签页 7 已移到其他窗口',
    });
    const deps = baseDeps(tool, { onRequestApproval, verifyPageToolTargets });
    const handler = createToolApprovalHandler(deps as never);

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: {} },
    });

    expect(decision).toEqual({
      type: 'denied',
      reason: expect.stringContaining('已移到其他窗口'),
    });
    expect(verifyPageToolTargets).toHaveBeenCalledWith(tool, {});
    expect(onRequestApproval).not.toHaveBeenCalled();
    expect(deps.guardrail.check).not.toHaveBeenCalled();
  });

  it('显式 tabId 与批量 tabIds 同样进入页面目标核验', async () => {
    const tool = makeTool();
    const onRequestApproval = vi.fn().mockResolvedValue('approve');
    const verifyPageToolTargets = vi.fn().mockResolvedValue({ valid: true });
    const deps = baseDeps(tool, { onRequestApproval, verifyPageToolTargets });
    const handler = createToolApprovalHandler(deps as never);

    await handler({ toolCall: { toolName: 'page_read_many', input: { tabIds: [9, 10] } } });

    expect(verifyPageToolTargets).toHaveBeenCalledWith(tool, { tabIds: [9, 10] });
    expect(onRequestApproval).toHaveBeenCalledTimes(1);
  });

  it('目标有效时继续正常审批', async () => {
    const tool = makeTool();
    const onRequestApproval = vi.fn().mockResolvedValue('approve');
    const verifyPageToolTargets = vi.fn().mockResolvedValue({ valid: true });
    const deps = baseDeps(tool, { onRequestApproval, verifyPageToolTargets });
    const handler = createToolApprovalHandler(deps as never);

    const decision = await handler({ toolCall: { toolName: 'page_read_many', input: {} } });

    expect(decision).toEqual({ type: 'approved' });
    expect(verifyPageToolTargets).toHaveBeenCalledTimes(1);
    expect(onRequestApproval).toHaveBeenCalledTimes(1);
  });

  it('目标核验通道失败时 fail closed，不请求确认', async () => {
    const tool = makeTool();
    const onRequestApproval = vi.fn();
    const deps = baseDeps(tool, {
      onRequestApproval,
      verifyPageToolTargets: vi.fn().mockRejectedValue(new Error('rpc down')),
    });
    const handler = createToolApprovalHandler(deps as never);

    const decision = await handler({ toolCall: { toolName: 'page_read_many', input: {} } });

    expect(decision).toEqual({
      type: 'denied',
      reason: expect.stringContaining('无法核验网页操作目标'),
    });
    expect(onRequestApproval).not.toHaveBeenCalled();
  });

  it('目标核验失败但没有原因时使用通用原因', async () => {
    const tool = makeTool();
    const onRequestApproval = vi.fn();
    const deps = baseDeps(tool, {
      onRequestApproval,
      verifyPageToolTargets: vi.fn().mockResolvedValue({ valid: false }),
    });
    const handler = createToolApprovalHandler(deps as never);

    const decision = await handler({ toolCall: { toolName: 'page_read_many', input: {} } });

    expect(decision).toEqual({
      type: 'denied',
      reason: expect.stringContaining('网页操作目标未通过核验'),
    });
    expect(onRequestApproval).not.toHaveBeenCalled();
  });

  it('非页面工具不触发页面目标核验', async () => {
    const tool = makeTool({ category: 'tabs', sideEffect: 'none' });
    const onRequestApproval = vi.fn().mockResolvedValue('approve');
    const verifyPageToolTargets = vi.fn();
    const deps = baseDeps(tool, { onRequestApproval, verifyPageToolTargets });
    const handler = createToolApprovalHandler(deps as never);

    await handler({ toolCall: { toolName: 'page_read_many', input: {} } });

    expect(verifyPageToolTargets).not.toHaveBeenCalled();
  });
});

describe('审批前站点策略刷新失败保守拒绝', () => {
  it('refreshContext 抛错或返回 false 时拒绝，不请求确认', async () => {
    for (const refreshContext of [
      vi.fn().mockRejectedValue(new Error('storage down')),
      vi.fn().mockResolvedValue(false),
    ]) {
      const tool = makeTool();
      const onRequestApproval = vi.fn();
      const handler = createToolApprovalHandler({
        guardrail: makeGuardrail(baseCheck),
        registry: makeRegistry(tool),
        getGuardrailContext: () => ({
          providerId: 'p',
          isLocal: false,
          expertModeEnabled: false,
          expertSwitches: {},
          grantedPermissions: [],
          sensitiveDataGrants: {},
        }),
        resolveSite: vi.fn().mockReturnValue(siteA),
        onRequestApproval,
        refreshContext,
      } as never);
      const decision = await handler({
        toolCall: { toolName: 'page_read_many', input: {} },
      });
      expect(decision).toEqual({
        type: 'denied',
        reason: expect.stringContaining('站点策略'),
      });
      expect(onRequestApproval).not.toHaveBeenCalled();
      expect(refreshContext).toHaveBeenCalledTimes(1);
    }
  });
});

describe('createToolApprovalHandler YOLO 模式', () => {
  it('直接批准而不触发确认弹窗或站点策略刷新', async () => {
    const tool = makeTool();
    const onRequestApproval = vi.fn().mockResolvedValue('deny');
    const refreshContext = vi.fn().mockResolvedValue(false);
    const handler = createToolApprovalHandler({
      guardrail: makeGuardrail({ ...baseCheck, requiresPreflight: true }),
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
        yoloMode: true,
      }),
      resolveSite: vi.fn().mockReturnValue(siteA),
      onRequestApproval,
      refreshContext,
    } as never);

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: {} },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(onRequestApproval).not.toHaveBeenCalled();
    expect(refreshContext).not.toHaveBeenCalled();
  });
});

describe('createToolApprovalHandler 确认前 preflight', () => {
  it('medium 风险因站点 ask 触发确认时也调用 preflight 展示受影响对象', async () => {
    const preflight = vi.fn().mockResolvedValue({
      affectedObjects: [{ type: 'page', id: '3', reason: '向控件写入（ref s1:0）' }],
      warnings: ['页面输入可能触发变化'],
    });
    const tool = makeTool({
      name: 'page_type',
      riskLevel: 'medium',
      sideEffect: 'write',
      confirmationRequired: false,
      resultSensitivity: 'low',
      preflight,
    });
    const guardrail = makeGuardrail({
      allowed: true,
      riskLevel: 'medium',
      requiresPreflight: false,
      reason: '中风险操作，记录日志',
      dataSensitivity: 'low',
      sitePolicy: { key: 'a.com', axis: 'act', decision: 'ask', fromPolicy: false },
    });
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'approve';
      },
      resolveSite: vi.fn().mockReturnValue(siteA),
    });
    const decision = await handler({
      toolCall: { toolName: 'page_type', input: { ref: 's1:0', text: 'hello' } },
    });
    expect(decision).toEqual({ type: 'approved' });
    expect(preflight).toHaveBeenCalledOnce();
    expect(captured?.affectedObjects).toEqual([
      { type: 'page', id: '3', reason: '向控件写入（ref s1:0）' },
    ]);
  });
});

describe('createToolApprovalHandler 参数级提交确认（page_press_key）', () => {
  function setupPressKey() {
    const preflight = vi.fn().mockResolvedValue({
      affectedObjects: [
        { type: 'page', id: '7', reason: '向页面元素发送按键（ref s1:0，key Enter）' },
      ],
      warnings: ['键盘操作可能触发提交'],
    });
    const tool = {
      name: 'page_press_key',
      description: 'press key',
      schema: {
        type: 'object' as const,
        properties: { ref: { type: 'string' }, key: { type: 'string' } },
      },
      category: 'page' as const,
      riskLevel: 'medium' as const,
      sideEffect: 'write' as const,
      siteScoped: true,
      confirmationRequired: false,
      resultSensitivity: 'low' as const,
      execute: vi.fn(),
      resolveRiskLevel: (params: Record<string, unknown>) =>
        params.key === 'Enter' ? ('high' as const) : undefined,
      preflight,
    };
    const registry = makeRegistry(tool);
    const guardrail = new Guardrail(registry);
    const onRequestApproval = vi.fn().mockResolvedValue('approve');
    const handler = createToolApprovalHandler({
      guardrail,
      registry,
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
        sitePolicy: {
          version: 1,
          sites: { 'a.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
        },
        approvedPlan: {
          id: 'plan-1',
          goal: '提交表单',
          sites: ['a.com'],
          allowedTools: ['page_press_key'],
          steps: [],
          expectedChanges: [],
          status: 'approved',
          createdAt: 1,
        },
      }),
      onRequestApproval,
      resolveSite: vi.fn().mockReturnValue(siteA),
    });
    return { handler, onRequestApproval, preflight };
  }

  it('批准计划覆盖普通按键（medium）不弹逐次确认；Enter 升级 high 仍逐次确认并展示 preflight', async () => {
    const { handler, onRequestApproval, preflight } = setupPressKey();

    const tabDecision = await handler({
      toolCall: { toolName: 'page_press_key', input: { ref: 's1:0', key: 'Tab' } },
    });
    expect(tabDecision).toEqual({ type: 'approved' });
    expect(onRequestApproval).not.toHaveBeenCalled();
    expect(preflight).not.toHaveBeenCalled();

    const enterDecision = await handler({
      toolCall: { toolName: 'page_press_key', input: { ref: 's1:0', key: 'Enter' } },
    });
    expect(enterDecision).toEqual({ type: 'approved' });
    expect(onRequestApproval).toHaveBeenCalledTimes(1);
    expect(preflight).toHaveBeenCalledTimes(1);
    const request = onRequestApproval.mock.calls[0]![0] as ToolApprovalRequest;
    expect(request.riskLevel).toBe('high');
    expect(request.affectedObjects).toEqual([
      { type: 'page', id: '7', reason: '向页面元素发送按键（ref s1:0，key Enter）' },
    ]);
  });
});

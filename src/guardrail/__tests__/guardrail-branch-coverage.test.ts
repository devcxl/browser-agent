import { describe, expect, it, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition } from '../../registry/types';
import type { GuardrailContext } from '../../shared/types/guardrail';
import { Guardrail } from '../guardrail';

function createMockRegistry(getTool: (name: string) => ToolDefinition | undefined): IToolRegistry {
  return {
    getTool,
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: vi.fn(),
    getToolsByCategory: vi.fn(),
    unregisterCategory: vi.fn(),
    size: 0,
  };
}

function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'test_tool',
    description: 'Test tool',
    schema: { type: 'object', properties: {} },
    category: 'tabs',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(),
    ...overrides,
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

function approvedPlan(
  tools: string[] = ['test_tool'],
  sites: string[] = [],
): NonNullable<GuardrailContext['approvedPlan']> {
  return {
    id: 'plan-test',
    goal: '测试计划',
    sites,
    allowedTools: tools,
    steps: [],
    expectedChanges: [],
    status: 'approved',
    createdAt: 1,
  };
}

const siteA = { key: 'a.com', host: 'a.com', origin: 'https://a.com', scheme: 'https' };
const siteB = { key: 'b.com', host: 'b.com', origin: 'https://b.com', scheme: 'https' };

describe('Guardrail 分支覆盖', () => {
  it('多目标中存在敏感站点时合并结果带 sensitive 标记', async () => {
    const google = {
      key: 'google.com',
      host: 'mail.google.com',
      origin: 'https://mail.google.com',
      scheme: 'https',
    };
    const tool = makeTool({ siteScoped: true, sideEffect: 'none', riskLevel: 'low' });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      {},
      makeContext({
        sites: [google, siteA],
        sitePolicy: {
          version: 1,
          sites: {
            'google.com': { read: 'allow', act: 'allow', updatedAt: 1 },
            'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
          },
        },
      }),
    );

    expect(result.allowed).toBe(true);
    expect(result.sitePolicy).toMatchObject({ decision: 'ask', sensitive: true });
  });

  it('站点 block 且 key 为空字符串时使用无法解析的拒绝文案', async () => {
    const tool = makeTool({ siteScoped: true, sideEffect: 'none', riskLevel: 'low' });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      {},
      makeContext({
        site: { key: '', host: '', origin: 'file://', scheme: 'file' },
      }),
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('目标站点无法解析，站点策略已阻止该操作');
  });

  it('非 siteScoped 工具 includeSnapshot 不检查读取目标', async () => {
    const tool = makeTool({ siteScoped: false, sideEffect: 'none', riskLevel: 'low' });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      { includeSnapshot: true },
      makeContext({
        site: siteA,
        sitePolicy: {
          version: 1,
          sites: { 'a.com': { read: 'block', act: 'block', updatedAt: 1 } },
        },
      }),
    );

    expect(result.allowed).toBe(true);
  });

  it('多目标 includeSnapshot 读取被拒时返回各站点判定', async () => {
    const tool = makeTool({
      siteScoped: true,
      sideEffect: 'write',
      riskLevel: 'low',
    });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      { includeSnapshot: true },
      makeContext({
        sites: [siteA, siteB],
        approvedPlan: approvedPlan(['test_tool'], ['a.com', 'b.com']),
        sitePolicy: {
          version: 1,
          sites: {
            'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
            'b.com': { read: 'block', act: 'allow', updatedAt: 1 },
          },
        },
      }),
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('b.com');
    expect(result.sitePolicies).toHaveLength(2);
  });

  it('多目标变更动作计划覆盖全部站点时放行', async () => {
    const tool = makeTool({
      siteScoped: true,
      sideEffect: 'write',
      riskLevel: 'medium',
    });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      {},
      makeContext({
        sites: [siteA, siteB],
        approvedPlan: approvedPlan(['test_tool'], ['a.com', 'b.com']),
      }),
    );

    expect(result.allowed).toBe(true);
    expect(result.planDrift).toBeUndefined();
    expect(result.sitePolicy).toMatchObject({ decision: 'allow', viaPlan: true });
  });

  it('多目标计划漂移且未覆盖目标无法解析时漂移值为 unknown', async () => {
    const tool = makeTool({
      siteScoped: true,
      sideEffect: 'write',
      riskLevel: 'medium',
    });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      {},
      makeContext({
        sites: [siteA, undefined],
        approvedPlan: approvedPlan(['test_tool'], ['a.com']),
      }),
    );

    expect(result.allowed).toBe(false);
    expect(result.planDrift).toEqual({ type: 'site', value: 'unknown' });
  });

  it('单站点计划漂移且缺少站点上下文时漂移值为 unknown', async () => {
    const tool = makeTool({
      siteScoped: true,
      sideEffect: 'write',
      riskLevel: 'medium',
    });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      {},
      makeContext({
        approvedPlan: approvedPlan(['test_tool'], ['a.com']),
      }),
    );

    expect(result.allowed).toBe(false);
    expect(result.planDrift).toEqual({ type: 'site', value: 'unknown' });
  });
});

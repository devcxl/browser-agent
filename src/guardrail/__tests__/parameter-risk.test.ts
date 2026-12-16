import { describe, expect, it, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition } from '../../registry/types';
import type { GuardrailContext } from '../../shared/types/guardrail';
import type { SiteContext } from '../../shared/site';
import { Guardrail } from '../guardrail';
import { createPageTools } from '@/tools/page';

const SITE: SiteContext = {
  key: 'a.com',
  host: 'a.com',
  origin: 'https://a.com',
  scheme: 'https',
};

function makeRegistry(tools: ToolDefinition[]): IToolRegistry {
  const map = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    getTool: (name) => map.get(name),
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: () => tools,
    getToolsByCategory: () => [],
    unregisterCategory: vi.fn(),
    size: tools.length,
  };
}

function context(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    providerId: 'p',
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    site: SITE,
    sitePolicy: {
      version: 1,
      sites: { 'a.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
    },
    approvedPlan: {
      id: 'plan-1',
      goal: '填写表单',
      sites: ['a.com'],
      allowedTools: ['test_key', 'page_press_key', 'page_type', 'page_select'],
      steps: [],
      expectedChanges: [],
      status: 'approved',
      createdAt: 1,
    },
    ...overrides,
  };
}

describe('Guardrail 参数级风险升级', () => {
  const tool: ToolDefinition = {
    name: 'test_key',
    description: 'key',
    schema: { type: 'object', properties: {} },
    category: 'tabs',
    riskLevel: 'medium',
    sideEffect: 'write',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(),
    resolveRiskLevel: (params) => (params.enter === true ? 'high' : undefined),
  };

  it('普通调用保持 medium 可被计划覆盖；提交参数升级为 high 需要 preflight/确认且计划不豁免', async () => {
    const guardrail = new Guardrail(makeRegistry([tool]));
    const normal = await guardrail.check('test_key', {}, context());
    expect(normal.allowed).toBe(true);
    expect(normal.riskLevel).toBe('medium');
    expect(normal.requiresPreflight).toBe(false);

    const escalated = await guardrail.check('test_key', { enter: true }, context());
    expect(escalated.allowed).toBe(true);
    expect(escalated.riskLevel).toBe('high');
    expect(escalated.requiresPreflight).toBe(true);

    // 可疑内容下 high 升级仍需确认（requiresConfirmation），计划不豁免
    const suspiciousEscalated = await guardrail.check(
      'test_key',
      { enter: true },
      context({ suspiciousContentSeen: true }),
    );
    expect(suspiciousEscalated.requiresConfirmation).toBe(true);
    expect(suspiciousEscalated.riskLevel).toBe('high');
  });

  it('page_press_key: 普通键保持 medium，Enter 参数级升级为 high 且已批准计划不豁免', async () => {
    const tools = createPageTools(async () => ({ success: true }));
    const guardrail = new Guardrail(makeRegistry(tools));

    const tab = await guardrail.check('page_press_key', { ref: 's1:0', key: 'Tab' }, context());
    expect(tab.allowed).toBe(true);
    expect(tab.riskLevel).toBe('medium');
    expect(tab.requiresPreflight).toBe(false);

    const enter = await guardrail.check('page_press_key', { ref: 's1:0', key: 'Enter' }, context());
    expect(enter.allowed).toBe(true);
    expect(enter.riskLevel).toBe('high');
    expect(enter.requiresPreflight).toBe(true);
  });

  it('只读模式放行只读页面工具并阻断写入/导航页面工具', async () => {
    const tools = createPageTools(async () => ({ success: true }));
    const guardrail = new Guardrail(makeRegistry(tools));
    const readOnly = context({ readOnlyMode: true, approvedPlan: undefined });

    for (const name of ['page_hover', 'page_wait', 'page_scroll']) {
      const check = await guardrail.check(name, {}, readOnly);
      expect(check.allowed).toBe(true);
      expect(check.riskLevel).toBe('low');
    }
    for (const name of [
      'page_type',
      'page_select',
      'page_press_key',
      'page_navigate',
      'page_history',
    ]) {
      const check = await guardrail.check(name, { ref: 's1:0', url: 'https://a.com/' }, readOnly);
      expect(check.allowed).toBe(false);
      expect(check.reason).toContain('只读模式');
    }
  });

  it('计划覆盖 medium 写入/选择，但不覆盖升级后的 high；suspicious 在无计划豁免时强制确认', async () => {
    const tools = createPageTools(async () => ({ success: true }));
    const guardrail = new Guardrail(makeRegistry(tools));

    const typeInPlan = await guardrail.check('page_type', { ref: 's1:0', text: 'x' }, context());
    expect(typeInPlan.allowed).toBe(true);
    expect(typeInPlan.requiresConfirmation).toBeUndefined();

    const selectWithSuspicious = await guardrail.check(
      'page_select',
      { ref: 's1:0', value: 'x' },
      context({ suspiciousContentSeen: true }),
    );
    // 计划覆盖 medium 且站点非敏感 → 可疑内容也不额外确认（计划豁免）
    expect(selectWithSuspicious.requiresConfirmation).toBeUndefined();

    const typeWithoutPlan = await guardrail.check(
      'page_type',
      { ref: 's1:0', text: 'x' },
      context({ approvedPlan: undefined, suspiciousContentSeen: true }),
    );
    expect(typeWithoutPlan.allowed).toBe(false);
    expect(typeWithoutPlan.requiresPlan).toBe(true);

    // 计划未覆盖站点时 site ask 保留，敏感站点不可被计划覆盖
    const noCoverage = await guardrail.check(
      'page_type',
      { ref: 's1:0', text: 'x' },
      context({
        sitePolicy: { version: 1, sites: { 'a.com': { read: 'allow', act: 'ask', updatedAt: 1 } } },
        approvedPlan: { ...context().approvedPlan!, sites: ['b.com'] },
      }),
    );
    expect(noCoverage.allowed).toBe(false);
    expect(noCoverage.planDrift).toMatchObject({ type: 'site' });
  });
});

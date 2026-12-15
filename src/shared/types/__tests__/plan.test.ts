import { describe, expect, it } from 'vitest';
import { normalizeAgentPlan, PLAN_LIMITS, TASK_PROPOSE_PLAN_TOOL_NAME } from '../plan';

function validPlan(overrides: Record<string, unknown> = {}) {
  return {
    goal: '整理工作标签页',
    sites: ['example.com'],
    allowedTools: ['tab_search', 'tab_group'],
    steps: [
      { description: '查找工作标签页', tool: 'tab_search', sideEffect: 'none' },
      { description: '分组', tool: 'tab_group', sideEffect: 'write', sites: ['example.com'] },
    ],
    expectedChanges: ['新增一个标签组'],
    ...overrides,
  };
}

describe('normalizeAgentPlan', () => {
  it('合法计划补齐应用字段并去重', () => {
    const result = normalizeAgentPlan(
      validPlan({
        sites: ['example.com', 'example.com'],
        allowedTools: ['tab_search', 'tab_search'],
      }),
      123,
      'plan-1',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan).toMatchObject({
      id: 'plan-1',
      status: 'proposed',
      createdAt: 123,
      goal: '整理工作标签页',
      sites: ['example.com'],
      allowedTools: ['tab_search'],
    });
    expect(result.plan.steps).toHaveLength(2);
  });

  it('忽略模型提供的 id/status/createdAt', () => {
    const result = normalizeAgentPlan(
      { ...validPlan(), id: 'evil', status: 'approved', createdAt: 1 },
      10,
      'app-id',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.id).toBe('app-id');
    expect(result.plan.status).toBe('proposed');
    expect(result.plan.createdAt).toBe(10);
  });

  it('结构错误返回可修正的多条错误', () => {
    const result = normalizeAgentPlan({
      goal: '',
      sites: 'x',
      allowedTools: [1],
      steps: [{ description: '', sideEffect: 'rm -rf' }],
      expectedChanges: [],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toContain('goal');
    expect(result.errors.join('\n')).toContain('sites');
    expect(result.errors.join('\n')).toContain('allowedTools');
    expect(result.errors.join('\n')).toContain('steps[0].description');
    expect(result.errors.join('\n')).toContain('sideEffect');
  });

  it('拒绝非对象与超限计划', () => {
    expect(normalizeAgentPlan(null).ok).toBe(false);
    expect(normalizeAgentPlan('plan').ok).toBe(false);

    const manySteps = Array.from({ length: PLAN_LIMITS.maxSteps + 1 }, (_, i) => ({
      description: `step ${i}`,
      sideEffect: 'none',
    }));
    expect(normalizeAgentPlan(validPlan({ steps: manySteps })).ok).toBe(false);

    const manySites = Array.from({ length: PLAN_LIMITS.maxSites + 1 }, (_, i) => `s${i}.com`);
    expect(normalizeAgentPlan(validPlan({ sites: manySites })).ok).toBe(false);
  });

  it('拒绝超长字符串与非法 sideEffect', () => {
    expect(
      normalizeAgentPlan(validPlan({ goal: 'x'.repeat(PLAN_LIMITS.maxGoalLength + 1) })).ok,
    ).toBe(false);
    expect(
      normalizeAgentPlan(
        validPlan({
          steps: [{ description: 'x', sideEffect: 'invalid' }],
        }),
      ).ok,
    ).toBe(false);
  });

  it('覆盖步骤/工具/站点/变更的非法分支', () => {
    const result = normalizeAgentPlan({
      goal: 'x',
      sites: ['ok.com'],
      allowedTools: ['tool'],
      steps: [
        'not-an-object',
        {
          description: 'x'.repeat(PLAN_LIMITS.maxDescriptionLength + 1),
          sideEffect: 'none',
          tool: '',
          sites: 'bad',
        },
        {
          description: 'ok',
          sideEffect: 'none',
          tool: 't'.repeat(PLAN_LIMITS.maxToolNameLength + 1),
          sites: ['a'.repeat(PLAN_LIMITS.maxSiteLength + 1)],
        },
      ],
      expectedChanges: ['ok', 1],
      risks: 'bad',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const errors = result.errors.join('\n');
    expect(errors).toContain('steps[0] 必须是对象');
    expect(errors).toContain('description 长度超限');
    expect(errors).toContain('tool 必须是非空字符串');
    expect(errors).toContain('steps[1].sites');
    expect(errors).toContain('tool 长度超限');
    expect(errors).toContain('expectedChanges 的每一项');
    expect(errors).toContain('risks 必须是字符串数组');
  });

  it('站点归一化：URL、大小写与尾斜杠', () => {
    const result = normalizeAgentPlan(
      validPlan({
        sites: ['HTTPS://Example.com/', 'Example.com'],
        allowedTools: [],
        steps: [{ description: '步骤', sideEffect: 'none', sites: ['WWW.EXAMPLE.COM/'] }],
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.sites).toEqual(['example.com']);
    expect(result.plan.steps[0]!.sites).toEqual(['www.example.com']);
  });

  it('无法归一化的站点返回可修正错误', () => {
    const result = normalizeAgentPlan(validPlan({ sites: ['https://'] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toContain('无法归一化');
  });

  it('缺少 steps 报错，risks 非空时保留', () => {
    const missingSteps = normalizeAgentPlan({ ...validPlan(), steps: undefined });
    expect(missingSteps.ok).toBe(false);

    const withRisks = normalizeAgentPlan(validPlan({ risks: ['注意数据丢失'] }));
    expect(withRisks.ok).toBe(true);
    if (withRisks.ok) expect(withRisks.plan.risks).toEqual(['注意数据丢失']);
  });

  it('allowedTools 必须来自步骤工具', () => {
    const result = normalizeAgentPlan(
      validPlan({
        allowedTools: ['bookmark_add'],
        steps: [{ description: '只读', sideEffect: 'none' }],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const errors = result.errors.join('\n');
    expect(errors).toContain('allowedTools');
    expect(errors).toContain('steps[].tool');
    expect(errors).toContain('从 allowedTools 中移除');
  });

  it('工具名称常量用于常驻元工具', () => {
    expect(TASK_PROPOSE_PLAN_TOOL_NAME).toBe('task_propose_plan');
  });
});

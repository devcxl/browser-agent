import { describe, expect, it } from 'vitest';
import { extractProposedPlan, normalizeAgentPlan } from '../plan';

function validPlan(overrides: Record<string, unknown> = {}) {
  return {
    goal: '整理工作标签页',
    sites: ['example.com'],
    allowedTools: ['tab_search'],
    steps: [{ description: '查找工作标签页', tool: 'tab_search', sideEffect: 'none' }],
    expectedChanges: ['新增一个标签组'],
    ...overrides,
  };
}

describe('plan 分支覆盖', () => {
  it('extractProposedPlan 对失败或缺失结果返回 undefined', () => {
    expect(extractProposedPlan(undefined)).toBeUndefined();
    expect(extractProposedPlan({ success: false })).toBeUndefined();
    expect(extractProposedPlan({ success: true, data: { plan: { id: 1 } } })).toBeUndefined();
    expect(extractProposedPlan({ success: true, data: { plan: { id: 'p1' } } })).toEqual({
      id: 'p1',
    });
  });

  it('goal 非字符串时视为空并报错', () => {
    const result = normalizeAgentPlan(validPlan({ goal: 123 }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toContain('goal 不能为空');
  });

  it('步骤 description 非字符串时视为空并报错', () => {
    const result = normalizeAgentPlan(
      validPlan({
        steps: [{ description: 123, sideEffect: 'none' }],
        allowedTools: [],
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toContain('steps[0].description 不能为空');
  });

  it('仅由点号组成的站点归一化为空并报错', () => {
    const result = normalizeAgentPlan(validPlan({ sites: ['...'], allowedTools: [] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join('\n')).toContain('无法归一化');
  });
});

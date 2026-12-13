import { describe, expect, it } from 'vitest';
import { planCoversAction, planCoversSite, planCoversTool } from '../plan-policy';
import type { AgentPlan } from '../types/plan';

const plan: AgentPlan = {
  id: 'p1',
  goal: '整理',
  sites: ['example.com', 'http://localhost:3000'],
  allowedTools: ['tab_search', 'tab_group'],
  steps: [],
  expectedChanges: [],
  status: 'approved',
  createdAt: 1,
};

const site = (overrides: Partial<Parameters<typeof planCoversSite>[1]> = {}) => ({
  key: 'example.com',
  host: 'www.example.com',
  origin: 'https://www.example.com',
  scheme: 'https',
  ...overrides,
});

describe('plan-policy', () => {
  it('工具覆盖与站点覆盖', () => {
    expect(planCoversTool(plan, 'tab_search')).toBe(true);
    expect(planCoversTool(plan, 'tab_close')).toBe(false);
    expect(planCoversSite(plan, site())).toBe(true);
    expect(planCoversSite(plan, site({ key: 'other.com', host: 'other.com' }))).toBe(false);
  });

  it('支持 host 与精确 origin（localhost）', () => {
    expect(planCoversSite(plan, site({ key: 'example.com', host: 'example.com' }))).toBe(true);
    expect(
      planCoversSite(
        plan,
        site({
          key: 'http://localhost:3000',
          host: 'localhost',
          origin: 'http://localhost:3000',
          scheme: 'http',
        }),
      ),
    ).toBe(true);
  });

  it('非 approved 或已消费的计划不产生任何覆盖', () => {
    for (const status of ['proposed', 'amended', 'rejected'] as const) {
      const pending = { ...plan, status };
      expect(planCoversTool(pending, 'tab_search')).toBe(false);
      expect(planCoversSite(pending, site())).toBe(false);
      expect(planCoversAction(pending, 'tab_search', false, undefined)).toBe(false);
    }
    const consumed = { ...plan, consumedAt: 2 };
    expect(planCoversTool(consumed, 'tab_search')).toBe(false);
    expect(planCoversAction(consumed, 'tab_search', false, undefined)).toBe(false);
  });

  it('无站点 / 空计划不覆盖', () => {
    expect(planCoversSite(plan, undefined)).toBe(false);
    expect(planCoversSite(null, site())).toBe(false);
    expect(planCoversAction(null, 'tab_search', false, undefined)).toBe(false);
  });

  it('非 siteScoped 动作只看工具', () => {
    expect(planCoversAction(plan, 'tab_search', false, undefined)).toBe(true);
    expect(planCoversAction(plan, 'tab_group', true, site())).toBe(true);
    expect(
      planCoversAction(plan, 'tab_group', true, site({ key: 'other.com', host: 'other.com' })),
    ).toBe(false);
  });
});

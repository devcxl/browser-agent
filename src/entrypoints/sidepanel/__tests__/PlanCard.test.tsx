import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PlanCard } from '../components/PlanCard';
import { mockBrowserStorage } from './test-utils';
import type { AgentPlan } from '@/shared/types';

beforeEach(() => {
  mockBrowserStorage();
});

function makePlan(overrides: Partial<AgentPlan> = {}): AgentPlan {
  return {
    id: 'plan-1',
    goal: '整理工作标签页',
    sites: ['example.com', 'github.com'],
    allowedTools: ['tab_search', 'tab_group'],
    steps: [
      { description: '查找工作标签页', tool: 'tab_search', sideEffect: 'none' },
      { description: '创建分组', tool: 'tab_group', sideEffect: 'write', sites: ['example.com'] },
    ],
    expectedChanges: ['新增一个标签组'],
    risks: ['分组前请确认标签内容'],
    status: 'proposed',
    createdAt: 1,
    ...overrides,
  };
}

describe('PlanCard', () => {
  it('展示目标、站点、步骤、预期变更、风险与状态', () => {
    render(<PlanCard plan={makePlan()} />);

    expect(screen.getByTestId('plan-card')).toBeDefined();
    expect(screen.getByText('整理工作标签页')).toBeDefined();
    expect(screen.getAllByText('example.com').length).toBeGreaterThan(0);
    expect(screen.getAllByText('github.com').length).toBeGreaterThan(0);
    expect(screen.getByText('查找工作标签页')).toBeDefined();
    expect(screen.getByText('新增一个标签组')).toBeDefined();
    expect(screen.getByText('分组前请确认标签内容')).toBeDefined();
    expect(screen.getByTestId('plan-status').textContent).toContain('待审阅');
  });

  it('批准/拒绝回调更新状态', () => {
    const onChange = vi.fn();
    render(<PlanCard plan={makePlan()} onChange={onChange} />);

    fireEvent.click(screen.getByTestId('plan-approve'));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'approved' }));

    fireEvent.click(screen.getByTestId('plan-reject'));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'rejected' }));
  });

  it('删除步骤与只读开关产生 amended 计划', () => {
    const onChange = vi.fn();
    render(<PlanCard plan={makePlan()} onChange={onChange} />);

    fireEvent.click(screen.getByTestId('plan-delete-step-0'));
    const afterDelete = onChange.mock.calls.at(-1)![0] as AgentPlan;
    expect(afterDelete.status).toBe('amended');
    expect(afterDelete.steps).toHaveLength(1);
    expect(afterDelete.allowedTools).toEqual(['tab_group']);

    fireEvent.click(screen.getByTestId('plan-read-only'));
    const afterToggle = onChange.mock.calls.at(-1)![0] as AgentPlan;
    expect(afterToggle.readOnly).toBe(true);
    expect(afterToggle.status).toBe('amended');
  });

  it('只剩一步时不提供删除按钮，避免产生空计划', () => {
    render(
      <PlanCard
        plan={makePlan({ steps: [{ description: '唯一步骤', sideEffect: 'none' }] })}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('plan-delete-step-0')).toBeNull();
  });

  it('已消费的批准计划显示已使用', () => {
    render(<PlanCard plan={makePlan({ status: 'approved', consumedAt: 2 })} />);
    expect(screen.getByTestId('plan-status').textContent).toContain('已使用');
  });

  it('只读渲染（无 onChange）时不展示操作按钮', () => {
    render(<PlanCard plan={makePlan({ status: 'approved' })} />);
    expect(screen.queryByTestId('plan-approve')).toBeNull();
    expect(screen.queryByTestId('plan-reject')).toBeNull();
    expect(screen.queryByTestId('plan-delete-step-0')).toBeNull();
    expect(screen.getByTestId('plan-status').textContent).toContain('已批准');
  });

  it('目标与步骤按纯文本渲染，不注入 HTML', () => {
    const { container } = render(
      <PlanCard
        plan={makePlan({
          goal: '<img src=x onerror=alert(1)>',
          steps: [{ description: '<script>alert(1)</script>', sideEffect: 'none' }],
        })}
      />,
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeDefined();
    expect(screen.getByText('<script>alert(1)</script>')).toBeDefined();
  });
});

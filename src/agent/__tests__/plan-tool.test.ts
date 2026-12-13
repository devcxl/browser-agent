import { describe, expect, it } from 'vitest';
import { createTaskProposePlanTool } from '../plan-tool';
import { TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';

const validInput = {
  goal: '整理标签页',
  sites: ['example.com'],
  allowedTools: ['tab_search'],
  steps: [{ description: '查找', tool: 'tab_search', sideEffect: 'none' }],
  expectedChanges: ['无'],
};

describe('createTaskProposePlanTool', () => {
  it('合法计划返回归一化后的 plan，不执行任何浏览器动作', async () => {
    const tool = createTaskProposePlanTool() as unknown as {
      execute: (input: unknown) => Promise<{ success: boolean; data?: { plan?: unknown } }>;
    };
    const result = await tool.execute(validInput);

    expect(result.success).toBe(true);
    expect(result.data?.plan).toMatchObject({
      goal: '整理标签页',
      status: 'proposed',
      sites: ['example.com'],
    });
  });

  it('结构错误返回可修正的 error 与 errors 列表', async () => {
    const tool = createTaskProposePlanTool() as unknown as {
      execute: (input: unknown) => Promise<{
        success: boolean;
        error?: string;
        data?: { errors?: string[] };
      }>;
    };
    const result = await tool.execute({ ...validInput, goal: '' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('goal');
    expect(result.data?.errors).toEqual(expect.arrayContaining([expect.stringContaining('goal')]));
  });

  it('工具名固定为 task_propose_plan', () => {
    expect(TASK_PROPOSE_PLAN_TOOL_NAME).toBe('task_propose_plan');
  });
});

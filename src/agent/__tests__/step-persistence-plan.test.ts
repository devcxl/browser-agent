import { describe, expect, it, vi } from 'vitest';
import { persistStepMessages } from '../step-persistence';
import type { IConversationManager, StoredMessage } from '@/shared/types/conversation';
import type { AgentPlan } from '@/shared/types/plan';

function makeManager() {
  const addMessages = vi.fn(async () => undefined);
  const get = vi.fn(async () => undefined);
  return {
    addMessages,
    get,
    manager: { addMessages, get } as unknown as IConversationManager,
  };
}

const plan: AgentPlan = {
  id: 'plan-1',
  goal: '整理标签页',
  sites: ['example.com'],
  allowedTools: ['tab_search'],
  steps: [{ description: '查找', tool: 'tab_search', sideEffect: 'none' }],
  expectedChanges: ['无'],
  status: 'proposed',
  createdAt: 1,
};

describe('persistStepMessages：计划消息', () => {
  it('task_propose_plan 结果使用计划 ID 并附带 plan', async () => {
    const { addMessages, manager } = makeManager();
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'task_propose_plan', input: { goal: 'x' } }],
      toolResults: [{ toolCallId: 'tc-1', output: { success: true, data: { plan } } }],
    });

    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const resultRow = rows.find((row) => row.toolCallId === 'tc-1')!;
    expect(resultRow.id).toBe('plan-1');
    expect(resultRow.plan).toEqual(plan);
    expect(JSON.parse(resultRow.content)).toMatchObject({
      success: true,
      data: { planId: 'plan-1', goal: '整理标签页' },
    });
  });

  it('落库前用户已批准的计划状态与步骤被保留', async () => {
    const { addMessages, get, manager } = makeManager();
    const approved: AgentPlan = { ...plan, status: 'approved', steps: [] };
    get.mockResolvedValueOnce({ messages: [{ id: plan.id, plan: approved }] } as never);

    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'task_propose_plan', input: {} }],
      toolResults: [{ toolCallId: 'tc-1', output: { success: true, data: { plan } } }],
    });

    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const resultRow = rows.find((row) => row.toolCallId === 'tc-1')!;
    expect(resultRow.id).toBe(plan.id);
    expect(resultRow.plan).toEqual(approved);
  });

  it('普通工具结果仍使用独立 UUID，不带 plan', async () => {
    const { addMessages, manager } = makeManager();
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-2', toolName: 'tab_search', input: {} }],
      toolResults: [{ toolCallId: 'tc-2', output: { success: true, data: [] } }],
    });

    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const resultRow = rows.find((row) => row.toolCallId === 'tc-2')!;
    expect(resultRow.id).not.toBe('plan-1');
    expect(resultRow.plan).toBeUndefined();
  });
});

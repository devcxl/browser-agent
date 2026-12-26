import { describe, expect, it, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { GuardrailContext } from '@/shared/types/guardrail';
import type { Skill } from '@/shared/types/skill';
import { Guardrail } from '@/guardrail/guardrail';
import { createSkillRunTool } from '@/tools/skill-run-tool';
import { createToolApprovalHandler } from '../tool-approval';
import type { ToolApprovalRequest } from '../tool-loop-types';

function makeSkill(): Skill {
  return {
    id: 'skill-1',
    name: 'demo',
    description: 'demo',
    prompt: 'demo prompt',
    resources: [{ path: 'scripts/demo.js', content: `console.log('hi');` }],
    source: 'builtin:fun',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

function makeRegistry(tool: ToolDefinition): IToolRegistry {
  return {
    getTool: vi.fn().mockImplementation((name: string) => (name === tool.name ? tool : undefined)),
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: vi.fn().mockReturnValue([tool]),
    getToolsByCategory: vi.fn().mockReturnValue([]),
    unregisterCategory: vi.fn(),
    size: 1,
  };
}

function baseContext(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    providerId: 'p',
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    ...overrides,
  };
}

function setup(context: GuardrailContext = baseContext()) {
  const store = {
    getEnabled: vi.fn().mockResolvedValue([makeSkill()]),
    getContent: vi.fn(),
  };
  const tool = createSkillRunTool(store);
  const registry = makeRegistry(tool);
  const guardrail = new Guardrail(registry);
  const onRequestApproval = vi.fn().mockResolvedValue('approve');
  const handler = createToolApprovalHandler({
    guardrail,
    registry,
    getGuardrailContext: () => context,
    onRequestApproval,
  });
  const toolCall = {
    toolCall: { toolName: 'skill_run', input: { skill: 'demo', script: 'scripts/demo.js' } },
  };
  return { handler, onRequestApproval, toolCall };
}

const approvedPlan = {
  id: 'plan-1',
  goal: '运行技能脚本',
  sites: [],
  allowedTools: ['skill_run'],
  steps: [],
  expectedChanges: [],
  status: 'approved' as const,
  createdAt: 1,
};

describe('skill_run 操作审批语义', () => {
  it('普通模式每次调用都确认，并展示 high 风险与受影响脚本', async () => {
    const { handler, onRequestApproval, toolCall } = setup();

    await expect(handler(toolCall)).resolves.toEqual({ type: 'approved' });
    await expect(handler(toolCall)).resolves.toEqual({ type: 'approved' });

    expect(onRequestApproval).toHaveBeenCalledTimes(2);
    const request = onRequestApproval.mock.calls[0]?.[0] as ToolApprovalRequest;
    expect(request.toolName).toBe('skill_run');
    expect(request.riskLevel).toBe('high');
    expect(request.affectedObjects?.[0]).toMatchObject({
      type: 'script',
      title: expect.stringContaining('scripts/demo.js'),
    });
  });

  it('已批准计划覆盖 skill_run 也不免除 high 风险的逐次确认', async () => {
    const { handler, onRequestApproval, toolCall } = setup(baseContext({ approvedPlan }));

    await expect(handler(toolCall)).resolves.toEqual({ type: 'approved' });
    expect(onRequestApproval).toHaveBeenCalledTimes(1);
    const request = onRequestApproval.mock.calls[0]?.[0] as ToolApprovalRequest;
    expect(request.riskLevel).toBe('high');
  });

  it('YOLO 模式跳过确认直接批准', async () => {
    const { handler, onRequestApproval, toolCall } = setup(baseContext({ yoloMode: true }));

    await expect(handler(toolCall)).resolves.toEqual({ type: 'approved' });
    expect(onRequestApproval).not.toHaveBeenCalled();
  });

  it('只读模式允许执行（sideEffect none）但仍每次确认', async () => {
    const { handler, onRequestApproval, toolCall } = setup(baseContext({ readOnlyMode: true }));

    await expect(handler(toolCall)).resolves.toEqual({ type: 'approved' });
    await expect(handler(toolCall)).resolves.toEqual({ type: 'approved' });
    expect(onRequestApproval).toHaveBeenCalledTimes(2);
  });

  it('用户拒绝时返回拒绝原因', async () => {
    const { handler, onRequestApproval, toolCall } = setup();
    onRequestApproval.mockResolvedValue('deny');

    await expect(handler(toolCall)).resolves.toEqual({
      type: 'denied',
      reason: '用户拒绝了本次操作',
    });
  });
});

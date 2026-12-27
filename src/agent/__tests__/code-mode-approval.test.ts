import { describe, expect, it, vi } from 'vitest';
import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { IToolRegistry, ToolDefinition } from '@/shared/types/tool';
import { createToolApprovalHandler } from '../tool-approval';
import type { ToolApprovalRequest, ToolApprovalResponse } from '../tool-loop-types';

function makeTool(
  overrides: Partial<ToolDefinition> & Pick<ToolDefinition, 'name'>,
): ToolDefinition {
  return {
    description: overrides.name,
    schema: { type: 'object', properties: {} },
    category: 'tabs',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(async () => ({ success: true, data: null })),
    ...overrides,
  };
}

function setup(tools: ToolDefinition[]) {
  const registry: IToolRegistry = {
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: () => tools,
    getTool: (name: string) => tools.find((tool) => tool.name === name),
    getToolsByCategory: () => [],
    unregisterCategory: vi.fn(),
    clear: vi.fn(),
    size: tools.length,
  } as unknown as IToolRegistry;
  const context: GuardrailContext = {
    providerId: 'p',
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    readOnlyMode: false,
    suspiciousContentSeen: false,
    approvedPlan: null,
    handoverCancelled: false,
    runReadOnly: false,
  };
  const guardrail: IGuardrail = {
    check: vi.fn(async () => ({
      allowed: true,
      riskLevel: 'high',
      requiresPreflight: false,
      reason: '高风险操作',
      dataSensitivity: 'sensitive',
    })),
    filterResultForRemote: vi.fn((_tool, result) => result),
  } as unknown as IGuardrail;
  const onRequestApproval = vi.fn(
    async (_request: ToolApprovalRequest): Promise<ToolApprovalResponse> => 'approve',
  );
  return { registry, context, guardrail, onRequestApproval };
}

describe('code_run 审批预览', () => {
  it('为 code_run 生成代码预览与当前可调用只读工具清单', async () => {
    const tools = [
      makeTool({ name: 'code_run', category: 'system', riskLevel: 'high' }),
      makeTool({ name: 'tab_search' }),
      makeTool({ name: 'tab_close', sideEffect: 'write' }),
      makeTool({ name: 'skill_run', category: 'system' }),
    ];
    const { registry, context, guardrail, onRequestApproval } = setup(tools);
    const handler = createToolApprovalHandler({
      registry,
      guardrail,
      getGuardrailContext: () => context,
      onRequestApproval,
      listCodeModeTools: () => [tools[1]!],
    });

    await handler({
      toolCall: {
        toolName: 'code_run',
        input: { code: 'console.log(1)', timeoutMs: 999_999 },
      },
    });

    const request = onRequestApproval.mock.calls[0]?.[0];
    expect(request?.codePreview).toEqual({
      code: 'console.log(1)',
      sizeBytes: 14,
      timeoutMs: 60_000,
      tools: ['tab_search'],
      truncated: false,
    });
  });

  it('代码超过预览上限时截断并保留完整大小', async () => {
    const tools = [makeTool({ name: 'code_run', category: 'system', riskLevel: 'high' })];
    const { registry, context, guardrail, onRequestApproval } = setup(tools);
    const handler = createToolApprovalHandler({
      registry,
      guardrail,
      getGuardrailContext: () => context,
      onRequestApproval,
    });
    const code = 'x'.repeat(5000);

    await handler({ toolCall: { toolName: 'code_run', input: { code } } });

    const preview = onRequestApproval.mock.calls[0]?.[0]?.codePreview;
    expect(preview?.code).toHaveLength(4000);
    expect(preview?.sizeBytes).toBe(5000);
    expect(preview?.truncated).toBe(true);
    expect(preview?.tools).toEqual([]);
  });

  it('其他工具不生成代码预览', async () => {
    const tools = [
      makeTool({ name: 'tabs_remove', sideEffect: 'write' }),
      makeTool({ name: 'tab_search' }),
    ];
    const { registry, context, guardrail, onRequestApproval } = setup(tools);
    const handler = createToolApprovalHandler({
      registry,
      guardrail,
      getGuardrailContext: () => context,
      onRequestApproval,
    });
    await handler({ toolCall: { toolName: 'tabs_remove', input: { tabId: 1 } } });
    expect(onRequestApproval.mock.calls[0]?.[0]?.codePreview).toBeUndefined();
  });
});

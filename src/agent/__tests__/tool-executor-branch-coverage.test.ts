import { describe, expect, it, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { ToolResult } from '@/shared/types/tool';
import { DuplicateCallGuard } from '../duplicate-call-guard';
import { ToolExecutor, type AdapterTools } from '../tool-executor';

function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'page_click',
    description: 'click',
    schema: { type: 'object', properties: {} },
    category: 'page',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn().mockResolvedValue({ success: true, data: { ok: true } }),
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

function makeGuardrail(
  check: IGuardrail['check'] = vi.fn().mockResolvedValue({
    allowed: true,
    riskLevel: 'low',
    requiresPreflight: false,
    reason: '允许执行',
    dataSensitivity: 'low',
  }),
): IGuardrail {
  return {
    check,
    filterResultForRemote: vi.fn((_tool, result: ToolResult) => result),
  };
}

function makeRegistry(tools: ToolDefinition[]): IToolRegistry {
  const map = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    getTool: vi.fn((name: string) => map.get(name)),
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: vi.fn(() => tools),
    getToolsByCategory: vi.fn(() => []),
    unregisterCategory: vi.fn(),
    get size() {
      return tools.length;
    },
  };
}

function callTool(tools: AdapterTools, name: string, args: Record<string, unknown> = {}) {
  const tool = tools[name] as unknown as {
    execute: (args: unknown, options?: { toolCallId?: string }) => Promise<ToolResult>;
  };
  return tool.execute(args, { toolCallId: 'call-1' });
}

describe('ToolExecutor 分支覆盖', () => {
  it('运行级核验失败时优先返回原因（缺失时使用兜底文案）', async () => {
    const tool = makeTool();
    const verifyRunTool = vi
      .fn()
      .mockResolvedValueOnce({ valid: false, reason: '自定义拒绝原因' })
      .mockResolvedValueOnce({ valid: false });
    const guardrail = makeGuardrail();
    const executor = new ToolExecutor({
      registry: makeRegistry([tool]),
      guardrail,
      getGuardrailContext: () => makeContext(),
      duplicateGuard: new DuplicateCallGuard(),
      verifyRunTool,
    });

    const first = await callTool(executor.getTools(), 'page_click');
    expect(first).toMatchObject({ success: false, error: '自定义拒绝原因' });

    const second = await callTool(executor.getTools(), 'page_click');
    expect(second).toMatchObject({
      success: false,
      error: '运行级页面目标核验失败，已拒绝执行该工具',
    });
    expect(guardrail.check).not.toHaveBeenCalled();
  });

  it('guardrail 要求计划时通知 onPlanRequired', async () => {
    const tool = makeTool();
    const onPlanRequired = vi.fn();
    const guardrail = makeGuardrail(
      vi.fn().mockResolvedValue({
        allowed: false,
        riskLevel: 'low',
        requiresPreflight: false,
        reason: '需要计划',
        dataSensitivity: 'low',
        requiresPlan: true,
      }),
    );
    const executor = new ToolExecutor({
      registry: makeRegistry([tool]),
      guardrail,
      getGuardrailContext: () => makeContext(),
      duplicateGuard: new DuplicateCallGuard(),
      onPlanRequired,
    });

    const result = await callTool(executor.getTools(), 'page_click');
    expect(result).toMatchObject({ success: false, error: '需要计划' });
    expect(onPlanRequired).toHaveBeenCalledTimes(1);
  });

  it('绑定标签页时 schema 缺失或缺少 tabId 属性则保持原参数', async () => {
    const execute = vi.fn().mockResolvedValue({ success: true, data: {} });
    const tool = makeTool({ execute, schema: { type: 'object' } as never });
    const guardrail = makeGuardrail();
    const executor = new ToolExecutor({
      registry: makeRegistry([tool]),
      guardrail,
      getGuardrailContext: () => makeContext(),
      duplicateGuard: new DuplicateCallGuard(),
      getBoundTabId: () => 7,
    });

    const result = await callTool(executor.getTools(), 'page_click', { foo: 'bar' });
    expect(result.success).toBe(true);
    expect(execute).toHaveBeenCalledWith({ foo: 'bar' });

    const noTabIdTool = makeTool({
      execute: vi.fn().mockResolvedValue({ success: true, data: {} }),
      schema: { type: 'object', properties: { query: { type: 'string' } } },
    });
    const executor2 = new ToolExecutor({
      registry: makeRegistry([noTabIdTool]),
      guardrail,
      getGuardrailContext: () => makeContext(),
      duplicateGuard: new DuplicateCallGuard(),
      getBoundTabId: () => 7,
    });
    await callTool(executor2.getTools(), 'page_click', {});
    expect(noTabIdTool.execute).toHaveBeenCalledWith({});

    const withTabIdTool = makeTool({
      execute: vi.fn().mockResolvedValue({ success: true, data: {} }),
      schema: { type: 'object', properties: { tabId: { type: 'number' } } },
    });
    const executor3 = new ToolExecutor({
      registry: makeRegistry([withTabIdTool]),
      guardrail,
      getGuardrailContext: () => makeContext(),
      duplicateGuard: new DuplicateCallGuard(),
      getBoundTabId: () => 7,
    });
    await callTool(executor3.getTools(), 'page_click', {});
    expect(withTabIdTool.execute).toHaveBeenCalledWith({ tabId: 7 });
  });
});

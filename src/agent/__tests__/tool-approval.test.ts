import { describe, it, expect, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { IGuardrail, GuardrailCheck } from '@/shared/types/guardrail';
import type { SiteContext } from '@/shared/site';
import type { ToolApprovalRequest } from '../tool-loop-types';
import { createToolApprovalHandler } from '../tool-approval';

const siteA: SiteContext = {
  key: 'a.com',
  host: 'a.com',
  origin: 'https://a.com',
  scheme: 'https',
};
const siteB: SiteContext = {
  key: 'b.com',
  host: 'b.com',
  origin: 'https://b.com',
  scheme: 'https',
};

function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'page_read_many',
    description: 'read many',
    schema: { type: 'object', properties: {} },
    category: 'page',
    riskLevel: 'high',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
    execute: vi.fn(),
    ...overrides,
  };
}

function makeRegistry(tool: ToolDefinition | undefined): IToolRegistry {
  return {
    getTool: vi.fn().mockReturnValue(tool),
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: vi.fn().mockReturnValue(tool ? [tool] : []),
    getToolsByCategory: vi.fn().mockReturnValue([]),
    unregisterCategory: vi.fn(),
    size: tool ? 1 : 0,
  };
}

function makeGuardrail(check: GuardrailCheck): IGuardrail {
  return {
    check: vi.fn().mockResolvedValue(check),
    filterResultForRemote: vi.fn(),
  };
}

const baseCheck: GuardrailCheck = {
  allowed: true,
  riskLevel: 'high',
  requiresPreflight: true,
  reason: '高风险操作',
  dataSensitivity: 'sensitive',
};

describe('createToolApprovalHandler 多站点', () => {
  it('多目标 ask 合并为一次确认，sites 只含待确认站点且不伪装成单站点票据', async () => {
    const tool = makeTool({
      preflight: vi.fn().mockResolvedValue({
        affectedObjects: [
          { type: 'page', id: '1', title: 'One', url: 'https://a.com/' },
          { type: 'page', id: '2', title: 'Two', url: 'https://b.com/' },
        ],
        warnings: [],
      }),
    });
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false },
      sitePolicies: [
        { key: 'a.com', axis: 'read', decision: 'allow', fromPolicy: true },
        { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false, sensitive: true },
      ],
    });
    const onRequestApproval = vi.fn().mockResolvedValue('allow-once');
    let captured: ToolApprovalRequest | undefined;
    onRequestApproval.mockImplementation(async (request: ToolApprovalRequest) => {
      captured = request;
      return 'allow-once';
    });

    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval,
      resolveSite: vi.fn().mockReturnValue(siteA),
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'approved' });
    const [, , context] = vi.mocked(guardrail.check).mock.calls[0]!;
    expect(context.sites).toEqual([siteA, siteB]);
    expect(context.site).toBeUndefined();
    expect(captured?.site).toBeUndefined();
    expect(captured?.siteKey).toBeUndefined();
    // 已 allow 的 a.com 不进入站点决定列表，避免被本次 block/always-allow 改写。
    expect(captured?.sites).toEqual([
      { key: 'b.com', host: 'b.com', axis: 'read', sensitive: true },
    ]);
    // 全部目标仍通过 preflight affectedObjects 展示给用户。
    expect(captured?.affectedObjects).toHaveLength(2);
  });

  it('多目标全部 allow 时不再提供站点决定，只保留风险确认', async () => {
    const tool = makeTool();
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: null, axis: 'read', decision: 'allow', fromPolicy: true },
      sitePolicies: [
        { key: 'a.com', axis: 'read', decision: 'allow', fromPolicy: true },
        { key: 'b.com', axis: 'read', decision: 'allow', fromPolicy: true },
      ],
    });
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'approve';
      },
      resolveSite: vi.fn().mockReturnValue(siteA),
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(captured?.sites).toBeUndefined();
    expect(captured?.site).toBeUndefined();
  });

  it('多站点阻止决定原样返回，原因指向合并站点', async () => {
    const tool = makeTool();
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false },
      sitePolicies: [
        { key: 'a.com', axis: 'read', decision: 'allow', fromPolicy: true },
        { key: 'b.com', axis: 'read', decision: 'ask', fromPolicy: false },
      ],
    });
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: vi.fn().mockResolvedValue('block'),
      resolveSites: vi.fn().mockReturnValue([siteA, siteB]),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } },
    });

    expect(decision).toEqual({ type: 'denied', reason: '站点 b.com 已被用户阻止' });
  });

  it('缺少逐站点判定时用解析到的站点兜底', async () => {
    const tool = makeTool();
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: null, axis: 'read', decision: 'ask', fromPolicy: false },
    });
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'allow-once';
      },
      resolveSites: vi.fn().mockReturnValue([siteA, undefined]),
    });

    await handler({ toolCall: { toolName: 'page_read_many', input: { tabIds: [1, 2] } } });

    expect(captured?.sites).toEqual([
      { key: 'a.com', host: 'a.com', axis: 'read' },
      { key: null, axis: 'read' },
    ]);
  });

  it('站点无法解析时阻止/拒绝使用通用文案', async () => {
    const tool = makeTool();
    const context = () => ({
      providerId: 'p',
      isLocal: false,
      expertModeEnabled: false,
      expertSwitches: {},
      grantedPermissions: [],
      sensitiveDataGrants: {},
    });

    const blockHandler = createToolApprovalHandler({
      guardrail: makeGuardrail({
        ...baseCheck,
        sitePolicy: { key: null, axis: 'read', decision: 'ask', fromPolicy: false },
      }),
      registry: makeRegistry(tool),
      getGuardrailContext: context,
      onRequestApproval: vi.fn().mockResolvedValue('block'),
      resolveSites: vi.fn().mockReturnValue([undefined]),
    });
    const blocked = await blockHandler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1] } },
    });
    expect(blocked).toEqual({ type: 'denied', reason: '用户阻止了目标站点' });

    const denyHandler = createToolApprovalHandler({
      guardrail: makeGuardrail({
        ...baseCheck,
        sitePolicy: { key: null, axis: 'read', decision: 'ask', fromPolicy: false },
      }),
      registry: makeRegistry(tool),
      getGuardrailContext: context,
      onRequestApproval: vi.fn().mockResolvedValue('deny'),
      resolveSites: vi.fn().mockReturnValue([undefined]),
    });
    const denied = await denyHandler({
      toolCall: { toolName: 'page_read_many', input: { tabIds: [1] } },
    });
    expect(denied).toEqual({
      type: 'denied',
      reason: '用户拒绝了站点 （未知站点） 的本次操作',
    });
  });

  it('单站点工具不产生 sites 字段，保留 siteKey 票据语义', async () => {
    const tool = makeTool({
      name: 'page_read_content',
      schema: { type: 'object', properties: { tabId: { type: 'number' } } },
    });
    const guardrail = makeGuardrail({
      ...baseCheck,
      sitePolicy: { key: 'a.com', axis: 'read', decision: 'ask', fromPolicy: false },
    });
    let captured: ToolApprovalRequest | undefined;
    const handler = createToolApprovalHandler({
      guardrail,
      registry: makeRegistry(tool),
      getGuardrailContext: () => ({
        providerId: 'p',
        isLocal: false,
        expertModeEnabled: false,
        expertSwitches: {},
        grantedPermissions: [],
        sensitiveDataGrants: {},
      }),
      onRequestApproval: async (request) => {
        captured = request;
        return 'allow-once';
      },
      resolveSite: vi.fn().mockReturnValue(siteA),
    });

    const decision = await handler({
      toolCall: { toolName: 'page_read_content', input: { tabId: 1 } },
    });

    expect(decision).toEqual({ type: 'approved' });
    expect(captured?.siteKey).toBe('a.com');
    expect(captured?.site).toMatchObject({ key: 'a.com', axis: 'read' });
    expect(captured?.sites).toBeUndefined();
  });
});

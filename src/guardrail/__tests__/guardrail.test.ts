import { describe, it, expect, vi } from 'vitest';
import type { IToolRegistry, ToolDefinition, ToolResult } from '../../registry/types';
import type { GuardrailContext } from '../../shared/types/guardrail';
import { Guardrail } from '../guardrail';

const PROVIDER_ID = 'test-provider';
const GRANTED = { [PROVIDER_ID]: { grantedAt: 1 } };

function createMockRegistry(getTool: (name: string) => ToolDefinition | undefined): IToolRegistry {
  return {
    getTool,
    register: vi.fn(),
    registerAll: vi.fn(),
    getAllTools: vi.fn(),
    getToolsByCategory: vi.fn(),
    unregisterCategory: vi.fn(),
    size: 0,
  };
}

function makeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'test_tool',
    description: 'Test tool',
    schema: { type: 'object', properties: {} },
    category: 'tabs',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(),
    ...overrides,
  };
}

function makeContext(overrides: Partial<GuardrailContext> = {}): GuardrailContext {
  return {
    providerId: PROVIDER_ID,
    isLocal: false,
    expertModeEnabled: false,
    expertSwitches: {},
    grantedPermissions: [],
    sensitiveDataGrants: {},
    ...overrides,
  };
}

/** 计划批准相关的测试用已批准计划：覆盖指定工具与站点。 */
function approvedPlan(
  tools: string[] = ['test_tool'],
  sites: string[] = [],
): NonNullable<GuardrailContext['approvedPlan']> {
  return {
    id: 'plan-test',
    goal: '测试计划',
    sites,
    allowedTools: tools,
    steps: [],
    expectedChanges: [],
    status: 'approved',
    createdAt: 1,
  };
}

describe('Guardrail', () => {
  describe('check()', () => {
    it('场景1: low 风险直接放行', async () => {
      const tool = makeTool({ riskLevel: 'low' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext());

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(false);
      expect(result.riskLevel).toBe('low');
    });

    it('场景2: medium 风险放行', async () => {
      const tool = makeTool({ riskLevel: 'medium' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext());

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(false);
    });

    it('场景3: high + 远程 → requiresPreflight', async () => {
      const tool = makeTool({ riskLevel: 'high' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext({ isLocal: false }));

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
    });

    it('场景4: high + 本地连接 → 仍 requiresPreflight（连接类型不参与审批）', async () => {
      const tool = makeTool({ riskLevel: 'high' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext({ isLocal: true }));

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
      expect(result.reason).toBe('高风险操作');
    });

    it('场景5: critical + Expert Mode → allowed true', async () => {
      const tool = makeTool({ riskLevel: 'critical' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ expertModeEnabled: true }),
      );

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
    });

    it('场景6: critical + !Expert Mode → allowed false', async () => {
      const tool = makeTool({ riskLevel: 'critical' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ expertModeEnabled: false }),
      );

      expect(result.allowed).toBe(false);
      expect(result.requiresPreflight).toBe(false);
    });

    it('场景6b: critical + expertSwitch 未开启 → allowed false', async () => {
      const tool = makeTool({ riskLevel: 'critical', expertSwitch: 'debugger' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ expertModeEnabled: true, expertSwitches: { debugger: false } }),
      );

      expect(result.allowed).toBe(false);
      expect(result.requiresPreflight).toBe(false);
      expect(result.reason).toContain('Critical 操作需要开启 Expert API: debugger');
    });

    it('场景6c: 未识别 riskLevel 按 critical 处理（fail closed）', async () => {
      const tool = makeTool({ riskLevel: 'unknown-level' as ToolDefinition['riskLevel'] });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext());

      expect(result.allowed).toBe(false);
      expect(result.riskLevel).toBe('critical');
      expect(result.requiresPreflight).toBe(false);
      expect(result.reason).toContain('Expert Mode');
    });

    it('场景7: expertOnly + !Expert Mode → allowed false', async () => {
      const tool = makeTool({ riskLevel: 'low', expertOnly: true });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ expertModeEnabled: false }),
      );

      expect(result.allowed).toBe(false);
      expect(result.riskLevel).toBe('critical');
    });

    it('场景8: 未知工具 → allowed false', async () => {
      const registry = createMockRegistry(() => undefined);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('nonexistent', {}, makeContext());

      expect(result.allowed).toBe(false);
      expect(result.riskLevel).toBe('critical');
      expect(result.reason).toContain('未知工具');
    });

    it('场景8b: expertOnly + expertSwitch 未开启 → allowed false', async () => {
      const tool = makeTool({ riskLevel: 'low', expertOnly: true, expertSwitch: 'debugger' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ expertModeEnabled: true, expertSwitches: { debugger: false } }),
      );

      expect(result.allowed).toBe(false);
      expect(result.riskLevel).toBe('critical');
      expect(result.reason).toContain('需要开启 Expert API: debugger');
    });

    it('场景8c: 缺少可选权限 → allowed false', async () => {
      const tool = makeTool({ category: 'management', riskLevel: 'medium' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ grantedPermissions: ['tabs'] }),
      );

      expect(result.allowed).toBe(false);
      expect(result.riskLevel).toBe('medium');
      expect(result.reason).toContain('需要额外权限');
      expect(result.reason).toContain('management');
    });

    it('场景8d: 无缺省权限需求的分类（debugger）在无授权时放行', async () => {
      const tool = makeTool({ category: 'debugger', riskLevel: 'high' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ grantedPermissions: ['debugger'] }),
      );

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
    });

    it('只读模式拒绝 sideEffect=write 的工具，即使风险等级允许', async () => {
      const tool = makeTool({ riskLevel: 'low', sideEffect: 'write' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext({ readOnlyMode: true }));

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('只读模式');
    });

    it('只读模式放行 sideEffect=none 的工具', async () => {
      const tool = makeTool({ riskLevel: 'high', sideEffect: 'none' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check('test_tool', {}, makeContext({ readOnlyMode: true }));

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
    });

    it('非只读模式不改变 write 工具的原有审批行为', async () => {
      const tool = makeTool({ riskLevel: 'low', sideEffect: 'write' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ readOnlyMode: false, approvedPlan: approvedPlan() }),
      );

      expect(result.allowed).toBe(true);
    });

    it('接管取消/超时后拒绝变更类工具，即使计划已批准', async () => {
      const tool = makeTool({ riskLevel: 'low', sideEffect: 'write' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ handoverCancelled: true, approvedPlan: approvedPlan() }),
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('接管');
    });

    it('接管取消/超时后仍放行只读工具', async () => {
      const tool = makeTool({ riskLevel: 'high', sideEffect: 'none' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ handoverCancelled: true }),
      );

      expect(result.allowed).toBe(true);
    });

    it('接管完成后不留下任何放行状态（接管不是批准）', async () => {
      const tool = makeTool({ riskLevel: 'high', sideEffect: 'write' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({ approvedPlan: approvedPlan() }),
      );

      // high 风险仍需确认，接管完成不会降低确认要求
      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
      expect(result.requiresConfirmation).toBeUndefined();
    });
  });

  describe('check() 站点策略', () => {
    const site = {
      key: 'example.com',
      host: 'www.example.com',
      origin: 'https://www.example.com',
      scheme: 'https',
    };

    it('siteScoped 但没有站点上下文时 fail closed 为 ask（无 always-allow 键）', async () => {
      const tool = makeTool({ siteScoped: true });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check('test_tool', {}, makeContext());

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({
        key: null,
        axis: 'read',
        decision: 'ask',
        fromPolicy: false,
      });
    });

    it('未知 http(s) 站点 ask，sideEffect=none 使用 read 轴', async () => {
      const tool = makeTool({ siteScoped: true, sideEffect: 'none' });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check('test_tool', {}, makeContext({ site }));

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({
        key: 'example.com',
        axis: 'read',
        decision: 'ask',
      });
    });

    it('用户允许读取时不阻止只读工具，但写工具仍按 act 轴询问', async () => {
      const sitePolicy = {
        version: 1 as const,
        sites: { 'example.com': { read: 'allow' as const, act: 'ask' as const, updatedAt: 1 } },
      };
      const readTool = makeTool({ siteScoped: true, sideEffect: 'none' });
      const readResult = await new Guardrail(createMockRegistry(() => readTool)).check(
        'test_tool',
        {},
        makeContext({ site, sitePolicy }),
      );
      expect(readResult.allowed).toBe(true);
      expect(readResult.sitePolicy).toMatchObject({ decision: 'allow', fromPolicy: true });

      const writeTool = makeTool({ siteScoped: true, sideEffect: 'navigation' });
      const writeResult = await new Guardrail(createMockRegistry(() => writeTool)).check(
        'test_tool',
        {},
        makeContext({ site, sitePolicy }),
      );
      expect(writeResult.allowed).toBe(true);
      expect(writeResult.sitePolicy).toMatchObject({ axis: 'act', decision: 'ask' });
    });

    it('includeSnapshot 需要同站点 read 轴显式允许，act=allow 不能夹带读取', async () => {
      const tool = makeTool({
        name: 'page_click',
        sideEffect: 'write',
        riskLevel: 'low',
        siteScoped: true,
      });
      const guardrail = new Guardrail(createMockRegistry(() => tool));
      const plan = approvedPlan(['page_click'], ['example.com']);
      const checkWith = (read: 'allow' | 'ask' | 'block') =>
        guardrail.check(
          'page_click',
          { includeSnapshot: true },
          makeContext({
            site,
            approvedPlan: plan,
            sitePolicy: {
              version: 1,
              sites: { 'example.com': { read, act: 'allow', updatedAt: 1 } },
            },
          }),
        );

      const blocked = await checkWith('block');
      expect(blocked.allowed).toBe(false);
      expect(blocked.reason).toContain('includeSnapshot');
      expect(blocked.reason).toContain('阻止');

      const asked = await checkWith('ask');
      expect(asked.allowed).toBe(false);
      expect(asked.reason).toContain('显式允许读取');

      const allowed = await checkWith('allow');
      expect(allowed.allowed).toBe(true);

      // 没有站点上下文时读取策略无法允许（fail closed），提示不能拼接出伪造站点键
      const unresolved = await guardrail.check(
        'page_click',
        { includeSnapshot: true },
        makeContext({ sitePolicy: { version: 1, sites: {} } }),
      );
      expect(unresolved.allowed).toBe(false);
      expect(unresolved.reason).toContain('includeSnapshot');
      expect(unresolved.reason).toContain('未知');
    });

    it('站点 block 直接拒绝，即使风险等级只是 low', async () => {
      const tool = makeTool({ siteScoped: true, riskLevel: 'low' });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          site,
          sitePolicy: {
            version: 1,
            sites: { 'example.com': { read: 'block', act: 'block', updatedAt: 1 } },
          },
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('example.com');
      expect(result.sitePolicy).toMatchObject({ decision: 'block', fromPolicy: true });
    });

    it('非 http(s) 站点未保存策略时默认 block', async () => {
      const tool = makeTool({ siteScoped: true });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          site: { key: 'file:///tmp/a.html', host: '', origin: 'file://', scheme: 'file' },
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.sitePolicy?.decision).toBe('block');
    });

    it('非 siteScoped 工具跳过站点策略', async () => {
      const tool = makeTool({ siteScoped: false });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          site,
          sitePolicy: {
            version: 1,
            sites: { 'example.com': { read: 'block', act: 'block', updatedAt: 1 } },
          },
        }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toBeUndefined();
    });

    it('只读模式优先于站点 allow', async () => {
      const tool = makeTool({ siteScoped: true, sideEffect: 'write' });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          readOnlyMode: true,
          site,
          sitePolicy: {
            version: 1,
            sites: { 'example.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
          },
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('只读模式');
    });

    it('站点 allow 不替代 critical 操作的 Expert Mode 门槛', async () => {
      const tool = makeTool({ siteScoped: true, riskLevel: 'critical', sideEffect: 'write' });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          site,
          sitePolicy: {
            version: 1,
            sites: { 'example.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
          },
          approvedPlan: approvedPlan(['test_tool'], ['example.com']),
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('Expert Mode');
      expect(result.sitePolicy).toMatchObject({ decision: 'allow' });
    });

    it('敏感站点即使保存 allow 也回到 ask，并带 sensitive 标记', async () => {
      const sensitiveSite = {
        key: 'google.com',
        host: 'mail.google.com',
        origin: 'https://mail.google.com',
        scheme: 'https',
      };
      const tool = makeTool({ siteScoped: true, sideEffect: 'write' });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          site: sensitiveSite,
          sitePolicy: {
            version: 1,
            sites: { 'google.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
          },
          approvedPlan: approvedPlan(['test_tool'], ['google.com']),
        }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({ decision: 'ask', sensitive: true });
    });

    it('敏感站点默认 block 非 http(s) 时保持 block', async () => {
      const tool = makeTool({ siteScoped: true });
      const guardrail = new Guardrail(createMockRegistry(() => tool));

      const result = await guardrail.check(
        'test_tool',
        {},
        makeContext({
          site: { key: 'file:///tmp/a.html', host: '', origin: 'file://', scheme: 'file' },
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.sitePolicy?.sensitive).toBeUndefined();
    });

    it('可疑内容出现后 write/destructive 强制确认，navigation 不受影响', async () => {
      const writeTool = makeTool({ riskLevel: 'high', sideEffect: 'write' });
      const writeResult = await new Guardrail(createMockRegistry(() => writeTool)).check(
        'test_tool',
        {},
        makeContext({ suspiciousContentSeen: true, approvedPlan: approvedPlan() }),
      );
      expect(writeResult.allowed).toBe(true);
      expect(writeResult.requiresConfirmation).toBe(true);
      expect(writeResult.reason).toContain('可疑');

      const navTool = makeTool({ riskLevel: 'low', sideEffect: 'navigation' });
      const navResult = await new Guardrail(createMockRegistry(() => navTool)).check(
        'test_tool',
        {},
        makeContext({ suspiciousContentSeen: true, approvedPlan: approvedPlan() }),
      );
      expect(navResult.requiresConfirmation).toBeUndefined();

      const readTool = makeTool({ riskLevel: 'low', sideEffect: 'none' });
      const readResult = await new Guardrail(createMockRegistry(() => readTool)).check(
        'test_tool',
        {},
        makeContext({ suspiciousContentSeen: true, approvedPlan: approvedPlan() }),
      );
      expect(readResult.requiresConfirmation).toBeUndefined();

      const mediumTool = makeTool({ riskLevel: 'medium', sideEffect: 'write' });
      const mediumResult = await new Guardrail(createMockRegistry(() => mediumTool)).check(
        'test_tool',
        {},
        makeContext({ suspiciousContentSeen: true, approvedPlan: approvedPlan() }),
      );
      // 计划覆盖的 medium 动作豁免可疑强制确认
      expect(mediumResult.requiresConfirmation).toBeUndefined();
      expect(mediumResult.reason).toContain('中风险操作');
    });

    it('可疑内容不绕过只读模式与 critical Expert 门槛', async () => {
      const writeTool = makeTool({ sideEffect: 'write' });
      const readOnly = await new Guardrail(createMockRegistry(() => writeTool)).check(
        'test_tool',
        {},
        makeContext({
          readOnlyMode: true,
          suspiciousContentSeen: true,
          approvedPlan: approvedPlan(),
        }),
      );
      expect(readOnly.allowed).toBe(false);

      const criticalTool = makeTool({ riskLevel: 'critical', sideEffect: 'write' });
      const critical = await new Guardrail(createMockRegistry(() => criticalTool)).check(
        'test_tool',
        {},
        makeContext({ suspiciousContentSeen: true, approvedPlan: approvedPlan() }),
      );
      expect(critical.allowed).toBe(false);
      expect(critical.reason).toContain('Expert Mode');
    });
  });

  describe('check() 计划批准', () => {
    const site = {
      key: 'example.com',
      host: 'www.example.com',
      origin: 'https://www.example.com',
      scheme: 'https',
    };
    const plan = {
      id: 'plan-1',
      goal: '整理',
      sites: ['example.com'],
      allowedTools: ['test_tool'],
      steps: [],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };

    it('计划覆盖的 medium + 可疑内容不再强制确认', async () => {
      const tool = makeTool({ riskLevel: 'medium', sideEffect: 'write', siteScoped: true });
      const result = await new Guardrail(createMockRegistry(() => tool)).check(
        'test_tool',
        {},
        makeContext({ site, suspiciousContentSeen: true, approvedPlan: plan }),
      );

      expect(result.allowed).toBe(true);
      expect(result.requiresConfirmation).toBeUndefined();
    });

    it('计划覆盖的站点 ask 转为 run 级 allow', async () => {
      const tool = makeTool({ siteScoped: true, sideEffect: 'write' });
      const result = await new Guardrail(createMockRegistry(() => tool)).check(
        'test_tool',
        {},
        makeContext({ site, approvedPlan: plan }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({ decision: 'allow', viaPlan: true });
    });

    it('敏感站点与用户 block 不被计划覆盖', async () => {
      const sensitiveSite = {
        key: 'google.com',
        host: 'mail.google.com',
        origin: 'https://mail.google.com',
        scheme: 'https',
      };
      const tool = makeTool({ siteScoped: true, sideEffect: 'write' });
      const sensitivePlan = { ...plan, sites: ['google.com'] };

      const sensitive = await new Guardrail(createMockRegistry(() => tool)).check(
        'test_tool',
        {},
        makeContext({ site: sensitiveSite, approvedPlan: sensitivePlan }),
      );
      expect(sensitive.sitePolicy).toMatchObject({ decision: 'ask', sensitive: true });

      const blockedPlan = { ...plan, sites: ['example.com'] };
      const blocked = await new Guardrail(createMockRegistry(() => tool)).check(
        'test_tool',
        {},
        makeContext({
          site,
          approvedPlan: blockedPlan,
          sitePolicy: {
            version: 1,
            sites: { 'example.com': { read: 'block', act: 'block', updatedAt: 1 } },
          },
        }),
      );
      expect(blocked.allowed).toBe(false);
      expect(blocked.reason).toContain('站点策略阻止');
    });

    it('计划外工具/站点漂移直接拒绝', async () => {
      const tool = makeTool({ name: 'other_tool', sideEffect: 'write', siteScoped: false });
      const toolDrift = await new Guardrail(createMockRegistry(() => tool)).check(
        'other_tool',
        {},
        makeContext({ approvedPlan: plan }),
      );
      expect(toolDrift.allowed).toBe(false);
      expect(toolDrift.planDrift).toEqual({ type: 'tool', value: 'other_tool' });

      const siteTool = makeTool({ sideEffect: 'write', siteScoped: true });
      const siteDrift = await new Guardrail(createMockRegistry(() => siteTool)).check(
        'test_tool',
        {},
        makeContext({
          site: { ...site, key: 'other.com', host: 'other.com' },
          approvedPlan: plan,
        }),
      );
      expect(siteDrift.allowed).toBe(false);
      expect(siteDrift.planDrift).toEqual({ type: 'site', value: 'other.com' });
    });

    it('high 计划内动作仍要求逐次确认', async () => {
      const tool = makeTool({ riskLevel: 'high', sideEffect: 'write', siteScoped: true });
      const result = await new Guardrail(createMockRegistry(() => tool)).check(
        'test_tool',
        {},
        makeContext({ site, approvedPlan: plan, suspiciousContentSeen: true }),
      );

      expect(result.allowed).toBe(true);
      expect(result.requiresPreflight).toBe(true);
      expect(result.requiresConfirmation).toBe(true);
    });

    it('只读/导航动作不触发计划漂移', async () => {
      const readTool = makeTool({ sideEffect: 'none', siteScoped: true });
      const navTool = makeTool({ sideEffect: 'navigation', siteScoped: false });
      for (const tool of [readTool, navTool]) {
        const result = await new Guardrail(createMockRegistry(() => tool)).check(
          'not_in_plan',
          {},
          makeContext({ site, approvedPlan: plan }),
        );
        expect(result.allowed).toBe(true);
        expect(result.planDrift).toBeUndefined();
      }
    });

    it('无已批准计划时 write/destructive 被硬门槛拦截', async () => {
      const writeTool = makeTool({ riskLevel: 'high', sideEffect: 'write' });
      const denied = await new Guardrail(createMockRegistry(() => writeTool)).check(
        'test_tool',
        {},
        makeContext(),
      );
      expect(denied.allowed).toBe(false);
      expect(denied.requiresPlan).toBe(true);
      expect(denied.reason).toContain('task_propose_plan');

      const destructiveTool = makeTool({ sideEffect: 'destructive' });
      const destructive = await new Guardrail(createMockRegistry(() => destructiveTool)).check(
        'test_tool',
        {},
        makeContext(),
      );
      expect(destructive.requiresPlan).toBe(true);
    });

    it('只读/导航动作不受计划硬门槛影响', async () => {
      for (const sideEffect of ['none', 'navigation'] as const) {
        const tool = makeTool({ sideEffect });
        const result = await new Guardrail(createMockRegistry(() => tool)).check(
          'test_tool',
          {},
          makeContext(),
        );
        expect(result.allowed).toBe(true);
        expect(result.requiresPlan).toBeUndefined();
      }
    });

    it('计划只读执行拒绝变更工具', async () => {
      const readOnlyPlan = { ...plan, readOnly: true };
      const writeTool = makeTool({ sideEffect: 'write', siteScoped: true });
      const result = await new Guardrail(createMockRegistry(() => writeTool)).check(
        'test_tool',
        {},
        makeContext({ site, approvedPlan: readOnlyPlan }),
      );
      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('只读');

      const readTool = makeTool({ sideEffect: 'none', siteScoped: true });
      const read = await new Guardrail(createMockRegistry(() => readTool)).check(
        'test_tool',
        {},
        makeContext({ site, approvedPlan: readOnlyPlan }),
      );
      expect(read.allowed).toBe(true);
    });
  });

  describe('check() 多目标站点策略', () => {
    const siteA = {
      key: 'a.com',
      host: 'a.com',
      origin: 'https://a.com',
      scheme: 'https',
    };
    const siteB = {
      key: 'b.com',
      host: 'b.com',
      origin: 'https://b.com',
      scheme: 'https',
    };
    const multiTool = makeTool({ siteScoped: true, sideEffect: 'none', riskLevel: 'high' });

    it('任一目标 block 即整体拒绝，并保留每个站点的判定', async () => {
      const result = await new Guardrail(createMockRegistry(() => multiTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, siteB],
          sitePolicy: {
            version: 1,
            sites: {
              'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
              'b.com': { read: 'block', act: 'block', updatedAt: 1 },
            },
          },
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('b.com');
      expect(result.sitePolicy).toMatchObject({ decision: 'block', key: 'b.com' });
      expect(result.sitePolicies).toHaveLength(2);
      expect(result.sitePolicies?.[0]).toMatchObject({ key: 'a.com', decision: 'allow' });
      expect(result.sitePolicies?.[1]).toMatchObject({ key: 'b.com', decision: 'block' });
    });

    it('一个站点的 allow 不会覆盖另一个站点的 ask', async () => {
      const result = await new Guardrail(createMockRegistry(() => multiTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, siteB],
          sitePolicy: {
            version: 1,
            sites: { 'a.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
          },
        }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({ decision: 'ask', key: 'b.com' });
      expect(result.sitePolicies?.map((verdict) => verdict.decision)).toEqual(['allow', 'ask']);
    });

    it('全部目标 allow 才得到 allow', async () => {
      const result = await new Guardrail(createMockRegistry(() => multiTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, siteB],
          sitePolicy: {
            version: 1,
            sites: {
              'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
              'b.com': { read: 'allow', act: 'allow', updatedAt: 1 },
            },
          },
        }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({ decision: 'allow', fromPolicy: true });
      expect(result.sitePolicy?.viaPlan).toBeUndefined();
    });

    it('计划覆盖全部目标站点时 ask 转为 run 级 allow', async () => {
      const result = await new Guardrail(createMockRegistry(() => multiTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, siteB],
          approvedPlan: approvedPlan(['test_tool'], ['a.com', 'b.com']),
        }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({ decision: 'allow', viaPlan: true });
      // 逐站点结论必须同步改写，否则审批层会按索引再次要求站点确认。
      expect(result.sitePolicies?.map((verdict) => [verdict.decision, verdict.viaPlan])).toEqual([
        ['allow', true],
        ['allow', true],
      ]);
    });

    it('计划只覆盖部分站点时只放宽覆盖站点，未覆盖站点仍 ask', async () => {
      const result = await new Guardrail(createMockRegistry(() => multiTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, siteB],
          approvedPlan: approvedPlan(['test_tool'], ['a.com']),
        }),
      );

      expect(result.allowed).toBe(true);
      // 整体仍需要一次站点确认，但只为未覆盖的 b.com 询问。
      expect(result.sitePolicy).toMatchObject({ decision: 'ask', key: 'b.com' });
      expect(result.sitePolicy?.viaPlan).toBeUndefined();
      expect(
        result.sitePolicies?.map((verdict) => [verdict.key, verdict.decision, verdict.viaPlan]),
      ).toEqual([
        ['a.com', 'allow', true],
        ['b.com', 'ask', undefined],
      ]);
    });

    it('任一目标无法解析时 fail closed 为 ask', async () => {
      const result = await new Guardrail(createMockRegistry(() => multiTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, undefined],
          sitePolicy: {
            version: 1,
            sites: { 'a.com': { read: 'allow', act: 'allow', updatedAt: 1 } },
          },
        }),
      );

      expect(result.allowed).toBe(true);
      expect(result.sitePolicy).toMatchObject({ decision: 'ask', key: null });
      expect(result.sitePolicies?.[1]).toMatchObject({ key: null, decision: 'ask' });
    });

    it('多目标变更动作的计划漂移要求覆盖全部站点', async () => {
      const writeTool = makeTool({
        name: 'test_tool',
        siteScoped: true,
        sideEffect: 'write',
        riskLevel: 'medium',
      });
      const result = await new Guardrail(createMockRegistry(() => writeTool)).check(
        'test_tool',
        {},
        makeContext({
          sites: [siteA, siteB],
          approvedPlan: approvedPlan(['test_tool'], ['a.com']),
        }),
      );

      expect(result.allowed).toBe(false);
      expect(result.planDrift).toEqual({ type: 'site', value: 'b.com' });
    });
  });

  describe('filterResultForRemote()', () => {
    const defaultResult: ToolResult = { success: true, data: { url: 'https://example.com' } };

    it('场景9: dataSensitivity low → 原样返回', () => {
      const tool = makeTool({ resultSensitivity: 'low' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = guardrail.filterResultForRemote(tool, defaultResult, makeContext());

      expect(result).toEqual(defaultResult);
    });

    it('场景10: sensitive + 无授权 → 错误', () => {
      const tool = makeTool({ resultSensitivity: 'sensitive' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = guardrail.filterResultForRemote(tool, defaultResult, makeContext());

      expect(result.success).toBe(false);
      expect(result.error).toContain('敏感数据');
    });

    it('场景10b: sensitive + 其他 Provider 的授权 → 仍拒绝', () => {
      const tool = makeTool({ resultSensitivity: 'sensitive' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const context = makeContext({
        sensitiveDataGrants: { 'another-provider': { grantedAt: 1 } },
      });

      const result = guardrail.filterResultForRemote(tool, defaultResult, context);

      expect(result.success).toBe(false);
      expect(result.error).toContain('敏感数据');
    });

    it('场景11: sensitive + 有授权 → 保留 sensitive 字段，只剥离 critical 字段', () => {
      const tool = makeTool({ resultSensitivity: 'sensitive' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const resultWithMap: ToolResult = {
        success: true,
        data: { url: 'https://example.com', title: 'hello', secret: 'abc123' },
        sensitivityMap: { url: 'low', title: 'sensitive', secret: 'critical' },
      };
      const context = makeContext({
        isLocal: false,
        sensitiveDataGrants: GRANTED,
      });

      const result = guardrail.filterResultForRemote(tool, resultWithMap, context);

      expect(result.success).toBe(true);
      expect((result.data as Record<string, unknown>).url).toBe('https://example.com');
      expect((result.data as Record<string, unknown>).title).toBe('hello');
      expect((result.data as Record<string, unknown>).secret).toBe('[critical data filtered]');
    });

    it('场景12: critical + 远程 → 错误（即使有授权）', () => {
      const tool = makeTool({ resultSensitivity: 'critical' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const context = makeContext({ sensitiveDataGrants: GRANTED });

      const result = guardrail.filterResultForRemote(tool, defaultResult, context);

      expect(result.success).toBe(false);
      expect(result.error).toContain('关键数据禁止发送');
    });

    it('场景13: critical + 本地 → 原样返回', () => {
      const tool = makeTool({ resultSensitivity: 'critical' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);

      const result = guardrail.filterResultForRemote(
        tool,
        defaultResult,
        makeContext({ isLocal: true }),
      );

      expect(result).toEqual(defaultResult);
    });

    it('失败结果应直接返回不做过滤', () => {
      const tool = makeTool({ resultSensitivity: 'critical' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const failedResult: ToolResult = { success: false, error: 'something broke' };

      const result = guardrail.filterResultForRemote(tool, failedResult, makeContext());

      expect(result).toEqual(failedResult);
    });

    it('无 data 的结果应直接返回', () => {
      const tool = makeTool({ resultSensitivity: 'critical' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const result: ToolResult = { success: true };

      const filtered = guardrail.filterResultForRemote(tool, result, makeContext());

      expect(filtered).toEqual(result);
    });

    it('sensitive + 有授权 + 无 sensitivityMap → 原样返回', () => {
      const tool = makeTool({ resultSensitivity: 'sensitive' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const result: ToolResult = { success: true, data: { url: 'https://example.com' } };

      const filtered = guardrail.filterResultForRemote(
        tool,
        result,
        makeContext({ sensitiveDataGrants: GRANTED }),
      );

      expect(filtered).toEqual(result);
    });

    it('sensitivityMap 未列出的字段按 sensitive 处理，授权后原样返回', () => {
      const tool = makeTool({ resultSensitivity: 'sensitive' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const result: ToolResult = {
        success: true,
        data: { visible: 'kept', hidden: 'value' },
        sensitivityMap: { visible: 'low' },
      };

      const filtered = guardrail.filterResultForRemote(
        tool,
        result,
        makeContext({ sensitiveDataGrants: GRANTED }),
      );

      const data = filtered.data as Record<string, unknown>;
      expect(data.visible).toBe('kept');
      expect(data.hidden).toBe('value');
    });

    it('低敏感工具结果中的 critical 字段在远程下仍被剥离', () => {
      const tool = makeTool({ resultSensitivity: 'low' });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const result: ToolResult = {
        success: true,
        data: { url: 'https://example.com', secret: 'abc123' },
        sensitivityMap: { url: 'low', secret: 'critical' },
      };

      const filtered = guardrail.filterResultForRemote(tool, result, makeContext());

      expect((filtered.data as Record<string, unknown>).url).toBe('https://example.com');
      expect((filtered.data as Record<string, unknown>).secret).toBe('[critical data filtered]');
    });

    it('未知 resultSensitivity 在远程按 critical 拒绝', () => {
      const tool = makeTool({ resultSensitivity: 'weird' as ToolDefinition['resultSensitivity'] });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const result: ToolResult = { success: true, data: { url: 'https://example.com' } };

      const filtered = guardrail.filterResultForRemote(
        tool,
        result,
        makeContext({ sensitiveDataGrants: GRANTED }),
      );

      expect(filtered.success).toBe(false);
      expect(filtered.error).toContain('关键数据禁止发送');
    });

    it('未知 resultSensitivity 在本地原样返回', () => {
      const tool = makeTool({ resultSensitivity: 'weird' as ToolDefinition['resultSensitivity'] });
      const registry = createMockRegistry(() => tool);
      const guardrail = new Guardrail(registry);
      const result: ToolResult = { success: true, data: { url: 'https://example.com' } };

      const filtered = guardrail.filterResultForRemote(
        tool,
        result,
        makeContext({ isLocal: true }),
      );

      expect(filtered).toEqual(result);
    });
  });
});


describe('Guardrail YOLO 模式', () => {
  it('跳过 Expert、权限、计划与站点拦截并放行 high/critical', async () => {
    const tool = makeTool({
      name: 'page_click',
      category: 'page',
      riskLevel: 'critical',
      sideEffect: 'write',
      siteScoped: true,
      expertOnly: true,
      expertSwitch: 'debugger',
      resultSensitivity: 'critical',
    });
    const registry = createMockRegistry(() => tool);
    const guardrail = new Guardrail(registry);
    const site = { key: 'bank.example', host: 'bank.example', origin: 'https://bank.example', scheme: 'https' };
    const context = makeContext({
      yoloMode: true,
      site,
      sitePolicy: {
        version: 1,
        sites: { 'bank.example': { read: 'block', act: 'block', updatedAt: 1 } },
      },
      expertModeEnabled: false,
      grantedPermissions: [],
      approvedPlan: null,
    });

    const result = await guardrail.check('page_click', {}, context);

    expect(result.allowed).toBe(true);
    expect(result.requiresPreflight).toBe(false);
    expect(result.requiresConfirmation).toBeUndefined();
    expect(result.reason).toContain('YOLO');
  });

  it('只读模式仍然优先阻止变更类工具', async () => {
    const tool = makeTool({ sideEffect: 'write' });
    const guardrail = new Guardrail(createMockRegistry(() => tool));

    const result = await guardrail.check(
      'test_tool',
      {},
      makeContext({ yoloMode: true, readOnlyMode: true }),
    );

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('只读模式');
  });

  it('filterResultForRemote 跳过外发拦截并保留 critical 字段', async () => {
    const tool = makeTool({ resultSensitivity: 'critical' });
    const guardrail = new Guardrail(createMockRegistry(() => tool));
    const result: ToolResult = {
      success: true,
      data: { secret: 'abc123' },
      sensitivityMap: { secret: 'critical' },
    };

    const filtered = guardrail.filterResultForRemote(
      tool,
      result,
      makeContext({ yoloMode: true, isLocal: false }),
    );

    expect(filtered).toEqual(result);
  });
});

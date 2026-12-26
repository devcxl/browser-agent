import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ISkillStore, Skill, SkillResource, ToolResult } from '@/shared/types';
import { computeSkillContentHash } from '@/shared/skills/skill-parser';
import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_ARGS,
  MAX_SCRIPT_ARGS_BYTES,
  MAX_SCRIPT_STDIN_BYTES,
  MAX_SCRIPT_TIMEOUT_MS,
  setScriptExecutor,
  type ScriptExecutionRequest,
  type ScriptExecutionResult,
  type ScriptExecutor,
} from '@/shared/script-executor';
import { executeQuickJsScript } from '@/shared/script-executor/quickjs-core';
import { loadTestQuickJsModule } from '@/shared/script-executor/__tests__/helpers/quickjs-test-module';
import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import { createSkillRunTool } from '../skill-run-tool';
import type { SkillToolStore } from '../skill-tool';

const SCRIPT_PATH = 'scripts/demo.js';
const SCRIPT_SOURCE = `console.log('hello');`;

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  const prompt = overrides.prompt ?? 'demo prompt';
  const resources = overrides.resources ?? [{ path: SCRIPT_PATH, content: SCRIPT_SOURCE }];
  return {
    id: 'skill-1',
    name: 'demo',
    description: 'demo skill',
    prompt,
    resources,
    source: 'builtin:fun',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeConfirmedSkill(overrides: Partial<Skill> = {}, source = 'local'): Skill {
  const prompt = overrides.prompt ?? 'demo prompt';
  const resources = overrides.resources ?? [{ path: SCRIPT_PATH, content: SCRIPT_SOURCE }];
  return makeSkill({
    prompt,
    resources,
    source,
    contentHash: computeSkillContentHash(prompt, resources),
    ...overrides,
  });
}

function createStore(
  skills: Skill[],
  contents: Record<string, { prompt: string; resources: SkillResource[] }> = {},
): SkillToolStore & {
  getEnabled: ReturnType<typeof vi.fn>;
  getContent: ReturnType<typeof vi.fn>;
} {
  const getEnabled = vi.fn().mockResolvedValue(skills);
  const getContent = vi.fn().mockImplementation(async (id: string) => {
    if (id in contents) return contents[id];
    const skill = skills.find((item) => item.id === id);
    if (!skill) return null;
    return { prompt: skill.prompt, resources: skill.resources ?? [] };
  });
  return { getEnabled, getContent } as unknown as SkillToolStore & {
    getEnabled: ReturnType<typeof vi.fn>;
    getContent: ReturnType<typeof vi.fn>;
  };
}

function createFakeExecutor(
  overrides: Partial<ScriptExecutionResult> = {},
): ScriptExecutor & { execute: ReturnType<typeof vi.fn> } {
  const execute = vi.fn(async (_request: ScriptExecutionRequest) => ({
    ok: true,
    exitCode: 0,
    stdout: 'ok\n',
    stderr: '',
    elapsedMs: 3,
    ...overrides,
  }));
  return { execute } as unknown as ScriptExecutor & { execute: ReturnType<typeof vi.fn> };
}

async function expectUnauthorized(result: ToolResult): Promise<void> {
  expect(result.success).toBe(false);
  expect(result.reason).toBe('unauthorized');
}

describe('createSkillRunTool 工具契约', () => {
  const store = createStore([makeSkill()]);
  const tool = createSkillRunTool(store);

  it('返回名称与元数据符合规格的 ToolDefinition', () => {
    expect(tool.name).toBe('skill_run');
    expect(tool.category).toBe('system');
    expect(tool.riskLevel).toBe('high');
    expect(tool.sideEffect).toBe('none');
    expect(tool.siteScoped).toBe(false);
    expect(tool.confirmationRequired).toBe(true);
    expect(tool.resultSensitivity).toBe('sensitive');
    expect(tool.expertOnly).toBeUndefined();
  });

  it('schema 要求 skill 与 script，并声明可选参数', () => {
    expect(tool.schema.type).toBe('object');
    expect(tool.schema.required).toEqual(['skill', 'script']);
    expect(tool.schema.properties.skill?.type).toBe('string');
    expect(tool.schema.properties.script?.type).toBe('string');
    expect(tool.schema.properties.args?.type).toBe('array');
    expect(tool.schema.properties.stdin?.type).toBe('string');
    expect(tool.schema.properties.timeoutMs?.type).toBe('number');
    expect(tool.description).toContain('scripts/');
    expect(tool.description).toContain('.js');
    expect(tool.description).toContain('.mjs');
  });

  it('preflight 展示技能与脚本信息', async () => {
    const preflight = await tool.preflight?.({ skill: 'demo', script: SCRIPT_PATH });
    expect(preflight?.affectedObjects).toEqual([
      expect.objectContaining({
        type: 'script',
        title: expect.stringContaining('demo'),
        reason: expect.stringContaining('脚本'),
      }),
    ]);
    expect(preflight?.affectedObjects[0]?.title).toContain(SCRIPT_PATH);
  });
});

describe('createSkillRunTool 参数校验', () => {
  let executor: ReturnType<typeof createFakeExecutor>;

  beforeEach(() => {
    executor = createFakeExecutor();
    setScriptExecutor(executor);
  });

  afterEach(() => {
    setScriptExecutor(undefined);
  });

  it('缺少 skill 返回结构化参数错误且不执行', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));
    const result = await tool.execute({ script: SCRIPT_PATH });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('invalid-params');
    expect(result.error).toBeTruthy();
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '../evil.js',
    'scripts/../evil.js',
    '/scripts/demo.js',
    'scripts\\demo.js',
    'notes.md',
    'refs/scripts/demo.js',
  ])('非法脚本路径 %s 返回 invalid-script', async (script) => {
    const tool = createSkillRunTool(createStore([makeSkill()]));
    const result = await tool.execute({ skill: 'demo', script });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('invalid-script');
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it.each(['scripts/tool.py', 'scripts/run.sh', 'scripts/readme.txt'])(
    '非 JS 脚本 %s 返回 unsupported',
    async (script) => {
      const skill = makeSkill({
        resources: [{ path: script, content: 'print(1)' }],
      });
      const tool = createSkillRunTool(createStore([skill]));
      const result = await tool.execute({ skill: 'demo', script });
      expect(result.success).toBe(false);
      expect(result.reason).toBe('unsupported');
      expect(executor.execute).not.toHaveBeenCalled();
    },
  );

  it('args 超过数量或总长度限制返回 invalid-params', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));

    const tooMany = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      args: Array.from({ length: MAX_SCRIPT_ARGS + 1 }, (_, i) => String(i)),
    });
    expect(tooMany).toMatchObject({ success: false, reason: 'invalid-params' });

    const tooLong = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      args: ['x'.repeat(MAX_SCRIPT_ARGS_BYTES + 1)],
    });
    expect(tooLong).toMatchObject({ success: false, reason: 'invalid-params' });

    const nonString = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      args: [1],
    });
    expect(nonString).toMatchObject({ success: false, reason: 'invalid-params' });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('stdin 超过 64KB 返回 invalid-params', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));
    const result = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      stdin: 'x'.repeat(MAX_SCRIPT_STDIN_BYTES + 1),
    });
    expect(result).toMatchObject({ success: false, reason: 'invalid-params' });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('timeoutMs 非法返回 invalid-params，超上限按 60000 归一化，缺省为 10000', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));

    const invalid = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      timeoutMs: 0,
    });
    expect(invalid).toMatchObject({ success: false, reason: 'invalid-params' });

    await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(executor.execute.mock.calls[0]?.[0].timeoutMs).toBe(DEFAULT_SCRIPT_TIMEOUT_MS);

    await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      timeoutMs: MAX_SCRIPT_TIMEOUT_MS + 5000,
    });
    expect(executor.execute.mock.calls[1]?.[0].timeoutMs).toBe(MAX_SCRIPT_TIMEOUT_MS);
  });
});

describe('createSkillRunTool 授权校验', () => {
  let executor: ReturnType<typeof createFakeExecutor>;

  beforeEach(() => {
    executor = createFakeExecutor();
    setScriptExecutor(executor);
  });

  afterEach(() => {
    setScriptExecutor(undefined);
  });

  it('内置技能免确认执行', async () => {
    const skill = makeSkill({ source: 'builtin:tabs' });
    const tool = createSkillRunTool(createStore([skill]));
    const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ ok: true, exitCode: 0, stdout: 'ok\n', stderr: '' });
    expect(executor.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        source: SCRIPT_SOURCE,
        path: SCRIPT_PATH,
      }),
    );
  });

  it.each(['local', 'github:owner/repo'])('已确认的 %s 技能可执行', async (source) => {
    const skill = makeConfirmedSkill({}, source);
    const tool = createSkillRunTool(createStore([skill]));
    const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(result.success).toBe(true);
    expect(executor.execute).toHaveBeenCalledTimes(1);
  });

  it('未确认（缺少 contentHash）的本地技能拒绝执行', async () => {
    const skill = makeSkill({ source: 'local', contentHash: undefined });
    const tool = createSkillRunTool(createStore([skill]));
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('脚本内容变化导致 contentHash 不一致时拒绝执行', async () => {
    const skill = makeConfirmedSkill({}, 'local');
    const changedResources = [{ path: SCRIPT_PATH, content: 'console.log("changed");' }];
    const store = createStore([skill], {
      [skill.id]: { prompt: skill.prompt, resources: changedResources },
    });
    const tool = createSkillRunTool(store);
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('被禁用的技能拒绝执行', async () => {
    const skill = makeSkill({ enabled: false });
    const store = createStore([skill]);
    const tool = createSkillRunTool(store);
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('已删除或不存在的技能拒绝执行', async () => {
    const tool = createSkillRunTool(createStore([]));
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('同名技能按生效技能校验：生效的非内置未确认技能被拒绝', async () => {
    const localUnconfirmed = makeSkill({ id: 'local-1', source: 'local' });
    const builtin = makeSkill({ id: 'builtin-1', source: 'builtin:fun' });
    const tool = createSkillRunTool(createStore([localUnconfirmed, builtin]));
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('同名技能按生效技能校验：生效的已确认本地技能执行本地脚本', async () => {
    const localConfirmed = makeConfirmedSkill(
      { id: 'local-1', resources: [{ path: SCRIPT_PATH, content: 'console.log("local");' }] },
      'local',
    );
    const builtin = makeSkill({ id: 'builtin-1', source: 'builtin:fun' });
    const tool = createSkillRunTool(createStore([localConfirmed, builtin]));
    const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(result.success).toBe(true);
    expect(executor.execute).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'console.log("local");' }),
    );
  });

  it('脚本不存在或不可读返回 invalid-script', async () => {
    const skill = makeSkill({
      resources: [],
      resourceManifest: [{ path: SCRIPT_PATH, size: 10, type: 'binary', readable: false }],
    });
    const tool = createSkillRunTool(createStore([skill]));
    const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(result).toMatchObject({ success: false, reason: 'invalid-script' });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('不在技能资源中的脚本返回 invalid-script', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));
    const result = await tool.execute({ skill: 'demo', script: 'scripts/missing.js' });
    expect(result).toMatchObject({ success: false, reason: 'invalid-script' });
    expect(executor.execute).not.toHaveBeenCalled();
  });
});

describe('createSkillRunTool 执行结果与不可信来源', () => {
  afterEach(() => {
    setScriptExecutor(undefined);
  });

  it('透传 args/stdin/timeout 与执行结果，并附带技能/脚本来源', async () => {
    const executor = createFakeExecutor({
      stdout: 'out\n',
      stderr: 'err\n',
      truncated: true,
      elapsedMs: 12,
    });
    setScriptExecutor(executor);
    const tool = createSkillRunTool(createStore([makeSkill()]));

    const result = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      args: ['a', 'b'],
      stdin: 'input',
      timeoutMs: 1500,
    });

    expect(executor.execute).toHaveBeenCalledWith({
      source: SCRIPT_SOURCE,
      path: SCRIPT_PATH,
      args: ['a', 'b'],
      stdin: 'input',
      timeoutMs: 1500,
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      ok: true,
      exitCode: 0,
      stdout: 'out\n',
      stderr: 'err\n',
      truncated: true,
      elapsedMs: 12,
    });
    expect(result.source).toMatchObject({
      url: expect.stringContaining('demo'),
      title: expect.stringContaining(SCRIPT_PATH),
      fetchedAt: expect.any(Number),
    });
    expect(result.source?.url).toContain(SCRIPT_PATH);
  });

  it.each(['syntax', 'runtime', 'timeout', 'memory', 'unsupported'] as const)(
    '保留执行器错误分类 %s',
    async (reason) => {
      const executor = createFakeExecutor({
        ok: false,
        exitCode: -1,
        stdout: 'partial',
        stderr: 'trace',
        error: { reason, message: 'failed' },
        elapsedMs: 8,
      });
      setScriptExecutor(executor);
      const tool = createSkillRunTool(createStore([makeSkill()]));
      const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });

      expect(result.success).toBe(true);
      expect(result.data).toEqual({
        ok: false,
        exitCode: -1,
        stdout: 'partial',
        stderr: 'trace',
        error: { reason, message: 'failed' },
        elapsedMs: 8,
      });
      expect(result.source?.url).toContain(SCRIPT_PATH);
    },
  );

  it('执行器抛出异常时返回结构化 runtime 结果', async () => {
    const executor = {
      execute: vi.fn().mockRejectedValue(new Error('boom')),
    } as unknown as ScriptExecutor;
    setScriptExecutor(executor);
    const tool = createSkillRunTool(createStore([makeSkill()]));

    const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      ok: false,
      exitCode: -1,
      error: { reason: 'runtime', message: expect.stringContaining('boom') },
    });
  });
});

describe('createSkillRunTool 真实 QuickJS 执行', () => {
  let quickjs: QuickJSWASMModule;

  beforeAll(async () => {
    quickjs = await loadTestQuickJsModule();
  }, 30_000);

  afterEach(() => {
    setScriptExecutor(undefined);
  });

  it('通过真实 QuickJS 执行小脚本并注入 args/stdin', async () => {
    setScriptExecutor({
      execute: (request) => Promise.resolve(executeQuickJsScript(quickjs, request)),
    });
    const skill = makeSkill({
      resources: [
        {
          path: SCRIPT_PATH,
          content: `console.log(args.join('|')); console.log(stdin);`,
        },
      ],
    });
    const tool = createSkillRunTool(createStore([skill]));

    const result = await tool.execute({
      skill: 'demo',
      script: SCRIPT_PATH,
      args: ['x', 'y'],
      stdin: 'input',
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      ok: true,
      exitCode: 0,
      stdout: 'x|y\ninput\n',
      stderr: '',
    });
  });
});

describe('createSkillRunTool 与真实 SkillStore 的授权', () => {
  const DB_NAME = 'browser-agent-db';

  function stubBrowserStorage() {
    const storage: Record<string, unknown> = {};
    const local = {
      get: vi.fn(async (keys: string | string[] | Record<string, unknown> | null) => {
        if (keys === null) return { ...storage };
        const keysArr = Array.isArray(keys) ? keys : [keys as string];
        const result: Record<string, unknown> = {};
        for (const key of keysArr) {
          if (key in storage) result[key] = storage[key];
        }
        return result;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        Object.assign(storage, items);
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        const keysArr = Array.isArray(keys) ? keys : [keys];
        for (const key of keysArr) delete storage[key];
      }),
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    };
    vi.stubGlobal('browser', {
      storage: { local, onChanged: local.onChanged },
      i18n: { getMessage: vi.fn(() => '') },
    });
  }

  async function clearDatabase(): Promise<void> {
    const { Database } = await import('@/shared/db/database');
    Database.resetInstance();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }

  let executor: ReturnType<typeof createFakeExecutor>;

  beforeEach(async () => {
    await clearDatabase();
    stubBrowserStorage();
    const { SkillStore } = await import('@/shared/storage/skill-store');
    SkillStore.resetInstance();
    executor = createFakeExecutor();
    setScriptExecutor(executor);
  });

  afterEach(async () => {
    setScriptExecutor(undefined);
    const { SkillStore } = await import('@/shared/storage/skill-store');
    SkillStore.resetInstance();
    await clearDatabase();
  });

  it('真实 SkillStore 中已确认的本地技能可执行，内容变化或禁用后拒绝', async () => {
    const { SkillStore } = await import('@/shared/storage/skill-store');
    const store = SkillStore.getInstance();
    const prompt = 'local prompt';
    const resources = [{ path: SCRIPT_PATH, content: SCRIPT_SOURCE }];
    const now = Date.now();
    await store.add({
      id: 'local-skill-1',
      name: 'demo',
      description: 'local demo',
      prompt,
      resources,
      source: 'local',
      enabled: true,
      createdAt: now,
      updatedAt: now,
      contentHash: computeSkillContentHash(prompt, resources),
    });

    const tool = createSkillRunTool(store as unknown as ISkillStore);
    const ok = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(ok.success).toBe(true);
    expect(executor.execute).toHaveBeenCalledTimes(1);

    // 资源内容变化但确认哈希未更新：重新确认前拒绝
    await store.update('local-skill-1', {
      resources: [{ path: SCRIPT_PATH, content: 'console.log("changed");' }],
    });
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));

    // 恢复内容并禁用：拒绝
    await store.update('local-skill-1', {
      resources,
      contentHash: computeSkillContentHash(prompt, resources),
      enabled: false,
    });
    await expectUnauthorized(await tool.execute({ skill: 'demo', script: SCRIPT_PATH }));
    expect(executor.execute).toHaveBeenCalledTimes(1);
  });
});

describe('createSkillRunTool 分支边界', () => {
  afterEach(() => {
    setScriptExecutor(undefined);
  });

  it('preflight 对空参数、非字符串与部分参数返回预期受影响对象', async () => {
    const store = createStore([makeSkill()]);
    const tool = createSkillRunTool(store);

    await expect(tool.preflight?.({})).resolves.toEqual({ affectedObjects: [], warnings: [] });
    await expect(
      tool.preflight?.({ skill: 1, script: 2 } as unknown as Record<string, unknown>),
    ).resolves.toEqual({ affectedObjects: [], warnings: [] });

    const skillOnly = await tool.preflight?.({ skill: 'demo' });
    expect(skillOnly?.affectedObjects[0]?.id).toBe('demo/');

    const scriptOnly = await tool.preflight?.({ script: 'scripts/a.js' });
    expect(scriptOnly?.affectedObjects[0]?.id).toBeUndefined();
    expect(scriptOnly?.affectedObjects[0]?.title).toContain('未知技能');
  });

  it('脚本路径为空或仅 scripts/ 目录或非字符串时返回 invalid-script', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));

    expect(await tool.execute({ skill: 'demo', script: 'scripts/' })).toMatchObject({
      success: false,
      reason: 'invalid-script',
    });
    expect(await tool.execute({ skill: 'demo', script: 123 as unknown as string })).toMatchObject({
      success: false,
      reason: 'invalid-script',
    });
  });

  it('args 与 stdin 类型错误返回 invalid-params', async () => {
    const tool = createSkillRunTool(createStore([makeSkill()]));

    expect(
      await tool.execute({ skill: 'demo', script: SCRIPT_PATH, args: 'x' as unknown as string[] }),
    ).toMatchObject({ success: false, reason: 'invalid-params' });
    expect(
      await tool.execute({ skill: 'demo', script: SCRIPT_PATH, stdin: 1 as unknown as string }),
    ).toMatchObject({ success: false, reason: 'invalid-params' });
  });

  it('source 为 builtin 免确认，source 缺失需确认', async () => {
    const executor = createFakeExecutor();
    setScriptExecutor(executor);

    const builtinTool = createSkillRunTool(createStore([makeSkill({ source: 'builtin' })]));
    expect((await builtinTool.execute({ skill: 'demo', script: SCRIPT_PATH })).success).toBe(true);

    const noSourceTool = createSkillRunTool(createStore([makeSkill({ source: undefined })]));
    await expectUnauthorized(await noSourceTool.execute({ skill: 'demo', script: SCRIPT_PATH }));
  });

  it('读取技能列表抛错按未授权处理，读取内容抛错回退技能元数据', async () => {
    const failingEnabled = createStore([]);
    failingEnabled.getEnabled.mockRejectedValueOnce(new Error('db down'));
    await expectUnauthorized(
      await createSkillRunTool(failingEnabled).execute({ skill: 'demo', script: SCRIPT_PATH }),
    );

    const executor = createFakeExecutor();
    setScriptExecutor(executor);
    const store = createStore([makeSkill({ prompt: '' })]);
    store.getContent.mockRejectedValueOnce(new Error('content down'));
    const result = await createSkillRunTool(store).execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(result.success).toBe(true);
  });

  it('内容缺失时回退技能元数据并返回脚本不存在', async () => {
    const store = createStore([makeSkill({ prompt: '', resources: [] })]);
    store.getContent.mockResolvedValueOnce(null);
    const tool = createSkillRunTool(store);

    expect(await tool.execute({ skill: 'demo', script: SCRIPT_PATH })).toMatchObject({
      success: false,
      reason: 'invalid-script',
    });
  });

  it('二进制脚本内容返回 invalid-script', async () => {
    const store = createStore([
      makeSkill({ resources: [{ path: SCRIPT_PATH, content: 'a\u0000b' }] }),
    ]);
    const tool = createSkillRunTool(store);

    expect(await tool.execute({ skill: 'demo', script: SCRIPT_PATH })).toMatchObject({
      success: false,
      reason: 'invalid-script',
    });
  });

  it('透传 abort signal，executor 抛非 Error 时返回 runtime 错误', async () => {
    const executor = createFakeExecutor();
    const executed: ScriptExecutionResult = {
      ok: true,
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
      elapsedMs: 3,
    };
    executor.execute.mockResolvedValueOnce(executed);
    setScriptExecutor(executor);

    const controller = new AbortController();
    const tool = createSkillRunTool(createStore([makeSkill()]), {
      getAbortSignal: () => controller.signal,
    });
    const result = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(result.success).toBe(true);
    expect(result.data).toBe(executed);
    expect(executor.execute.mock.calls[0]?.[0]?.signal).toBe(controller.signal);

    executor.execute.mockRejectedValueOnce('boom');
    const failed = await tool.execute({ skill: 'demo', script: SCRIPT_PATH });
    expect(failed.success).toBe(true);
    expect((failed.data as { error?: { reason: string; message: string } }).error).toEqual({
      reason: 'runtime',
      message: 'boom',
    });
  });
});

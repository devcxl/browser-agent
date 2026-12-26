import { describe, it, expect, vi } from 'vitest';
import type { ISkillStore, Skill, SkillResource } from '@/shared/types';
import { createSkillTool, isSafeSkillResourcePath, type SkillToolStore } from '../skill-tool';

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'skill-1',
    name: 'caveman',
    description: 'Speak like a caveman',
    prompt: 'Speak in caveman style. Short sentences.',
    resources: [{ path: 'notes.md', content: 'Use only short words.' }],
    source: 'builtin:fun',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    resourceManifest: [
      { path: 'notes.md', size: 21, type: 'text', readable: true },
      { path: 'assets/logo.png', size: 120, type: 'binary', readable: false },
    ],
    ...overrides,
  };
}

interface StoreOptions {
  skills: Skill[];
  content?: Record<string, { prompt: string; resources: SkillResource[] }>;
}

function createStore(options: StoreOptions): SkillToolStore & {
  getEnabled: ReturnType<typeof vi.fn>;
  getContent: ReturnType<typeof vi.fn>;
} {
  const getEnabled = vi.fn().mockResolvedValue(options.skills);
  const getContent = vi.fn().mockImplementation(async (id: string) => {
    if (options.content && id in options.content) return options.content[id];
    const skill = options.skills.find((item) => item.id === id);
    if (!skill) return null;
    return { prompt: skill.prompt, resources: skill.resources ?? [] };
  });
  return { getEnabled, getContent } as unknown as SkillToolStore & {
    getEnabled: ReturnType<typeof vi.fn>;
    getContent: ReturnType<typeof vi.fn>;
  };
}

describe('createSkillTool', () => {
  const store = createStore({ skills: [makeSkill()] });
  const tool = createSkillTool(store, { skills: [makeSkill()] });

  it('返回名称正确的 ToolDefinition', () => {
    expect(tool.name).toBe('skill');
  });

  it('归入 system 类别，默认流程不依赖 Expert 开关', () => {
    expect(tool.category).toBe('system');
    expect(tool.expertOnly).toBeUndefined();
  });

  it('风险等级与结果敏感度均为 low，且不需要确认', () => {
    expect(tool.riskLevel).toBe('low');
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resultSensitivity).toBe('low');
  });

  it('schema 要求 name 字段，并说明 path 可按需读取资源', () => {
    expect(tool.schema.type).toBe('object');
    expect(tool.schema.properties).toHaveProperty('name');
    expect(tool.schema.properties).toHaveProperty('path');
    expect(tool.schema.required).toContain('name');
    expect(tool.description).toContain('path');
    expect(tool.description).toContain('按需读取');
  });

  it('name 参数 enum 仅包含当前生效且已启用的技能名', () => {
    const enumTool = createSkillTool(store, {
      skills: [
        makeSkill({ id: 's1', name: 'caveman' }),
        makeSkill({ id: 's2', name: 'disabled-skill', enabled: false }),
        makeSkill({ id: 's3', name: 'researcher' }),
      ],
    });
    expect(enumTool.schema.properties.name?.enum).toEqual(['caveman', 'researcher']);
  });

  it('同名技能按 本地 > 订阅 > 内置 解析：enum 与激活只取生效技能', async () => {
    const builtin = makeSkill({ id: 'b', name: 'demo', source: 'builtin:tabs', prompt: 'builtin' });
    const github = makeSkill({ id: 'g', name: 'demo', source: 'github:o/r', prompt: 'github' });
    const local = makeSkill({ id: 'l', name: 'demo', source: 'local', prompt: 'local' });
    const all = [builtin, github, local];
    const precedenceStore = createStore({ skills: all });
    const precedenceTool = createSkillTool(precedenceStore, { skills: all });

    expect(precedenceTool.schema.properties.name?.enum).toEqual(['demo']);

    const activated = await precedenceTool.execute({ name: 'demo' });
    expect(activated).toMatchObject({
      success: true,
      data: { activated: 'demo', source: 'local', instructions: 'local' },
    });
  });

  it('无可用技能时 schema 不包含空 enum', () => {
    const emptyTool = createSkillTool(store, { skills: [] });
    expect(emptyTool.schema.properties.name?.enum).toBeUndefined();
  });

  it('不传 path 返回去 frontmatter 正文与资源清单，不预读资源内容', async () => {
    const result = await tool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      activated: 'caveman',
      source: 'builtin:fun',
      instructions: 'Speak in caveman style. Short sentences.',
      resources: [
        { path: 'notes.md', size: 21, type: 'text', readable: true },
        { path: 'assets/logo.png', size: 120, type: 'binary', readable: false },
      ],
    });
    expect(JSON.stringify(result.data)).not.toContain('Use only short words.');
  });

  it('兼容仅提供 getEnabled 的旧 store（正文与资源来自技能对象）', async () => {
    const legacy = makeSkill({ resourceManifest: undefined });
    const legacyStore: SkillToolStore = {
      getEnabled: vi.fn().mockResolvedValue([legacy]),
    };
    const legacyTool = createSkillTool(legacyStore, { skills: [legacy] });

    const activation = await legacyTool.execute({ name: 'caveman' });
    expect(activation.success).toBe(true);
    expect(activation.data).toMatchObject({
      instructions: 'Speak in caveman style. Short sentences.',
      resources: [{ path: 'notes.md', type: 'text', readable: true }],
    });

    const resource = await legacyTool.execute({ name: 'caveman', path: 'notes.md' });
    expect(resource).toMatchObject({
      success: true,
      data: { path: 'notes.md', content: 'Use only short words.' },
    });
  });

  it('resourceManifest 为空数组时回退由 resources 生成清单', async () => {
    const skill = makeSkill({ resourceManifest: [] });
    const fallbackTool = createSkillTool(createStore({ skills: [skill] }), { skills: [skill] });

    const result = await fallbackTool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect((result.data as { resources: unknown[] }).resources).toHaveLength(1);
  });

  it('资源内容实际为二进制时返回 resource-unreadable', async () => {
    const binaryContent = makeSkill({
      resourceManifest: undefined,
      resources: [{ path: 'notes.md', content: 'bad\u0000data' }],
    });
    const binaryTool = createSkillTool(createStore({ skills: [binaryContent] }), {
      skills: [binaryContent],
    });

    const result = await binaryTool.execute({ name: 'caveman', path: 'notes.md' });

    expect(result).toMatchObject({ success: false, reason: 'resource-unreadable' });
  });

  it('清单标为可读文本但资源内容含 NUL 时仍按二进制拒绝', async () => {
    const skill = makeSkill({
      resourceManifest: [{ path: 'notes.md', size: 8, type: 'text', readable: true }],
      resources: [{ path: 'notes.md', content: 'bad\u0000data' }],
    });
    const toolWithBinaryBody = createSkillTool(createStore({ skills: [skill] }), {
      skills: [skill],
    });

    const result = await toolWithBinaryBody.execute({ name: 'caveman', path: 'notes.md' });

    expect(result).toMatchObject({ success: false, reason: 'resource-unreadable' });
    expect(result.error).toContain('二进制');
  });

  it('旧 store 与技能对象都缺少正文/资源时回退为空', async () => {
    const bare = makeSkill({
      prompt: undefined as unknown as string,
      resources: undefined as unknown as [],
      resourceManifest: undefined,
    });
    const bareStore: SkillToolStore = { getEnabled: vi.fn().mockResolvedValue([bare]) };
    const bareTool = createSkillTool(bareStore, { skills: [bare] });

    const activation = await bareTool.execute({ name: 'caveman' });
    expect(activation.data).toMatchObject({ instructions: '', resources: [] });

    const missing = await bareTool.execute({ name: 'caveman', path: 'notes.md' });
    expect(missing).toMatchObject({ success: false, reason: 'resource-not-found' });
  });

  it('空字符串 path 按未传 path 处理', async () => {
    const emptyPathStore = createStore({ skills: [makeSkill()] });
    const emptyPathTool = createSkillTool(emptyPathStore, { skills: [makeSkill()] });

    const result = await emptyPathTool.execute({ name: 'caveman', path: '   ' });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ instructions: expect.any(String) });
  });

  it('缺少 source 时激活结果标记 unknown 来源', async () => {
    const noSource = makeSkill({ source: undefined });
    const noSourceTool = createSkillTool(createStore({ skills: [noSource] }), {
      skills: [noSource],
    });

    const result = await noSourceTool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect((result.data as { source?: string }).source).toBe('unknown');
  });

  it('缺少 resourceManifest 时由 resources 生成清单', async () => {
    const legacy = makeSkill({
      resourceManifest: undefined,
      resources: [
        { path: 'notes.md', content: 'hello' },
        { path: 'assets/logo.png', content: 'x' },
      ],
    });
    const legacyTool = createSkillTool(createStore({ skills: [legacy] }), { skills: [legacy] });

    const result = await legacyTool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      resources: [
        { path: 'notes.md', size: 5, type: 'text', readable: true },
        { path: 'assets/logo.png', size: 1, type: 'binary', readable: false },
      ],
    });
  });

  it('兼容缺少 resources 的旧/同步技能，返回空资源清单', async () => {
    const legacy = makeSkill({
      resources: undefined as unknown as [],
      resourceManifest: undefined,
    });
    const legacyTool = createSkillTool(createStore({ skills: [legacy] }), { skills: [legacy] });

    const result = await legacyTool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect((result.data as { resources: unknown[] }).resources).toEqual([]);
  });

  it('带 path 返回对应文本资源内容', async () => {
    const result = await tool.execute({ name: 'caveman', path: 'notes.md' });

    expect(result).toEqual({
      success: true,
      data: {
        activated: 'caveman',
        source: 'builtin:fun',
        path: 'notes.md',
        type: 'text',
        content: 'Use only short words.',
      },
    });
  });

  it('路径穿越 / 绝对路径 / 反斜杠返回结构化 invalid-path 错误', async () => {
    for (const badPath of ['../secret.md', 'references/../../x.md', '/etc/passwd', 'a\\b.md']) {
      const result = await tool.execute({ name: 'caveman', path: badPath });
      expect(result).toMatchObject({
        success: false,
        reason: 'invalid-path',
      });
      expect(result.error).toContain('非法资源路径');
    }
  });

  it('路径不存在返回结构化 resource-not-found 错误', async () => {
    const result = await tool.execute({ name: 'caveman', path: 'references/missing.md' });

    expect(result).toMatchObject({
      success: false,
      reason: 'resource-not-found',
    });
    expect(result.error).toContain('资源不存在');
  });

  it('二进制资源返回结构化 resource-unreadable 错误', async () => {
    const result = await tool.execute({ name: 'caveman', path: 'assets/logo.png' });

    expect(result).toMatchObject({
      success: false,
      reason: 'resource-unreadable',
    });
    expect(result.error).toContain('资源不可读');
  });

  it('清单为可读文本但内容缺失时返回 resource-unreadable 错误', async () => {
    const storeMissing = createStore({
      skills: [makeSkill()],
      content: { 'skill-1': { prompt: 'body', resources: [] } },
    });
    const missingTool = createSkillTool(storeMissing, { skills: [makeSkill()] });

    const result = await missingTool.execute({ name: 'caveman', path: 'notes.md' });

    expect(result).toMatchObject({
      success: false,
      reason: 'resource-unreadable',
    });
  });

  it('同一 run 内重复激活同一技能去重，不重复返回正文', async () => {
    const dedupStore = createStore({ skills: [makeSkill()] });
    const dedupTool = createSkillTool(dedupStore, { skills: [makeSkill()] });

    const first = await dedupTool.execute({ name: 'caveman' });
    const second = await dedupTool.execute({ name: 'caveman' });

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(second.data).toMatchObject({
      activated: 'caveman',
      source: 'builtin:fun',
      alreadyActivated: true,
    });
    expect((second.data as { instructions?: string }).instructions).toBeUndefined();
    expect(dedupStore.getContent).toHaveBeenCalledTimes(1);
  });

  it('传入共享 activated 集合时可跨工具实例去重', async () => {
    const activated = new Set<string>();
    const sharedStore = createStore({ skills: [makeSkill()] });
    const toolA = createSkillTool(sharedStore, { skills: [makeSkill()], activated });
    const toolB = createSkillTool(sharedStore, { skills: [makeSkill()], activated });

    await toolA.execute({ name: 'caveman' });
    const second = await toolB.execute({ name: 'caveman' });

    expect(second.data).toMatchObject({ alreadyActivated: true });
  });

  it('未知技能返回明确失败，不回报已激活', async () => {
    const result = await tool.execute({ name: 'nonexistent' });

    expect(result).toEqual({
      success: false,
      error: '未知或未启用的技能: nonexistent。请仅使用设置中已启用的技能名称。',
      reason: 'skill-not-found',
    });
  });

  it('已禁用技能不会出现于 getEnabled，激活时返回失败', async () => {
    const disabledStore = createStore({ skills: [makeSkill({ enabled: false })] });
    const disabledTool = createSkillTool(disabledStore, { skills: [] });

    const result = await disabledTool.execute({ name: 'caveman' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('未知或未启用');
    expect(result.reason).toBe('skill-not-found');
  });

  it('缺少名称时返回失败', async () => {
    const result = await tool.execute({ name: '   ' });
    expect(result).toEqual({ success: false, error: '缺少技能名称' });
  });

  it('名称不是字符串时返回失败', async () => {
    const result = await tool.execute({ name: 123 });
    expect(result).toEqual({ success: false, error: '缺少技能名称' });
  });

  it('path 不是字符串时返回结构化 invalid-path 错误', async () => {
    const result = await tool.execute({ name: 'caveman', path: 42 });
    expect(result).toMatchObject({ success: false, reason: 'invalid-path' });
  });

  it('每次执行都读取最新启用列表', async () => {
    const liveStore = createStore({ skills: [makeSkill()] });
    const liveTool = createSkillTool(liveStore, { skills: [makeSkill()] });

    await liveTool.execute({ name: 'caveman' });
    liveStore.getEnabled.mockResolvedValue([makeSkill({ name: 'researcher' })]);
    const result = await liveTool.execute({ name: 'researcher' });

    expect(liveStore.getEnabled).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
  });
});

describe('isSafeSkillResourcePath', () => {
  it('接受技能根目录下的相对路径', () => {
    expect(isSafeSkillResourcePath('notes.md')).toBe(true);
    expect(isSafeSkillResourcePath('references/guide.md')).toBe(true);
  });

  it('拒绝空路径、绝对路径、反斜杠与 .. 穿越', () => {
    expect(isSafeSkillResourcePath('')).toBe(false);
    expect(isSafeSkillResourcePath('/notes.md')).toBe(false);
    expect(isSafeSkillResourcePath('a\\b.md')).toBe(false);
    expect(isSafeSkillResourcePath('../secret.md')).toBe(false);
    expect(isSafeSkillResourcePath('references/../secret.md')).toBe(false);
    expect(isSafeSkillResourcePath('references//guide.md')).toBe(false);
    expect(isSafeSkillResourcePath('./notes.md')).toBe(false);
    expect(isSafeSkillResourcePath('notes.md\0')).toBe(false);
  });
});

// 类型检查：SkillToolStore 仍兼容仅提供 getEnabled 的旧调用方
const legacyStore: Pick<ISkillStore, 'getEnabled'> = {
  getEnabled: async () => [],
};
void legacyStore;

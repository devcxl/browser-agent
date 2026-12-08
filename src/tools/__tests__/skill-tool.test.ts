import { describe, it, expect, vi } from 'vitest';
import type { ISkillStore, Skill } from '@/shared/types';
import { createSkillTool } from '../skill-tool';

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'skill-1',
    name: 'caveman',
    description: 'Speak like a caveman',
    prompt: 'Speak in caveman style. Short sentences.',
    resources: [{ path: 'notes.md', content: 'Use only short words.' }],
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function createStore(skills: Skill[]): Pick<ISkillStore, 'getEnabled'> {
  return { getEnabled: vi.fn().mockResolvedValue(skills) };
}

describe('createSkillTool', () => {
  const store = createStore([makeSkill()]);
  const tool = createSkillTool(store);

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

  it('schema 要求 name 字段', () => {
    expect(tool.schema.type).toBe('object');
    expect(tool.schema.properties).toHaveProperty('name');
    expect(tool.schema.required).toContain('name');
  });

  it('激活已启用技能时返回指令与资源', async () => {
    const result = await tool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      activated: 'caveman',
      instructions: 'Speak in caveman style. Short sentences.',
      resources: [{ path: 'notes.md', content: 'Use only short words.' }],
    });
  });

  it('兼容缺少 resources 的旧/同步技能，返回空资源数组', async () => {
    const legacyTool = createSkillTool(
      createStore([makeSkill({ resources: undefined as unknown as [] })]),
    );

    const result = await legacyTool.execute({ name: 'caveman' });

    expect(result.success).toBe(true);
    expect((result.data as { resources: unknown[] }).resources).toEqual([]);
  });

  it('未知技能返回明确失败，不回报已激活', async () => {
    const result = await tool.execute({ name: 'nonexistent' });

    expect(result).toEqual({
      success: false,
      error: '未知或未启用的技能: nonexistent。请仅使用设置中已启用的技能名称。',
    });
  });

  it('已禁用技能不会出现于 getEnabled，激活时返回失败', async () => {
    const disabledOnly = createStore([makeSkill({ enabled: false })]);
    const disabledTool = createSkillTool({
      getEnabled: async () => (await disabledOnly.getEnabled()).filter((skill) => skill.enabled),
    });

    const result = await disabledTool.execute({ name: 'caveman' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('未知或未启用');
  });

  it('缺少名称时返回失败', async () => {
    const result = await tool.execute({ name: '   ' });
    expect(result).toEqual({ success: false, error: '缺少技能名称' });
  });

  it('名称不是字符串时返回失败', async () => {
    const result = await tool.execute({ name: 123 });
    expect(result).toEqual({ success: false, error: '缺少技能名称' });
  });

  it('每次执行都读取最新启用列表', async () => {
    const getEnabled = vi.fn().mockResolvedValue([makeSkill()]);
    const liveTool = createSkillTool({ getEnabled });

    await liveTool.execute({ name: 'caveman' });
    await liveTool.execute({ name: 'caveman' });

    expect(getEnabled).toHaveBeenCalledTimes(2);
  });
});

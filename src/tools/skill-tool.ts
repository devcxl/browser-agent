import type { ISkillStore, ToolDefinition } from '@/shared/types';

/**
 * Skill 伪工具：仅负责把「已启用技能」的指令与资源返回给模型。
 *
 * 激活结果会作为工具结果进入后续模型请求；不注册新工具、不改变授权。
 * 技能列表在每次调用时从 SkillStore 读取，设置页启停后无需重开侧边栏。
 */
export function createSkillTool(skillStore: Pick<ISkillStore, 'getEnabled'>): ToolDefinition {
  return {
    name: 'skill',
    description:
      '激活一个已启用的技能（skill），加载该技能的上下文指令与资源。当你识别到用户意图匹配某个技能时，调用此工具激活它。可以多次调用以激活多个技能。',
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '要激活的技能名称（必须已在设置中启用）' },
      },
      required: ['name'],
    },
    category: 'system',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: async (params) => {
      const name = typeof params.name === 'string' ? params.name.trim() : '';
      if (!name) {
        return { success: false, error: '缺少技能名称' };
      }

      const skills = await skillStore.getEnabled();
      const skill = skills.find((item) => item.name === name);
      if (!skill) {
        return {
          success: false,
          error: `未知或未启用的技能: ${name}。请仅使用设置中已启用的技能名称。`,
        };
      }

      return {
        success: true,
        data: {
          activated: skill.name,
          instructions: skill.prompt,
          resources: (skill.resources ?? []).map((resource) => ({
            path: resource.path,
            content: resource.content,
          })),
        },
      };
    },
  };
}

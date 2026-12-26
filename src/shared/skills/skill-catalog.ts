import type { Skill } from '@/shared/types';

export type SkillSourceKind = 'local' | 'github' | 'builtin' | 'other';

/** 同名技能来源优先级：本地 > 订阅 > 内置 */
const SOURCE_PRIORITY: Record<SkillSourceKind, number> = {
  local: 3,
  github: 2,
  builtin: 1,
  other: 0,
};

/** 按 source 字段归类技能来源（缺失 source 的旧本地技能归为 local）。 */
export function skillSourceKind(skill: Pick<Skill, 'source'>): SkillSourceKind {
  const source = typeof skill.source === 'string' ? skill.source.trim() : '';
  if (!source || source === 'local') return 'local';
  if (source.startsWith('github:')) return 'github';
  if (source === 'builtin' || source.startsWith('builtin:')) return 'builtin';
  return 'other';
}

/** 在已启用技能中按名称解析唯一生效技能（同名按来源优先级，同级保留首个）。 */
function pickWinningSkills(skills: readonly Skill[]): Skill[] {
  const byName = new Map<string, Skill>();
  for (const skill of skills) {
    if (skill.enabled !== true) continue;
    const current = byName.get(skill.name);
    if (
      !current ||
      SOURCE_PRIORITY[skillSourceKind(skill)] > SOURCE_PRIORITY[skillSourceKind(current)]
    ) {
      byName.set(skill.name, skill);
    }
  }
  return [...byName.values()];
}

/**
 * 解析当前生效且已启用的技能列表。
 *
 * 同名冲突按 本地 > 订阅 > 内置 解析唯一生效技能；目录层与 skill 工具共用同一入口。
 */
export function resolveEffectiveSkills(skills: readonly Skill[]): Skill[] {
  return pickWinningSkills(skills);
}

/**
 * 返回覆盖指定技能的更高优先级生效技能；未启用或本身为生效技能时返回 undefined。
 * 用于设置页展示被覆盖提示（各来源记录均保留在存储中）。
 */
export function getOverridingSkill(
  skill: Pick<Skill, 'id' | 'name' | 'source' | 'enabled'>,
  skills: readonly Skill[],
): Skill | undefined {
  if (skill.enabled !== true) return undefined;
  const winner = pickWinningSkills(skills).find((item) => item.name === skill.name);
  if (!winner || winner.id === skill.id) return undefined;
  return winner;
}

/** 技能来源标签（用于目录与激活结果标注）；缺失时标记 unknown。 */
export function skillSourceLabel(skill: Pick<Skill, 'source'>): string {
  const source = typeof skill.source === 'string' ? skill.source.trim() : '';
  return source || 'unknown';
}

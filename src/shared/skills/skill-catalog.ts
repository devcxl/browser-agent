import type { Skill } from '@/shared/types';

/**
 * 解析当前生效且已启用的技能列表。
 *
 * 当前只过滤 enabled 并按名称去重（保留首个）；同名来源优先级（本地 > 订阅 > 内置）
 * 由后续实现接入此函数，目录层与 skill 工具共用同一入口。
 */
export function resolveEffectiveSkills(skills: readonly Skill[]): Skill[] {
  const seen = new Set<string>();
  const result: Skill[] = [];
  for (const skill of skills) {
    if (skill.enabled !== true) continue;
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    result.push(skill);
  }
  return result;
}

/** 技能来源标签（用于目录与激活结果标注）；缺失时标记 unknown。 */
export function skillSourceLabel(skill: Pick<Skill, 'source'>): string {
  const source = typeof skill.source === 'string' ? skill.source.trim() : '';
  return source || 'unknown';
}

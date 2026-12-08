import type { Skill } from '@/shared/types';

export type SkillDef = Omit<Skill, 'id' | 'createdAt' | 'updatedAt' | 'enabled'> & {
  source: string;
};

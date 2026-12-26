import { describe, it, expect } from 'vitest';
import type { Skill } from '@/shared/types';
import {
  getOverridingSkill,
  resolveEffectiveSkills,
  skillSourceKind,
  skillSourceLabel,
} from '../skill-catalog';

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'skill-1',
    name: 'demo',
    description: '演示技能',
    prompt: '正文',
    resources: [],
    source: 'builtin:demo',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('skillSourceKind', () => {
  it('按 source 归类本地、订阅、内置与其他来源', () => {
    expect(skillSourceKind({ source: 'local' })).toBe('local');
    expect(skillSourceKind({ source: undefined })).toBe('local');
    expect(skillSourceKind({ source: 'github:o/r' })).toBe('github');
    expect(skillSourceKind({ source: 'builtin:tabs' })).toBe('builtin');
    expect(skillSourceKind({ source: 'custom' })).toBe('other');
  });

  it('skillSourceLabel 缺失时标记 unknown', () => {
    expect(skillSourceLabel({ source: 'local' })).toBe('local');
    expect(skillSourceLabel({ source: undefined })).toBe('unknown');
  });
});

describe('resolveEffectiveSkills 同名优先级', () => {
  it('同名技能按 本地 > 订阅 > 内置 解析唯一生效技能', () => {
    const builtin = makeSkill({ id: 'b', source: 'builtin:tabs', description: '内置版本' });
    const github = makeSkill({ id: 'g', source: 'github:o/r', description: '订阅版本' });
    const local = makeSkill({ id: 'l', source: 'local', description: '本地版本' });

    // 输入顺序刻意打乱，结果仍以来源优先级为准
    const effective = resolveEffectiveSkills([builtin, github, local]);
    expect(effective).toHaveLength(1);
    expect(effective[0]).toMatchObject({ id: 'l', source: 'local', description: '本地版本' });

    expect(resolveEffectiveSkills([builtin, github]).map((s) => s.id)).toEqual(['g']);
    expect(resolveEffectiveSkills([builtin]).map((s) => s.id)).toEqual(['b']);
  });

  it('同名本地技能缺失时由订阅覆盖内置，无 source 的旧本地技能同样优先', () => {
    const builtin = makeSkill({ id: 'b', source: 'builtin:tabs' });
    const legacyLocal = makeSkill({ id: 'legacy', source: undefined });
    expect(resolveEffectiveSkills([builtin, legacyLocal]).map((s) => s.id)).toEqual(['legacy']);
  });

  it('过滤未启用技能，未启用的高优先级记录不覆盖已启用记录', () => {
    const disabledLocal = makeSkill({ id: 'l', source: 'local', enabled: false });
    const github = makeSkill({ id: 'g', source: 'github:o/r' });
    const effective = resolveEffectiveSkills([disabledLocal, github]);
    expect(effective.map((s) => s.id)).toEqual(['g']);
  });

  it('同优先级同名保留首个，不同名称互不影响', () => {
    const first = makeSkill({ id: 'first', source: 'builtin:a', description: 'first' });
    const second = makeSkill({ id: 'second', source: 'builtin:b', description: 'second' });
    const other = makeSkill({ id: 'other', name: 'other-skill', source: 'builtin:c' });

    const effective = resolveEffectiveSkills([first, second, other]);
    expect(effective.map((s) => s.id)).toEqual(['first', 'other']);
  });
});

describe('getOverridingSkill 被覆盖提示', () => {
  it('返回覆盖当前技能的更高优先级生效技能', () => {
    const builtin = makeSkill({ id: 'b', source: 'builtin:tabs' });
    const github = makeSkill({ id: 'g', source: 'github:o/r' });
    const local = makeSkill({ id: 'l', source: 'local' });
    const all = [builtin, github, local];

    expect(getOverridingSkill(builtin, all)?.id).toBe('l');
    expect(getOverridingSkill(github, all)?.id).toBe('l');
    expect(getOverridingSkill(local, all)).toBeUndefined();
  });

  it('未启用或同名仅有一个记录时不被覆盖', () => {
    const disabledBuiltin = makeSkill({ id: 'b', source: 'builtin:tabs', enabled: false });
    const local = makeSkill({ id: 'l', source: 'local' });
    expect(getOverridingSkill(disabledBuiltin, [disabledBuiltin, local])).toBeUndefined();
    expect(getOverridingSkill(local, [local])).toBeUndefined();
  });
});

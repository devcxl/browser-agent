import { describe, it, expect, vi } from 'vitest';
import type { Skill } from '@/shared/types';
import type { ParsedSkill } from '@/shared/github-skill-fetcher';
import { applyPendingSkillChanges, reconcileGitHubSkills } from '../github-skill-sync';

const SOURCE = 'owner/repo';
const SOURCE_LABEL = `github:${SOURCE}`;

function upstream(overrides: Partial<ParsedSkill> = {}): ParsedSkill {
  return {
    name: 'skill-a',
    description: '技能 A',
    prompt: '正文 A',
    resources: [],
    sourcePath: 'skills/a/SKILL.md',
    contentHash: 'hash-a',
    resourceManifest: [],
    validationErrors: [],
    validationWarnings: [],
    ...overrides,
  };
}

function existing(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'skill-1',
    name: 'skill-a',
    description: '技能 A',
    prompt: '正文 A',
    resources: [],
    source: SOURCE_LABEL,
    enabled: false,
    sourcePath: 'skills/a/SKILL.md',
    contentHash: 'hash-a',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('reconcileGitHubSkills', () => {
  it('上游新增技能进入新增待确认项，来源为 github:<source>', () => {
    const { pending, autoUpdates } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [upstream()],
      existing: [],
    });

    expect(autoUpdates).toEqual([]);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      name: 'skill-a',
      sourcePath: 'skills/a/SKILL.md',
      changeType: 'new',
      source: SOURCE_LABEL,
    });
  });

  it('sourcePath 与 contentHash 均相同视为无变化', () => {
    const { pending, autoUpdates } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [upstream()],
      existing: [existing()],
    });

    expect(pending).toEqual([]);
    expect(autoUpdates).toEqual([]);
  });

  it('contentHash 变化进入更新待确认项并携带已有技能 ID', () => {
    const { pending } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [upstream({ contentHash: 'hash-a2', prompt: '新正文' })],
      existing: [existing({ id: 'skill-1' })],
    });

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      changeType: 'update',
      existingSkillId: 'skill-1',
      contentHash: 'hash-a2',
      prompt: '新正文',
    });
  });

  it('目录重命名但内容未变化：自动更新 sourcePath，不进入待确认页', () => {
    const { pending, autoUpdates } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [upstream({ sourcePath: 'skills/moved/SKILL.md' })],
      existing: [existing({ id: 'skill-1', sourcePath: 'skills/a/SKILL.md' })],
    });

    expect(pending).toEqual([]);
    expect(autoUpdates).toEqual([{ id: 'skill-1', sourcePath: 'skills/moved/SKILL.md' }]);
  });

  it('目录重命名且内容变化：进入更新待确认项并记录原 sourcePath', () => {
    const { pending, autoUpdates } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [upstream({ sourcePath: 'skills/moved/SKILL.md', contentHash: 'hash-a2' })],
      existing: [existing({ id: 'skill-1', sourcePath: 'skills/a/SKILL.md' })],
    });

    expect(autoUpdates).toEqual([]);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      changeType: 'update',
      existingSkillId: 'skill-1',
      sourcePath: 'skills/moved/SKILL.md',
      previousSourcePath: 'skills/a/SKILL.md',
    });
  });

  it('上游删除的技能进入删除待确认项', () => {
    const { pending } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [],
      existing: [existing({ id: 'skill-1', name: 'old-skill', prompt: '旧正文' })],
    });

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      changeType: 'delete',
      existingSkillId: 'skill-1',
      name: 'old-skill',
      prompt: '旧正文',
      source: SOURCE_LABEL,
    });
  });

  it('新增/更新项保留标准可选字段', () => {
    const { pending } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [
        upstream({
          license: 'MIT',
          compatibility: '浏览器扩展',
          metadata: { version: '1' },
          allowedTools: 'tab_search',
        }),
      ],
      existing: [],
    });

    expect(pending[0]).toMatchObject({
      license: 'MIT',
      compatibility: '浏览器扩展',
      metadata: { version: '1' },
      allowedTools: 'tab_search',
    });
  });

  it('删除项兼容缺失可选字段的旧技能并保留已有标准字段', () => {
    const legacy: Skill = {
      id: 'legacy-1',
      name: 'legacy-skill',
      description: '旧技能',
      prompt: '',
      resources: [],
      source: SOURCE_LABEL,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    };
    const withFields = existing({
      id: 'full-1',
      name: 'full-skill',
      sourcePath: 'skills/full/SKILL.md',
      license: 'MIT',
      compatibility: '浏览器扩展',
      metadata: { version: '1' },
      allowedTools: 'tab_search',
    });

    const { pending } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [],
      existing: [legacy, withFields],
    });

    const legacyPending = pending.find((item) => item.name === 'legacy-skill')!;
    expect(legacyPending).toMatchObject({
      changeType: 'delete',
      sourcePath: 'legacy-skill',
      contentHash: '',
      prompt: '',
      resources: [],
      resourceManifest: [],
      validationWarnings: [],
    });
    const fullPending = pending.find((item) => item.name === 'full-skill')!;
    expect(fullPending).toMatchObject({
      license: 'MIT',
      compatibility: '浏览器扩展',
      metadata: { version: '1' },
      allowedTools: 'tab_search',
    });
  });

  it('忽略其他来源的同名技能', () => {
    const { pending } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [upstream()],
      existing: [existing({ id: 'builtin-1', source: 'builtin:tabs' })],
    });

    expect(pending).toHaveLength(1);
    expect(pending[0]!.changeType).toBe('new');
  });

  it('混合场景：新增/更新/重命名/删除同时正确对账', () => {
    const { pending, autoUpdates } = reconcileGitHubSkills({
      source: SOURCE,
      upstream: [
        upstream({ name: 'skill-a', sourcePath: 'skills/a/SKILL.md', contentHash: 'hash-a' }),
        upstream({
          name: 'skill-b',
          sourcePath: 'skills/b/SKILL.md',
          contentHash: 'hash-b2',
        }),
        upstream({
          name: 'skill-c',
          sourcePath: 'skills/c-moved/SKILL.md',
          contentHash: 'hash-c',
        }),
        upstream({ name: 'skill-new', sourcePath: 'skills/new/SKILL.md', contentHash: 'hash-n' }),
      ],
      existing: [
        existing({
          id: 'a',
          name: 'skill-a',
          sourcePath: 'skills/a/SKILL.md',
          contentHash: 'hash-a',
        }),
        existing({
          id: 'b',
          name: 'skill-b',
          sourcePath: 'skills/b/SKILL.md',
          contentHash: 'hash-b',
        }),
        existing({
          id: 'c',
          name: 'skill-c',
          sourcePath: 'skills/c/SKILL.md',
          contentHash: 'hash-c',
        }),
        existing({
          id: 'd',
          name: 'skill-d',
          sourcePath: 'skills/d/SKILL.md',
          contentHash: 'hash-d',
        }),
      ],
    });

    expect(autoUpdates).toEqual([{ id: 'c', sourcePath: 'skills/c-moved/SKILL.md' }]);
    const byName = new Map(pending.map((item) => [item.name, item]));
    expect(byName.get('skill-a')).toBeUndefined();
    expect(byName.get('skill-b')?.changeType).toBe('update');
    expect(byName.get('skill-c')).toBeUndefined();
    expect(byName.get('skill-d')?.changeType).toBe('delete');
    expect(byName.get('skill-new')?.changeType).toBe('new');
  });
});

describe('applyPendingSkillChanges', () => {
  function createStore(initial: Skill[]) {
    const skills = new Map(initial.map((skill) => [skill.id, { ...skill }]));
    const store = {
      add: vi.fn(async (skill: Skill) => {
        skills.set(skill.id, { ...skill });
      }),
      update: vi.fn(async (id: string, patch: Partial<Skill>) => {
        const current = skills.get(id);
        if (current) skills.set(id, { ...current, ...patch });
      }),
      remove: vi.fn(async (id: string) => {
        skills.delete(id);
      }),
    };
    return { store, skills };
  }

  it('更新保留已有 enabled 与用户设置；新增默认启用；删除移除；自动更新 sourcePath', async () => {
    const existingSkill = existing({ id: 'skill-1', enabled: false, license: 'MIT' });
    const { store, skills } = createStore([existingSkill]);

    await applyPendingSkillChanges({
      items: [
        {
          id: 'p1',
          name: 'skill-a',
          description: '新描述',
          prompt: '新正文',
          resources: [],
          resourceManifest: [],
          sourcePath: 'skills/a/SKILL.md',
          contentHash: 'hash-a2',
          validationErrors: [],
          validationWarnings: [],
          changeType: 'update',
          existingSkillId: 'skill-1',
          source: SOURCE_LABEL,
        },
        {
          id: 'p2',
          name: 'skill-new',
          description: '新技能',
          prompt: '正文',
          resources: [],
          resourceManifest: [],
          sourcePath: 'skills/new/SKILL.md',
          contentHash: 'hash-n',
          validationErrors: [],
          validationWarnings: [],
          changeType: 'new',
          source: SOURCE_LABEL,
        },
      ],
      autoUpdates: [],
      skillStore: store,
    });

    expect(skills.get('skill-1')).toMatchObject({
      description: '新描述',
      prompt: '新正文',
      enabled: false,
      license: 'MIT',
      contentHash: 'hash-a2',
    });
    const newSkill = Array.from(skills.values()).find((s) => s.name === 'skill-new')!;
    expect(newSkill).toMatchObject({ enabled: true, source: SOURCE_LABEL });
  });

  it('删除项移除已有技能，自动更新只更新 sourcePath', async () => {
    const { store, skills } = createStore([
      existing({ id: 'a', name: 'skill-a', enabled: false }),
      existing({ id: 'b', name: 'skill-b', sourcePath: 'skills/b/SKILL.md' }),
    ]);

    await applyPendingSkillChanges({
      items: [
        {
          id: 'p1',
          name: 'skill-a',
          description: '',
          prompt: '',
          resources: [],
          resourceManifest: [],
          sourcePath: 'skills/a/SKILL.md',
          contentHash: '',
          validationErrors: [],
          validationWarnings: [],
          changeType: 'delete',
          existingSkillId: 'a',
          source: SOURCE_LABEL,
        },
      ],
      autoUpdates: [{ id: 'b', sourcePath: 'skills/b-moved/SKILL.md' }],
      skillStore: store,
    });

    expect(skills.has('a')).toBe(false);
    expect(skills.get('b')).toMatchObject({
      sourcePath: 'skills/b-moved/SKILL.md',
      enabled: false,
    });
  });

  it('存在校验错误时拒绝写入', async () => {
    const { store, skills } = createStore([]);
    await expect(
      applyPendingSkillChanges({
        items: [
          {
            id: 'p1',
            name: 'bad',
            description: '',
            prompt: '',
            resources: [],
            resourceManifest: [],
            sourcePath: 'skills/bad/SKILL.md',
            contentHash: '',
            validationErrors: ['name 为必填项'],
            validationWarnings: [],
            changeType: 'new',
          },
        ],
        autoUpdates: [],
        skillStore: store,
      }),
    ).rejects.toThrow('校验错误');
    expect(skills.size).toBe(0);
    expect(store.add).not.toHaveBeenCalled();
  });
});

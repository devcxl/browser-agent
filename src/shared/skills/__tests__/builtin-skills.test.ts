import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  registerBuiltinSkills,
  CURRENT_VERSION,
  MIGRATION_KEY,
  MIGRATION_VERSION,
  ALL_BUILTIN_SKILLS,
} from '../builtin-skills';
import { SkillStore } from '@/shared/storage';
import { Database } from '@/shared/db/database';
import { createI18nMock } from '@/test/i18n-mock';

const BUILTIN_VERSION_KEY = 'builtin_skills_version';
const DB_NAME = 'browser-agent-db';
const KNOWN_SOURCES = new Set([
  'builtin:tabs',
  'builtin:bookmarks',
  'builtin:windows',
  'builtin:cross',
  'builtin:downloads',
]);

function mockBrowserStorage() {
  const storage: Record<string, unknown> = {};
  const mock = {
    get: vi.fn(async (keys: string | string[] | null) => {
      if (keys === null) return { ...storage };
      const keysArr = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keysArr) {
        if (key in storage) result[key] = storage[key];
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(storage, items);
    }),
  };
  return { mock, storage };
}

async function clearDatabase(): Promise<void> {
  Database.resetInstance();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

describe('builtin-skills', () => {
  let browserMock: ReturnType<typeof mockBrowserStorage>;

  beforeEach(async () => {
    await clearDatabase();
    browserMock = mockBrowserStorage();
    vi.stubGlobal('browser', {
      storage: { local: browserMock.mock },
      i18n: createI18nMock(),
    });
    SkillStore.resetInstance();
  });

  it('CURRENT_VERSION 与迁移版本标记', () => {
    expect(CURRENT_VERSION).toBe(2);
    expect(MIGRATION_KEY).toBe('skills_protocol_version');
    expect(MIGRATION_VERSION).toBe(1);
  });

  it('ALL_BUILTIN_SKILLS 应包含 14 个经标准解析的技能', () => {
    expect(ALL_BUILTIN_SKILLS).toHaveLength(14);
    const names = ALL_BUILTIN_SKILLS.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);

    for (const skill of ALL_BUILTIN_SKILLS) {
      expect(skill.name).toMatch(/^[a-z0-9-]+$/);
      expect(skill.description).toBeTruthy();
      expect(skill.prompt).toBeTruthy();
      expect(skill.resources).toEqual([]);
      expect(KNOWN_SOURCES.has(skill.source)).toBe(true);
      expect(skill.license).toBe('MIT');
      expect(skill.metadata?.category).toBe(skill.source.replace('builtin:', ''));
      expect(skill.sourcePath).toBe(`${skill.name}/SKILL.md`);
      expect(skill.contentHash).toMatch(/^[0-9a-f]{16}$/);
      expect(skill.resourceManifest).toEqual([]);
      expect(skill).not.toHaveProperty('id');
      expect(skill).not.toHaveProperty('enabled');
    }
    const sources = new Set(ALL_BUILTIN_SKILLS.map((s) => s.source));
    expect(sources.size).toBe(5);
  });

  it('首次注册应写入全部内置技能（默认启用）并记录版本标记', async () => {
    await registerBuiltinSkills();

    const store = SkillStore.getInstance();
    const skills = await store.getAll();
    expect(skills).toHaveLength(14);
    for (const skill of skills) {
      expect(skill.enabled).toBe(true);
      expect(skill.source).toMatch(/^builtin:/);
      expect(skill.license).toBe('MIT');
      expect(skill.sourcePath).toBe(`${skill.name}/SKILL.md`);
      const content = await store.getContent(skill.id);
      expect(content?.prompt).toBeTruthy();
    }
    expect(browserMock.storage[MIGRATION_KEY]).toBe(MIGRATION_VERSION);
    expect(browserMock.storage[BUILTIN_VERSION_KEY]).toBe(CURRENT_VERSION);
  });

  it('版本一致且内置技能已存在时应跳过（不重复添加、不覆盖用户改动）', async () => {
    await registerBuiltinSkills();
    const store = SkillStore.getInstance();
    const first = (await store.getAll())[0]!;
    await store.update(first.id, { enabled: false });
    const now = Date.now();
    await store.add({
      id: 'custom-1',
      name: 'custom-skill',
      description: '自定义技能',
      prompt: '自定义正文',
      resources: [],
      source: 'local',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });

    await registerBuiltinSkills();

    const skills = await store.getAll();
    expect(skills).toHaveLength(15);
    expect(skills.find((s) => s.id === first.id)?.enabled).toBe(false);
    expect(skills.some((s) => s.id === 'custom-1')).toBe(true);
  });

  it('升级时一次性清空 skills + skillContents，重新注册内置技能并保留订阅', async () => {
    const db = Database.getInstance();
    await db.putSkillContent({ skillId: 'legacy-1', prompt: '旧正文', resources: [] });
    browserMock.storage.skills = [
      {
        id: 'legacy-1',
        name: 'legacy-skill',
        description: '旧技能',
        prompt: '',
        resources: [],
        source: 'github:owner/repo',
        enabled: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    browserMock.storage.skillSubscriptions = [
      {
        id: 'sub-1',
        source: 'owner/repo',
        type: 'github',
        enabled: true,
        lastSyncedAt: null,
        createdAt: 1,
      },
    ];
    browserMock.storage[BUILTIN_VERSION_KEY] = 1;

    await registerBuiltinSkills();

    const store = SkillStore.getInstance();
    const skills = await store.getAll();
    expect(skills.some((s) => s.id === 'legacy-1')).toBe(false);
    expect(skills).toHaveLength(14);
    expect(await db.getSkillContent('legacy-1')).toBeUndefined();
    expect(browserMock.storage.skillSubscriptions).toHaveLength(1);
    expect(browserMock.storage[MIGRATION_KEY]).toBe(MIGRATION_VERSION);
    expect(browserMock.storage[BUILTIN_VERSION_KEY]).toBe(CURRENT_VERSION);
  });

  it('清空重建只执行一次（标记存在时不清空新数据）', async () => {
    await registerBuiltinSkills();
    const store = SkillStore.getInstance();
    const now = Date.now();
    await store.add({
      id: 'after-migration',
      name: 'after-migration',
      description: '迁移后新增',
      prompt: '正文',
      resources: [],
      source: 'local',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });

    await registerBuiltinSkills();

    const skills = await store.getAll();
    expect(skills.some((s) => s.id === 'after-migration')).toBe(true);
    expect(skills).toHaveLength(15);
  });

  it('内置版本过期时更新已存在的内置技能字段', async () => {
    await registerBuiltinSkills();
    const store = SkillStore.getInstance();
    const before = await store.getAll();
    const target = before.find((s) => s.name === 'tab-cleanup')!;
    await store.update(target.id, { description: '旧描述', prompt: '旧正文', license: undefined });
    browserMock.storage[BUILTIN_VERSION_KEY] = 1;

    await registerBuiltinSkills();

    const updated = (await store.getAll()).find((s) => s.name === 'tab-cleanup')!;
    const def = ALL_BUILTIN_SKILLS.find((s) => s.name === 'tab-cleanup')!;
    expect(updated.description).toBe(def.description);
    expect(updated.license).toBe(def.license);
    expect(updated.contentHash).toBe(def.contentHash);
    expect((await store.getContent(target.id))?.prompt).toBe(def.prompt);
    expect(browserMock.storage[BUILTIN_VERSION_KEY]).toBe(CURRENT_VERSION);
  });
});

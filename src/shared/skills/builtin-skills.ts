/**
 * 内置技能注册 — 扩展启动时自动注册到 SkillStore
 *
 * 14 个内置技能以随包静态 SKILL.md 目录资源存在（见 ./builtin），
 * 与外部技能共用同一标准解析/校验路径。source 保留 "builtin:<category>" 约定。
 */
import type { Skill } from '@/shared/types';
import { getBuiltinSkills, type BuiltinSkillDef } from './builtin';

const BUILTIN_VERSION_KEY = 'builtin_skills_version';
const CURRENT_VERSION = 2;
/** 旧数据清空重建标记：保证只执行一次，不改 DB_VERSION */
const MIGRATION_KEY = 'skills_protocol_version';
const MIGRATION_VERSION = 1;

/** 聚合内置技能定义（标准解析路径产出，解析失败会在导入/测试期抛出） */
export const ALL_BUILTIN_SKILLS: BuiltinSkillDef[] = getBuiltinSkills();

function builtinUpdateFields(def: BuiltinSkillDef): Partial<Skill> {
  return {
    description: def.description,
    prompt: def.prompt,
    resources: def.resources,
    license: def.license,
    compatibility: def.compatibility,
    metadata: def.metadata,
    allowedTools: def.allowedTools,
    sourcePath: def.sourcePath,
    contentHash: def.contentHash,
    resourceManifest: def.resourceManifest,
    validationWarnings: def.validationWarnings,
  };
}

export async function registerBuiltinSkills(): Promise<void> {
  const { SkillStore } = await import('@/shared/storage');
  const skillStore = SkillStore.getInstance();

  // 旧数据迁移：一次性清空 skills + skillContents，保留 skillSubscriptions
  const migrationResult = (await browser.storage.local.get(MIGRATION_KEY)) as Record<
    string,
    unknown
  >;
  if (migrationResult[MIGRATION_KEY] !== MIGRATION_VERSION) {
    await skillStore.clearAll();
    await browser.storage.local.set({ [MIGRATION_KEY]: MIGRATION_VERSION });
  }

  const result = await browser.storage.local.get(BUILTIN_VERSION_KEY);
  const storedVersion = (result as Record<string, unknown>)[BUILTIN_VERSION_KEY] as
    number | undefined;
  const needsUpdate = storedVersion !== CURRENT_VERSION;

  const existingSkills = await skillStore.getAll();

  for (const def of ALL_BUILTIN_SKILLS) {
    const existing = existingSkills.find(
      (s: Skill) => s.source === def.source && s.name === def.name,
    );

    if (existing) {
      if (needsUpdate) {
        await skillStore.update(existing.id, builtinUpdateFields(def));
      }
    } else {
      const now = Date.now();
      await skillStore.add({
        id: crypto.randomUUID(),
        ...def,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  if (needsUpdate) {
    await browser.storage.local.set({ [BUILTIN_VERSION_KEY]: CURRENT_VERSION });
  }
}

export { CURRENT_VERSION, MIGRATION_KEY, MIGRATION_VERSION, ALL_BUILTIN_SKILLS as BUILTIN_SKILLS };

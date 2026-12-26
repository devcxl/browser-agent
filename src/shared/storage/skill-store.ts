import type { Skill, ISkillStore, SkillResource, SkillResourceManifest } from '@/shared/types';
import { Database } from '@/shared/db/database';
import { buildResourceManifest, isBinaryResource } from '@/shared/skills/skill-parser';

const STORAGE_KEY = 'skills';

const CONTENT_FIELDS = ['prompt', 'resources'] as const;

function pickMeta(skill: Skill): Skill {
  const meta = { ...skill };
  for (const field of CONTENT_FIELDS) {
    delete (meta as Record<string, unknown>)[field];
  }
  return { ...meta, prompt: '', resources: [] };
}

/** 过滤掉二进制资源（只记清单不存内容） */
function filterTextResources(
  resources: SkillResource[],
  manifest?: SkillResourceManifest[],
): SkillResource[] {
  const binaryPaths = new Set(
    (manifest ?? [])
      .filter((entry) => entry.type === 'binary' || !entry.readable)
      .map((e) => e.path),
  );
  return resources.filter((r) => !binaryPaths.has(r.path) && !isBinaryResource(r));
}

export class SkillStore implements ISkillStore {
  private static instance: SkillStore | null = null;
  private storage: typeof browser.storage.local;

  static getInstance(): SkillStore {
    if (!SkillStore.instance) {
      SkillStore.instance = new SkillStore();
    }
    return SkillStore.instance;
  }

  static resetInstance(): void {
    SkillStore.instance = null;
  }

  constructor() {
    this.storage = browser.storage.local;
  }

  private async readMeta(): Promise<Skill[]> {
    const result = await this.storage.get(STORAGE_KEY);
    const skills = result[STORAGE_KEY];
    return Array.isArray(skills) ? (skills as Skill[]) : [];
  }

  private async writeMeta(skills: Skill[]): Promise<void> {
    const metaOnly = skills.map(pickMeta);
    await this.storage.set({ [STORAGE_KEY]: metaOnly });
  }

  private async ensureDb(): Promise<Database> {
    return Database.getInstance();
  }

  async getAll(): Promise<Skill[]> {
    return this.readMeta();
  }

  async getEnabled(): Promise<Skill[]> {
    const skills = await this.readMeta();
    return skills.filter((s) => s.enabled === true);
  }

  async save(skills: Skill[]): Promise<void> {
    const db = await this.ensureDb();
    const metas: Skill[] = [];
    for (const skill of skills) {
      const manifest =
        skill.resourceManifest ??
        (skill.resources.length > 0 ? buildResourceManifest(skill.resources) : undefined);
      const meta = pickMeta(skill);
      if (manifest !== undefined) {
        meta.resourceManifest = manifest;
      }
      metas.push(meta);
      const textResources = filterTextResources(skill.resources, manifest);
      if (skill.prompt || textResources.length > 0) {
        await db.putSkillContent({
          skillId: skill.id,
          prompt: skill.prompt,
          resources: textResources,
        });
      }
    }
    await this.storage.set({ [STORAGE_KEY]: metas });
  }

  async add(skill: Skill): Promise<void> {
    const db = await this.ensureDb();
    const manifest =
      skill.resourceManifest ??
      (skill.resources.length > 0 ? buildResourceManifest(skill.resources) : undefined);
    const meta = pickMeta(skill);
    if (manifest !== undefined) {
      meta.resourceManifest = manifest;
    }
    const skills = await this.readMeta();
    skills.push(meta);
    await this.writeMeta(skills);
    const textResources = filterTextResources(skill.resources, manifest);
    if (skill.prompt || textResources.length > 0) {
      await db.putSkillContent({
        skillId: skill.id,
        prompt: skill.prompt,
        resources: textResources,
      });
    }
  }

  async update(id: string, patch: Partial<Skill>): Promise<void> {
    const db = await this.ensureDb();
    const skills = await this.readMeta();
    const index = skills.findIndex((s) => s.id === id);
    if (index === -1) return;

    const hasContentPatch = 'prompt' in patch || 'resources' in patch;

    const metaPatch = { ...patch };
    for (const field of CONTENT_FIELDS) {
      delete (metaPatch as Record<string, unknown>)[field];
    }
    if ('resources' in patch && !('resourceManifest' in patch)) {
      metaPatch.resourceManifest =
        patch.resources && patch.resources.length > 0 ? buildResourceManifest(patch.resources) : [];
    }

    skills[index] = {
      ...skills[index],
      ...metaPatch,
      updatedAt: Date.now(),
    } as Skill;

    await this.writeMeta(skills);

    if (hasContentPatch) {
      const existing = await db.getSkillContent(id);
      const resources = patch.resources ?? existing?.resources ?? [];
      const manifest =
        patch.resourceManifest ?? metaPatch.resourceManifest ?? skills[index]?.resourceManifest;
      await db.putSkillContent({
        skillId: id,
        prompt: patch.prompt ?? existing?.prompt ?? '',
        resources: patch.resources ? filterTextResources(resources, manifest) : resources,
      });
    }
  }

  async remove(id: string): Promise<void> {
    const db = await this.ensureDb();
    const skills = await this.readMeta();
    const filtered = skills.filter((s) => s.id !== id);
    if (filtered.length === skills.length) return;
    await this.writeMeta(filtered);
    await db.deleteSkillContent(id);
  }

  /** 清空所有技能元数据与正文/文本资源（不触碰 skillSubscriptions） */
  async clearAll(): Promise<void> {
    const db = await this.ensureDb();
    await this.storage.set({ [STORAGE_KEY]: [] });
    await db.clearSkillContents();
  }

  async getContent(
    skillId: string,
  ): Promise<{ prompt: string; resources: SkillResource[] } | null> {
    const db = await this.ensureDb();
    const content = await db.getSkillContent(skillId);
    if (!content) return null;
    return { prompt: content.prompt, resources: content.resources };
  }

  async loadReady(skills: Skill[]): Promise<Skill[]> {
    const db = await this.ensureDb();
    return Promise.all(
      skills.map(async (skill) => {
        const content = await db.getSkillContent(skill.id);
        return {
          ...skill,
          prompt: content?.prompt ?? '',
          resources: content?.resources ?? [],
        };
      }),
    );
  }

  onChange(callback: (skills: Skill[]) => void): () => void {
    const handler = (changes: Record<string, chrome.storage.StorageChange>) => {
      const skillsChange = changes[STORAGE_KEY];
      if (skillsChange) {
        callback((skillsChange.newValue as Skill[]) ?? []);
      }
    };
    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }
}

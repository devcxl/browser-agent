/**
 * 内置技能定义 — 扩展启动时自动注册到 SkillStore
 *
 * 每个 skill 的 prompt 是 LLM 的执行指令，告诉 Agent 如何组合底层工具完成高级操作。
 * source 字段用于版本管理和匹配，格式为 "builtin:{category}:{name}"。
 */
import type { Skill } from '@/shared/types';
import type { SkillDef } from './builtin/types';
import { tabCleanup, tabSorter, tabWorkspace, tabRescue, focusMode } from './builtin/tab-skills';
import { bookmarkDedup, bookmarkOrganizer, bookmarkValidator } from './builtin/bookmark-skills';
import {
  windowMerger,
  researchMode,
  readingList,
  privacyCleanup,
  pageScraper,
  downloadCleanup,
} from './builtin/workflow-skills';

const BUILTIN_VERSION_KEY = 'builtin_skills_version';
const CURRENT_VERSION = 1;

// ─── Aggregation ──────────────────────────────────────

const ALL_BUILTIN_SKILLS: SkillDef[] = [
  tabCleanup,
  tabSorter,
  tabWorkspace,
  tabRescue,
  focusMode,
  bookmarkDedup,
  bookmarkOrganizer,
  bookmarkValidator,
  windowMerger,
  researchMode,
  readingList,
  privacyCleanup,
  pageScraper,
  downloadCleanup,
];

export async function registerBuiltinSkills(): Promise<void> {
  const { SkillStore } = await import('@/shared/storage');
  const skillStore = SkillStore.getInstance();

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
        await skillStore.update(existing.id, {
          description: def.description,
          prompt: def.prompt,
          resources: def.resources,
        });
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

export { CURRENT_VERSION, ALL_BUILTIN_SKILLS };

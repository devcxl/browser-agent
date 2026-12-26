/**
 * 随包内置技能：14 个 SKILL.md 目录资源，经标准解析路径加载。
 * 每个技能目录位于 src/shared/skills/builtin/<name>/SKILL.md，通过 Vite `?raw` 打包。
 */
import type { SkillResource, SkillResourceManifest } from '@/shared/types';
import { parseSkillMarkdown } from '../skill-parser';

import tabCleanupRaw from './tab-cleanup/SKILL.md?raw';
import tabSorterRaw from './tab-sorter/SKILL.md?raw';
import tabWorkspaceRaw from './tab-workspace/SKILL.md?raw';
import tabRescueRaw from './tab-rescue/SKILL.md?raw';
import focusModeRaw from './focus-mode/SKILL.md?raw';
import bookmarkDedupRaw from './bookmark-dedup/SKILL.md?raw';
import bookmarkOrganizerRaw from './bookmark-organizer/SKILL.md?raw';
import bookmarkValidatorRaw from './bookmark-validator/SKILL.md?raw';
import windowMergerRaw from './window-merger/SKILL.md?raw';
import researchModeRaw from './research-mode/SKILL.md?raw';
import readingListRaw from './reading-list/SKILL.md?raw';
import privacyCleanupRaw from './privacy-cleanup/SKILL.md?raw';
import pageScraperRaw from './page-scraper/SKILL.md?raw';
import downloadCleanupRaw from './download-cleanup/SKILL.md?raw';

export interface BuiltinSkillDef {
  name: string;
  description: string;
  prompt: string;
  resources: SkillResource[];
  source: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string;
  sourcePath: string;
  contentHash: string;
  resourceManifest: SkillResourceManifest[];
  validationWarnings?: string[];
}

interface BuiltinAsset {
  dirName: string;
  category: string;
  raw: string;
}

const BUILTIN_ASSETS: BuiltinAsset[] = [
  { dirName: 'tab-cleanup', category: 'tabs', raw: tabCleanupRaw },
  { dirName: 'tab-sorter', category: 'tabs', raw: tabSorterRaw },
  { dirName: 'tab-workspace', category: 'tabs', raw: tabWorkspaceRaw },
  { dirName: 'tab-rescue', category: 'tabs', raw: tabRescueRaw },
  { dirName: 'focus-mode', category: 'tabs', raw: focusModeRaw },
  { dirName: 'bookmark-dedup', category: 'bookmarks', raw: bookmarkDedupRaw },
  { dirName: 'bookmark-organizer', category: 'bookmarks', raw: bookmarkOrganizerRaw },
  { dirName: 'bookmark-validator', category: 'bookmarks', raw: bookmarkValidatorRaw },
  { dirName: 'window-merger', category: 'windows', raw: windowMergerRaw },
  { dirName: 'research-mode', category: 'cross', raw: researchModeRaw },
  { dirName: 'reading-list', category: 'cross', raw: readingListRaw },
  { dirName: 'privacy-cleanup', category: 'cross', raw: privacyCleanupRaw },
  { dirName: 'page-scraper', category: 'cross', raw: pageScraperRaw },
  { dirName: 'download-cleanup', category: 'downloads', raw: downloadCleanupRaw },
];

let cached: BuiltinSkillDef[] | null = null;

/** 按标准解析路径加载全部内置技能；解析错误在模块加载/测试期暴露。 */
export function getBuiltinSkills(): BuiltinSkillDef[] {
  if (cached) return cached;
  const skills: BuiltinSkillDef[] = [];
  for (const asset of BUILTIN_ASSETS) {
    const result = parseSkillMarkdown(asset.raw, {
      mode: 'strict',
      dirName: asset.dirName,
      sourcePath: `${asset.dirName}/SKILL.md`,
    });
    if (!result.ok || !result.skill) {
      throw new Error(`内置技能 ${asset.dirName} 解析失败: ${result.errors.join('; ')}`);
    }
    const parsed = result.skill;
    skills.push({
      name: parsed.name,
      description: parsed.description,
      prompt: parsed.prompt,
      resources: [],
      source: `builtin:${asset.category}`,
      ...(parsed.license !== undefined ? { license: parsed.license } : {}),
      ...(parsed.compatibility !== undefined ? { compatibility: parsed.compatibility } : {}),
      ...(parsed.metadata !== undefined ? { metadata: parsed.metadata } : {}),
      ...(parsed.allowedTools !== undefined ? { allowedTools: parsed.allowedTools } : {}),
      sourcePath: parsed.sourcePath ?? `${asset.dirName}/SKILL.md`,
      contentHash: parsed.contentHash,
      resourceManifest: parsed.resourceManifest,
      ...(parsed.validationWarnings.length > 0
        ? { validationWarnings: parsed.validationWarnings }
        : {}),
    });
  }
  cached = skills;
  return skills;
}

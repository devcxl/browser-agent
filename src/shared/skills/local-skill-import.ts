import type { Skill, SkillResource, SkillResourceManifest } from '@/shared/types';
import { computeSkillContentHash, isBinaryResource, parseSkillMarkdown } from './skill-parser';

export type PendingSkillChangeType = 'new' | 'update' | 'delete';

/** 待确认项（仅存在于本次导入/同步的 UI 状态中，不持久化） */
export interface PendingSkill {
  id: string;
  name: string;
  description: string;
  prompt: string;
  resources: SkillResource[];
  resourceManifest: SkillResourceManifest[];
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string;
  sourcePath: string;
  contentHash: string;
  validationErrors: string[];
  validationWarnings: string[];
  /** 新增 / 更新 / 删除 */
  changeType: PendingSkillChangeType;
  /** 已有技能 ID（更新/删除时） */
  existingSkillId?: string;
  /** 技能来源标识：'local' 或 'github:<source>'；缺省视为 local */
  source?: string;
  /** 重命名场景下原 sourcePath */
  previousSourcePath?: string;
}

/** 兼容旧引用：本地导入待确认项是通用待确认项的一种 */
export type PendingLocalSkill = PendingSkill;

/** 判断技能是否属于本地导入来源（兼容旧的无 source 本地技能） */
export function isLocalSkill(skill: Skill): boolean {
  return skill.source === 'local' || !skill.source;
}

/** 仅 scripts/*.js 与 scripts/*.mjs 可按脚本执行规格执行，其余只读 */
export function isExecutableScriptPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.js') || lower.endsWith('.mjs');
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function normalizeRelativePath(raw: string): string | null {
  const segments = raw.split('/').filter((s) => s.length > 0 && s !== '.');
  if (segments.length === 0 || segments.includes('..')) return null;
  return segments.join('/');
}

function readFileText(file: File): Promise<string> {
  return file.text();
}

interface SkillFileEntry {
  path: string;
  file: File;
}

let pendingIdSeq = 0;
function nextPendingId(): string {
  pendingIdSeq += 1;
  return `pending-local-${pendingIdSeq}`;
}

interface BuildPendingInput {
  dirName?: string;
  sourcePath: string;
  rawSkillMd: string | null;
  resourceEntries: SkillFileEntry[];
  existingLocalSkills: Skill[];
  warnings: string[];
}

async function buildPendingLocalSkill(input: BuildPendingInput): Promise<PendingLocalSkill> {
  const warnings = [...input.warnings];
  const errors: string[] = [];
  let parsedSkill: NonNullable<ReturnType<typeof parseSkillMarkdown>['skill']> | undefined;

  if (input.rawSkillMd === null) {
    errors.push('缺少 SKILL.md');
  } else {
    const parsed = parseSkillMarkdown(input.rawSkillMd, {
      mode: 'strict',
      ...(input.dirName ? { dirName: input.dirName } : {}),
      sourcePath: input.sourcePath,
    });
    errors.push(...parsed.errors);
    warnings.push(...parsed.warnings);
    parsedSkill = parsed.skill;
  }

  const resources: SkillResource[] = [];
  const resourceManifest: SkillResourceManifest[] = [];

  for (const { path, file } of input.resourceEntries) {
    if (path.startsWith('scripts/') && !isExecutableScriptPath(path)) {
      warnings.push(`scripts/ 中的非 JS 脚本只读不执行: ${path}`);
    }

    if (isBinaryResource({ path, content: '' })) {
      resourceManifest.push({ path, size: file.size, type: 'binary', readable: false });
      warnings.push(`二进制资源仅记录清单，不存储内容: ${path}`);
      continue;
    }

    const content = await readFileText(file);
    if (isBinaryResource({ path, content })) {
      resourceManifest.push({ path, size: file.size, type: 'binary', readable: false });
      warnings.push(`二进制资源仅记录清单，不存储内容: ${path}`);
      continue;
    }

    resources.push({ path, content });
    resourceManifest.push({
      path,
      size: utf8ByteLength(content),
      type: 'text',
      readable: true,
    });
  }

  const name = parsedSkill?.name ?? input.dirName ?? '';
  const description = parsedSkill?.description ?? '';
  const prompt = parsedSkill?.prompt ?? '';
  const contentHash = computeSkillContentHash(prompt, resources);
  const existing = name
    ? input.existingLocalSkills.find((s) => isLocalSkill(s) && s.name === name)
    : undefined;

  return {
    id: nextPendingId(),
    name,
    description,
    prompt,
    resources,
    resourceManifest,
    ...(parsedSkill?.license !== undefined ? { license: parsedSkill.license } : {}),
    ...(parsedSkill?.compatibility !== undefined
      ? { compatibility: parsedSkill.compatibility }
      : {}),
    ...(parsedSkill?.metadata !== undefined ? { metadata: parsedSkill.metadata } : {}),
    ...(parsedSkill?.allowedTools !== undefined ? { allowedTools: parsedSkill.allowedTools } : {}),
    sourcePath: input.sourcePath,
    contentHash,
    validationErrors: errors,
    validationWarnings: warnings,
    changeType: existing ? 'update' : 'new',
    source: 'local',
    ...(existing ? { existingSkillId: existing.id } : {}),
  };
}

/**
 * 目录上传：所选目录作为一个技能目录，读取根 SKILL.md 与其余资源。
 * 二进制资源只记清单不读内容。
 */
export async function readDirectorySkill(
  files: File[],
  existingLocalSkills: Skill[],
): Promise<PendingLocalSkill> {
  const warnings: string[] = [];
  let dirName: string | undefined;
  const entries: SkillFileEntry[] = [];

  for (const file of files) {
    const relative = file.webkitRelativePath || file.name;
    const segments = relative.split('/').filter(Boolean);

    if (segments.length > 1 && !dirName) {
      dirName = segments[0];
    }
    const rest = segments.length > 1 ? segments.slice(1) : segments;
    const path = normalizeRelativePath(rest.join('/'));
    if (!path) {
      warnings.push(`忽略非法资源路径: ${relative}`);
      continue;
    }
    entries.push({ path, file });
  }

  entries.sort((a, b) => a.path.localeCompare(b.path));

  const skillMdEntry = entries.find((entry) => entry.path === 'SKILL.md');
  const resourceEntries = entries.filter((entry) => entry.path !== 'SKILL.md');
  const sourcePath = dirName ? `${dirName}/SKILL.md` : 'SKILL.md';
  const rawSkillMd = skillMdEntry ? await readFileText(skillMdEntry.file) : null;

  return buildPendingLocalSkill({
    dirName,
    sourcePath,
    rawSkillMd,
    resourceEntries,
    existingLocalSkills,
    warnings,
  });
}

/** 单文件上传：仅读取 SKILL.md，资源为空 */
export async function readSingleSkillFile(
  file: File,
  existingLocalSkills: Skill[],
): Promise<PendingLocalSkill> {
  const rawSkillMd = await readFileText(file);
  return buildPendingLocalSkill({
    sourcePath: 'SKILL.md',
    rawSkillMd,
    resourceEntries: [],
    existingLocalSkills,
    warnings: [],
  });
}

/** 将待确认项转换为本地技能字段（确认后写入 SkillStore） */
export function pendingSkillFields(
  pending: PendingLocalSkill,
): Omit<Skill, 'id' | 'enabled' | 'createdAt' | 'updatedAt'> {
  return {
    name: pending.name,
    description: pending.description,
    prompt: pending.prompt,
    resources: pending.resources,
    source: pending.source ?? 'local',
    ...(pending.license !== undefined ? { license: pending.license } : {}),
    ...(pending.compatibility !== undefined ? { compatibility: pending.compatibility } : {}),
    ...(pending.metadata !== undefined ? { metadata: pending.metadata } : {}),
    ...(pending.allowedTools !== undefined ? { allowedTools: pending.allowedTools } : {}),
    sourcePath: pending.sourcePath,
    contentHash: pending.contentHash,
    resourceManifest: pending.resourceManifest,
    validationWarnings: pending.validationWarnings,
  };
}

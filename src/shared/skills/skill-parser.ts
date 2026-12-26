import { parse as parseYaml } from 'yaml';
import type { SkillResource, SkillResourceManifest } from '@/shared/types';

/** Agent Skills 标准 frontmatter 允许的 6 个字段 */
export const STANDARD_FRONTMATTER_FIELDS = [
  'name',
  'description',
  'license',
  'compatibility',
  'metadata',
  'allowed-tools',
] as const;

const STANDARD_FIELD_SET = new Set<string>(STANDARD_FRONTMATTER_FIELDS);

const XML_TAG_RE = /<\/?[a-zA-Z][^>]*>/;
const RESERVED_NAME_RE = /anthropic|claude/i;
const NAME_RE = /^[a-z0-9-]+$/;

export interface SkillFields {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string;
}

export interface ParsedSkillResult {
  ok: boolean;
  /** 宽松加载时因致命问题（无法解析 / 无 description）被跳过 */
  skipped: boolean;
  skill?: SkillFields & {
    prompt: string;
    sourcePath?: string;
    contentHash: string;
    resourceManifest: SkillResourceManifest[];
    validationWarnings: string[];
  };
  errors: string[];
  warnings: string[];
}

export interface ParseSkillOptions {
  mode?: 'strict' | 'lenient';
  /** 技能目录名，用于 name 与目录名一致性校验 */
  dirName?: string;
  sourcePath?: string;
}

interface SplitFrontmatter {
  ok: boolean;
  error?: string;
  yamlText?: string;
  body?: string;
}

function splitFrontmatter(raw: string): SplitFrontmatter {
  const match = raw.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  if (!match) {
    return { ok: false, error: '缺少 YAML frontmatter（SKILL.md 必须以 --- 开头）' };
  }
  return { ok: true, yamlText: match[1] ?? '', body: (match[2] ?? '').trim() };
}

function validateName(name: unknown): string[] {
  const errors: string[] = [];
  if (typeof name !== 'string' || name.length === 0) {
    return ['name 为必填项'];
  }
  if (name.length > 64) {
    errors.push('name 必须为 1–64 个字符');
  }
  if (!NAME_RE.test(name)) {
    errors.push('name 只能包含小写 ASCII 字母、数字和连字符');
  }
  if (name.startsWith('-') || name.endsWith('-')) {
    errors.push('name 不能以连字符开头或结尾');
  }
  if (name.includes('--')) {
    errors.push('name 不能包含连续连字符');
  }
  if (RESERVED_NAME_RE.test(name)) {
    errors.push('name 不能包含保留词 anthropic / claude');
  }
  if (XML_TAG_RE.test(name)) {
    errors.push('name 不能包含 XML 标签');
  }
  return errors;
}

function validateDescription(description: unknown): string[] {
  if (typeof description !== 'string' || description.trim().length === 0) {
    return ['description 为必填项'];
  }
  const errors: string[] = [];
  if (description.length > 1024) {
    errors.push('description 不能超过 1024 个字符');
  }
  if (XML_TAG_RE.test(description)) {
    errors.push('description 不能包含 XML 标签');
  }
  return errors;
}

function normalizeMetadata(value: unknown): {
  metadata?: Record<string, string>;
  errors: string[];
} {
  if (value === undefined) return { errors: [] };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { errors: ['metadata 必须为字符串键值映射'] };
  }
  const errors: string[] = [];
  const metadata: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      metadata[key] = String(raw);
    } else if (raw === null) {
      metadata[key] = '';
    } else {
      errors.push(`metadata.${key} 必须为字符串`);
    }
  }
  return { metadata, errors };
}

/**
 * 解析 SKILL.md。
 * - strict：写入/同步/导入时使用，任何校验错误都阻断（ok=false）。
 * - lenient：加载已有数据/内部注册时使用，仅无法解析或缺少 description 时跳过；
 *   其余问题加载并记录到 validationWarnings。
 */
export function parseSkillMarkdown(
  raw: string,
  options: ParseSkillOptions = {},
): ParsedSkillResult {
  const mode = options.mode ?? 'strict';
  const warnings: string[] = [];

  const split = splitFrontmatter(raw);
  if (!split.ok) {
    return { ok: false, skipped: mode === 'lenient', errors: [split.error!], warnings };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(split.yamlText ?? '');
  } catch (err) {
    return {
      ok: false,
      skipped: mode === 'lenient',
      errors: [`YAML frontmatter 解析失败: ${(err as Error).message}`],
      warnings,
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      skipped: mode === 'lenient',
      errors: ['frontmatter 必须为键值映射'],
      warnings,
    };
  }

  const fm = parsed as Record<string, unknown>;
  const prompt = split.body ?? '';
  const fatal: string[] = [];
  const issues: string[] = [];

  // 白名单字段
  for (const key of Object.keys(fm)) {
    if (!STANDARD_FIELD_SET.has(key)) {
      issues.push(`不支持的 frontmatter 字段: ${key}`);
    }
  }

  // name
  const rawName = fm.name;
  const nameErrors = validateName(rawName);
  let name = typeof rawName === 'string' ? rawName : '';
  if (nameErrors.length > 0) {
    issues.push(...nameErrors);
    if (mode === 'lenient') {
      // 宽松加载：非法/缺失 name 回退到目录名
      name = options.dirName ?? '';
    }
  } else if (options.dirName && name !== options.dirName) {
    const msg = `name 必须与目录名一致（目录名: ${options.dirName}，name: ${name}）`;
    issues.push(msg);
    if (mode === 'lenient') {
      name = options.dirName;
    }
  }

  // description
  const descriptionErrors = validateDescription(fm.description);
  if (descriptionErrors.length > 0) {
    if (mode === 'lenient') {
      // 宽松加载：description 缺失/为空直接跳过
      fatal.push(...descriptionErrors);
    } else {
      issues.push(...descriptionErrors);
    }
  }
  const description = typeof fm.description === 'string' ? fm.description.trim() : '';

  // compatibility
  let compatibility: string | undefined;
  if (fm.compatibility !== undefined) {
    if (typeof fm.compatibility !== 'string') {
      issues.push('compatibility 必须为字符串');
    } else {
      if (fm.compatibility.length > 500) {
        issues.push('compatibility 不能超过 500 个字符');
      }
      compatibility = fm.compatibility;
    }
  }

  // license
  let license: string | undefined;
  if (fm.license !== undefined) {
    if (typeof fm.license !== 'string') {
      issues.push('license 必须为字符串');
    } else {
      license = fm.license;
    }
  }

  // metadata
  const metaResult = normalizeMetadata(fm.metadata);
  issues.push(...metaResult.errors);

  // allowed-tools
  let allowedTools: string | undefined;
  if (fm['allowed-tools'] !== undefined) {
    if (typeof fm['allowed-tools'] !== 'string') {
      issues.push('allowed-tools 必须为字符串');
    } else {
      allowedTools = fm['allowed-tools'];
    }
  }

  if (fatal.length > 0) {
    return { ok: false, skipped: true, errors: fatal, warnings };
  }

  if (mode === 'strict') {
    if (issues.length > 0) {
      return { ok: false, skipped: false, errors: issues, warnings };
    }
  } else {
    warnings.push(...issues);
  }

  const resources: SkillResource[] = [];
  const fields: SkillFields = {
    name,
    description,
    ...(license !== undefined ? { license } : {}),
    ...(compatibility !== undefined ? { compatibility } : {}),
    ...(metaResult.metadata !== undefined ? { metadata: metaResult.metadata } : {}),
    ...(allowedTools !== undefined ? { allowedTools } : {}),
  };

  return {
    ok: true,
    skipped: false,
    errors: [],
    warnings,
    skill: {
      ...fields,
      prompt,
      ...(options.sourcePath ? { sourcePath: options.sourcePath } : {}),
      contentHash: computeSkillContentHash(prompt, resources),
      resourceManifest: [],
      validationWarnings: warnings,
    },
  };
}

// ─── 资源清单与内容摘要 ──────────────────────────────

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'svgz',
  'pdf',
  'zip',
  'gz',
  'tar',
  'rar',
  '7z',
  'wasm',
  'mp3',
  'wav',
  'ogg',
  'flac',
  'mp4',
  'webm',
  'mov',
  'avi',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
]);

/** 判断资源是否为二进制（按扩展名或内容中的 NUL 字节） */
export function isBinaryResource(resource: SkillResource): boolean {
  const path = resource.path.toLowerCase();
  const dot = path.lastIndexOf('.');
  if (dot >= 0) {
    const ext = path.slice(dot + 1);
    if (BINARY_EXTENSIONS.has(ext)) return true;
  }
  return resource.content.includes('\u0000');
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 仅 scripts/*.js 与 scripts/*.mjs 可按脚本执行规格执行，其余只读 */
export function isExecutableScriptPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.js') || lower.endsWith('.mjs');
}

/** 生成资源清单：文本可读，二进制只记清单不可读 */
export function buildResourceManifest(resources: SkillResource[]): SkillResourceManifest[] {
  return resources.map((resource) => {
    const binary = isBinaryResource(resource);
    return {
      path: resource.path,
      size: utf8ByteLength(resource.content),
      type: binary ? 'binary' : 'text',
      readable: !binary,
    };
  });
}

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** 正文 + 资源内容的确定性摘要（用于变更检测与重新确认判定） */
export function computeSkillContentHash(prompt: string, resources: SkillResource[]): string {
  const payload = [prompt, ...resources.map((r) => `${r.path}\u0000${r.content}`)].join('\u0001');
  const h1 = fnv1a(payload, 0x811c9dc5).toString(16).padStart(8, '0');
  const h2 = fnv1a(payload, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${h1}${h2}`;
}

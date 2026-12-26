import type { SkillResource, SkillResourceManifest } from '@/shared/types';
import {
  computeSkillContentHash,
  isBinaryResource,
  parseSkillMarkdown,
} from '@/shared/skills/skill-parser';
import { isExecutableScriptPath } from '@/shared/skills/local-skill-import';

interface GitHubEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
}

interface GitHubTreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha?: string;
  size?: number;
}

interface GitHubTreeResponse {
  sha?: string;
  tree?: GitHubTreeEntry[];
  truncated?: boolean;
}

interface GitHubFile {
  content: string;
  encoding: string;
}

export interface ParsedSkill {
  name: string;
  description: string;
  prompt: string;
  resources: SkillResource[];
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string;
  /** 技能目录 / SKILL.md 相对仓库根目录的路径，用于对账 */
  sourcePath: string;
  contentHash: string;
  resourceManifest: SkillResourceManifest[];
  validationErrors: string[];
  validationWarnings: string[];
}

/** 同步诊断：资源读取失败不阻断整体同步，但要能区分「完全成功」与「部分成功」 */
export interface SkillFetchResult {
  skills: ParsedSkill[];
  /** 目标 ref 解析出的 commit SHA；获取失败时缺省 */
  revision?: string;
  /** 非阻断警告（资源失败、Trees 降级失败等） */
  warnings: string[];
  /** 阻断该技能进入待确认页的错误（如 SKILL.md 读取失败） */
  errors: string[];
}

export interface ParsedGitHubSource {
  owner: string;
  repo: string;
  /** 技能根目录子路径，缺省 skills */
  subpath: string;
  /** 目标分支/tag/commit，缺省默认分支 */
  ref?: string;
}

export interface FetchSkillsOptions {
  /** 已解析的目标 commit SHA，避免重复请求 commits 接口 */
  revision?: string;
}

function encodePathSegments(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * 解析订阅地址：owner/repo[/子路径][@ref]，兼容 https://github.com/owner/repo.git 等旧写法。
 * 子路径缺省 skills/；ref 支持分支/tag/commit。
 */
export function parseGitHubSkillSource(source: string): ParsedGitHubSource | null {
  let clean = source.trim();
  if (!clean) return null;
  clean = clean.replace(/^https?:\/\//i, '').replace(/^github\.com\//i, '');
  clean = clean.replace(/\/+$/, '');
  if (!clean) return null;

  let ref: string | undefined;
  const atIndex = clean.lastIndexOf('@');
  if (atIndex >= 0) {
    const rawRef = clean.slice(atIndex + 1).trim();
    clean = clean.slice(0, atIndex);
    if (!rawRef || /\s/.test(rawRef)) return null;
    ref = rawRef;
  }

  const segments = clean.split('/').filter((segment) => segment.length > 0);
  if (segments.length < 2) return null;
  const owner = segments[0]!;
  const repo = segments[1]!.replace(/\.git$/, '');
  if (!owner || !repo) return null;

  const rest = segments.slice(2);
  if (rest.some((segment) => segment === '.' || segment === '..')) return null;
  const subpath = rest.length > 0 ? rest.join('/') : 'skills';

  return {
    owner,
    repo,
    subpath,
    ...(ref ? { ref } : {}),
  };
}

async function fetchJSON<T>(url: string, token?: string): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(url, { headers });
  if (res.status === 403 && !token) {
    throw new Error('GitHub API 限流（无认证 60次/小时），请在扩展设置中配置 GITHUB_TOKEN');
  }
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}: ${res.statusText} (${url})`);
  }
  return res.json() as Promise<T>;
}

/** 解析目标 ref（缺省 HEAD）为 commit SHA */
export async function resolveGitHubRevision(source: string, token?: string): Promise<string> {
  const parsed = parseGitHubSkillSource(source);
  if (!parsed) throw new Error(`无法解析 GitHub 地址: ${source}`);
  const refPath = encodePathSegments(parsed.ref ?? 'HEAD');
  const commit = await fetchJSON<{ sha: string }>(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/commits/${refPath}`,
    token,
  );
  if (!commit.sha) throw new Error(`无法解析目标 ref: ${parsed.ref ?? 'HEAD'}`);
  return commit.sha;
}

function decodeBase64ToBytes(content: string): Uint8Array {
  const binary = atob(content.replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBytes(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

async function fetchContentsFileBytes(
  owner: string,
  repo: string,
  path: string,
  ref: string | undefined,
  token?: string,
): Promise<Uint8Array> {
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  const data = await fetchJSON<GitHubFile>(
    `https://api.github.com/repos/${owner}/${repo}/contents/${encodePathSegments(path)}${query}`,
    token,
  );
  if (data.encoding === 'base64') {
    return decodeBase64ToBytes(data.content);
  }
  return new TextEncoder().encode(data.content);
}

/** 优先 raw.githubusercontent 批量读取；失败降级 contents API 逐文件读取 */
async function fetchFileBytes(
  owner: string,
  repo: string,
  path: string,
  refOrSha: string | undefined,
  token?: string,
): Promise<Uint8Array> {
  const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodePathSegments(
    refOrSha ?? 'HEAD',
  )}/${encodePathSegments(path)}`;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(rawUrl, { headers });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
  } catch {
    // 网络异常或 raw 不可用，继续尝试 contents API
  }
  return fetchContentsFileBytes(owner, repo, path, refOrSha, token);
}

function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? path : path.slice(index + 1);
}

interface SkillFile {
  /** 相对技能目录的路径 */
  path: string;
  bytes: Uint8Array;
}

interface BuildSkillInput {
  dirPath: string;
  rawSkillMd: string;
  files: SkillFile[];
  resourceWarnings: string[];
}

function extractBody(raw: string): string {
  const match = raw.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  return (match ? (match[1] ?? '') : raw).trim();
}

function buildParsedSkill(input: BuildSkillInput): ParsedSkill {
  const dirName = basename(input.dirPath);
  const sourcePath = `${input.dirPath}/SKILL.md`;
  const strict = parseSkillMarkdown(input.rawSkillMd, {
    mode: 'strict',
    dirName,
    sourcePath,
  });
  const fallback = strict.ok
    ? strict
    : parseSkillMarkdown(input.rawSkillMd, {
        mode: 'lenient',
        dirName,
        sourcePath,
      });
  const fields = strict.skill ?? fallback.skill;
  const validationErrors = strict.ok ? [] : strict.errors;

  const name = fields?.name || dirName;
  const description = fields?.description || '';
  const prompt = fields?.prompt ?? extractBody(input.rawSkillMd);

  const resources: SkillResource[] = [];
  const resourceManifest: SkillResourceManifest[] = [];
  const warnings: string[] = [...(fields?.validationWarnings ?? []), ...input.resourceWarnings];

  const sortedFiles = [...input.files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of sortedFiles) {
    if (file.path === 'SKILL.md') continue;
    if (file.path.startsWith('scripts/') && !isExecutableScriptPath(file.path)) {
      warnings.push(`scripts/ 中的非 JS 脚本只读不执行: ${file.path}`);
    }

    const content = decodeBytes(file.bytes);
    if (isBinaryResource({ path: file.path, content })) {
      resourceManifest.push({
        path: file.path,
        size: file.bytes.length,
        type: 'binary',
        readable: false,
      });
      warnings.push(`二进制资源仅记录清单，不存储内容: ${file.path}`);
      continue;
    }

    resources.push({ path: file.path, content });
    resourceManifest.push({
      path: file.path,
      size: file.bytes.length,
      type: 'text',
      readable: true,
    });
  }

  const contentHash = computeSkillContentHash(prompt, resources);

  return {
    name,
    description,
    prompt,
    resources,
    ...(fields?.license !== undefined ? { license: fields.license } : {}),
    ...(fields?.compatibility !== undefined ? { compatibility: fields.compatibility } : {}),
    ...(fields?.metadata !== undefined ? { metadata: fields.metadata } : {}),
    ...(fields?.allowedTools !== undefined ? { allowedTools: fields.allowedTools } : {}),
    sourcePath,
    contentHash,
    resourceManifest,
    validationErrors,
    validationWarnings: warnings,
  };
}

/** 从 Git Trees API 的扁平列表推导技能目录及各自资源文件 */
function planFromTree(
  entries: GitHubTreeEntry[],
  subpath: string,
): Array<{ dirPath: string; resourcePaths: string[] }> {
  const prefix = `${subpath}/`;
  const blobs = entries.filter((entry) => entry.type === 'blob' && entry.path.startsWith(prefix));
  const skillMdPaths = blobs
    .filter((entry) => basename(entry.path) === 'SKILL.md')
    .map((entry) => entry.path)
    .sort((a, b) => a.length - b.length);

  const skillDirs: string[] = [];
  for (const skillMdPath of skillMdPaths) {
    const dir = dirname(skillMdPath);
    if (!dir) continue;
    const nested = skillDirs.some((existing) => dir === existing || dir.startsWith(`${existing}/`));
    if (!nested) skillDirs.push(dir);
  }

  return skillDirs.map((dirPath) => {
    const dirPrefix = `${dirPath}/`;
    const resourcePaths = blobs
      .filter((entry) => {
        if (!entry.path.startsWith(dirPrefix)) return false;
        const relative = entry.path.slice(dirPrefix.length);
        return relative !== 'SKILL.md';
      })
      .map((entry) => entry.path.slice(dirPrefix.length))
      .sort((a, b) => a.localeCompare(b));
    return { dirPath, resourcePaths };
  });
}

async function fetchViaTrees(
  parsed: ParsedGitHubSource,
  treeish: string,
  token: string | undefined,
  errors: string[],
  warnings: string[],
): Promise<ParsedSkill[]> {
  const tree = await fetchJSON<GitHubTreeResponse>(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodePathSegments(
      treeish,
    )}?recursive=1`,
    token,
  );
  if (!Array.isArray(tree.tree)) {
    throw new Error('Git Trees API 返回格式异常');
  }
  if (tree.truncated) {
    warnings.push('Git Trees API 返回被截断，部分技能可能缺失');
  }

  const plans = planFromTree(tree.tree, parsed.subpath);
  const skills: ParsedSkill[] = [];
  for (const plan of plans) {
    const skillMdPath = `${plan.dirPath}/SKILL.md`;
    let rawSkillMd: string;
    try {
      const bytes = await fetchFileBytes(parsed.owner, parsed.repo, skillMdPath, treeish, token);
      rawSkillMd = decodeBytes(bytes);
    } catch (err) {
      errors.push(`跳过技能 ${plan.dirPath}: 无法读取 SKILL.md（${(err as Error).message}）`);
      continue;
    }

    const resourceWarnings: string[] = [];
    const files: SkillFile[] = [];
    const results = await Promise.all(
      plan.resourcePaths.map(async (relativePath) => {
        const fullPath = `${plan.dirPath}/${relativePath}`;
        try {
          const bytes = await fetchFileBytes(parsed.owner, parsed.repo, fullPath, treeish, token);
          return { relativePath, bytes };
        } catch (err) {
          return { relativePath, error: (err as Error).message };
        }
      }),
    );
    for (const result of results) {
      if ('error' in result) {
        resourceWarnings.push(
          `技能 ${basename(plan.dirPath)} 的资源 ${result.relativePath} 读取失败（${result.error}）`,
        );
      } else {
        files.push({ path: result.relativePath, bytes: result.bytes });
      }
    }

    skills.push(
      buildParsedSkill({
        dirPath: plan.dirPath,
        rawSkillMd,
        files,
        resourceWarnings,
      }),
    );
  }
  return skills;
}

/** 递归扫描，在 dirPath 中找 SKILL.md，找到则返回其目录，否则继续深入子目录 */
async function findSkillDirs(
  owner: string,
  repo: string,
  dirPath: string,
  ref: string | undefined,
  token: string | undefined,
  onWarning: (message: string) => void,
): Promise<string[]> {
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  let entries: GitHubEntry[];
  try {
    entries = await fetchJSON<GitHubEntry[]>(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodePathSegments(dirPath)}${query}`,
      token,
    );
  } catch (err) {
    onWarning(`无法读取目录 ${dirPath}: ${(err as Error).message}`);
    return [];
  }

  if (!Array.isArray(entries)) {
    onWarning(`无法读取目录 ${dirPath}: 返回格式异常`);
    return [];
  }

  const hasMd = entries.some((e) => e.type === 'file' && e.name === 'SKILL.md');
  if (hasMd) return [dirPath];

  const result: string[] = [];
  const subDirs = entries.filter((e) => e.type === 'dir');
  for (const dir of subDirs) {
    const sub = await findSkillDirs(owner, repo, dir.path, ref, token, onWarning);
    result.push(...sub);
  }
  return result;
}

/** 递归收集 skillDirPath 下所有文件路径（相对 skillDirPath） */
async function collectResourcePaths(
  owner: string,
  repo: string,
  baseDir: string,
  subDir: string,
  ref: string | undefined,
  token: string | undefined,
): Promise<string[]> {
  const targetPath = subDir ? `${baseDir}/${subDir}` : baseDir;
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  let entries: GitHubEntry[];
  try {
    entries = await fetchJSON<GitHubEntry[]>(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodePathSegments(targetPath)}${query}`,
      token,
    );
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];

  const result: string[] = [];
  for (const entry of entries) {
    if (entry.type === 'file') {
      result.push(subDir ? `${subDir}/${entry.name}` : entry.name);
    } else if (entry.type === 'dir') {
      const subResult = await collectResourcePaths(
        owner,
        repo,
        baseDir,
        subDir ? `${subDir}/${entry.name}` : entry.name,
        ref,
        token,
      );
      result.push(...subResult);
    }
  }
  return result;
}

async function fetchViaContents(
  parsed: ParsedGitHubSource,
  token: string | undefined,
  errors: string[],
  warnings: string[],
): Promise<ParsedSkill[]> {
  const { owner, repo, subpath, ref } = parsed;
  const warn = (message: string) => warnings.push(message);
  const skillDirs = await findSkillDirs(owner, repo, subpath, ref, token, warn);
  const skills: ParsedSkill[] = [];

  for (const dirPath of skillDirs) {
    let rawSkillMd: string;
    try {
      const bytes = await fetchContentsFileBytes(owner, repo, `${dirPath}/SKILL.md`, ref, token);
      rawSkillMd = decodeBytes(bytes);
    } catch (err) {
      errors.push(`跳过技能 ${dirPath}: 无法读取 SKILL.md（${(err as Error).message}）`);
      continue;
    }

    const filePaths = await collectResourcePaths(owner, repo, dirPath, '', ref, token);
    const resourceWarnings: string[] = [];
    const files: SkillFile[] = [];
    for (const fp of filePaths) {
      if (fp === 'SKILL.md') continue;
      try {
        const bytes = await fetchContentsFileBytes(owner, repo, `${dirPath}/${fp}`, ref, token);
        files.push({ path: fp, bytes });
      } catch (err) {
        resourceWarnings.push(
          `技能 ${basename(dirPath)} 的资源 ${fp} 读取失败（${(err as Error).message}）`,
        );
      }
    }

    skills.push(
      buildParsedSkill({
        dirPath,
        rawSkillMd,
        files,
        resourceWarnings,
      }),
    );
  }
  return skills;
}

/** 同步技能并返回诊断信息：资源失败只降级为警告，整体失败仍抛出。 */
export async function fetchSkillsFromGitHubDetailed(
  source: string,
  token?: string,
  options: FetchSkillsOptions = {},
): Promise<SkillFetchResult> {
  const parsed = parseGitHubSkillSource(source);
  if (!parsed) throw new Error(`无法解析 GitHub 地址: ${source}`);

  const warnings: string[] = [];
  const errors: string[] = [];

  let revision = options.revision;
  if (!revision) {
    try {
      revision = await resolveGitHubRevision(source, token);
    } catch (err) {
      warnings.push(`无法获取仓库版本: ${(err as Error).message}`);
    }
  }

  let skills: ParsedSkill[] | null = null;
  const treeish = revision ?? parsed.ref ?? 'HEAD';
  try {
    skills = await fetchViaTrees(parsed, treeish, token, errors, warnings);
  } catch {
    // Trees API 不可用（限流/仓库过大/网络异常等）→ 降级逐文件读取
    skills = null;
  }

  if (skills === null) {
    skills = await fetchViaContents(parsed, token, errors, warnings);
  }

  return {
    skills,
    ...(revision ? { revision } : {}),
    warnings,
    errors,
  };
}

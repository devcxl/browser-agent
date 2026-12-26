import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  fetchSkillsFromGitHubDetailed,
  parseGitHubSkillSource,
  resolveGitHubRevision,
} from '../github-skill-fetcher';

// ---------------------------------------------------------------------------
// Mock 工具
// ---------------------------------------------------------------------------

function jsonRoute(body: unknown): () => Response {
  return () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
}

function textRoute(text: string): () => Response {
  return () => new Response(text, { status: 200 });
}

function errorRoute(status: number, statusText = 'Error'): () => Response {
  return () => new Response('err', { status, statusText });
}

function base64Encode(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

function mockFetch(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const hit = routes[url];
    if (hit) return hit();
    return new Response('Not found', { status: 404, statusText: 'Not Found' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function rawUrl(owner: string, repo: string, ref: string, path: string): string {
  return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${path}`;
}

function treeUrl(owner: string, repo: string, sha: string): string {
  return `https://api.github.com/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`;
}

function commitsUrl(owner: string, repo: string, ref: string): string {
  return `https://api.github.com/repos/${owner}/${repo}/commits/${ref}`;
}

function contentsUrl(owner: string, repo: string, path: string, ref?: string): string {
  return `https://api.github.com/repos/${owner}/${repo}/contents/${path}${ref ? `?ref=${ref}` : ''}`;
}

const SKILL_MD_A = `---
name: skill-a
description: 技能 A 描述
license: MIT
compatibility: 浏览器扩展
metadata:
  version: "1"
allowed-tools: tab_search
---

# Skill A

执行步骤 A。
`;

const SKILL_MD_B = `---
name: skill-b
description: 技能 B 描述
---

# Skill B
`;

describe('parseGitHubSkillSource', () => {
  it('解析 owner/repo，子路径缺省 skills/', () => {
    expect(parseGitHubSkillSource('owner/repo')).toEqual({
      owner: 'owner',
      repo: 'repo',
      subpath: 'skills',
    });
  });

  it('解析子路径与 ref（分支/tag/commit）', () => {
    expect(parseGitHubSkillSource('owner/repo/custom/skills@v1.2.3')).toEqual({
      owner: 'owner',
      repo: 'repo',
      subpath: 'custom/skills',
      ref: 'v1.2.3',
    });
    expect(parseGitHubSkillSource('owner/repo@feature/x')?.ref).toBe('feature/x');
    expect(parseGitHubSkillSource('owner/repo@abc123')?.subpath).toBe('skills');
  });

  it('兼容 github.com URL 与 .git 后缀', () => {
    expect(parseGitHubSkillSource('https://github.com/owner/repo.git')).toEqual({
      owner: 'owner',
      repo: 'repo',
      subpath: 'skills',
    });
    expect(parseGitHubSkillSource('github.com/o/r/path')).toEqual({
      owner: 'o',
      repo: 'r',
      subpath: 'path',
    });
  });

  it('非法地址返回 null', () => {
    expect(parseGitHubSkillSource('')).toBeNull();
    expect(parseGitHubSkillSource('onlyowner')).toBeNull();
    expect(parseGitHubSkillSource('owner/repo/../escape')).toBeNull();
    expect(parseGitHubSkillSource('owner/repo@')).toBeNull();
    expect(parseGitHubSkillSource('https://github.com/')).toBeNull();
    expect(parseGitHubSkillSource('owner/.git')).toBeNull();
  });
});

describe('fetchSkillsFromGitHubDetailed', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('无法解析的地址应直接抛出错误（不发起任何请求）', async () => {
    const fetchMock = mockFetch({});
    await expect(fetchSkillsFromGitHubDetailed('not-a-github-url')).rejects.toThrow(
      '无法解析 GitHub 地址',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('优先使用 Git Trees API + raw 内容拉取，解析标准字段、资源清单与警告', async () => {
    const fetchMock = mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [
          { path: 'skills/skill-a/SKILL.md', type: 'blob' },
          { path: 'skills/skill-a/references/guide.md', type: 'blob' },
          { path: 'skills/skill-a/scripts/run.js', type: 'blob' },
          { path: 'skills/skill-a/scripts/tool.py', type: 'blob' },
          { path: 'skills/skill-a/assets/logo.png', type: 'blob' },
          { path: 'skills/skill-b/SKILL.md', type: 'blob' },
          { path: 'readme.md', type: 'blob' },
        ],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/SKILL.md')]: textRoute(SKILL_MD_A),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/references/guide.md')]: textRoute('参考内容'),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/scripts/run.js')]: textRoute('console.log(1)'),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/scripts/tool.py')]: textRoute('print(1)'),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/assets/logo.png')]: textRoute('PNGDATA'),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-b/SKILL.md')]: textRoute(SKILL_MD_B),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');

    expect(result.revision).toBe('sha1');
    expect(result.errors).toEqual([]);
    expect(result.skills).toHaveLength(2);

    const skillA = result.skills.find((s) => s.name === 'skill-a')!;
    expect(skillA.description).toBe('技能 A 描述');
    expect(skillA.license).toBe('MIT');
    expect(skillA.prompt).toContain('# Skill A');
    expect(skillA.sourcePath).toBe('skills/skill-a/SKILL.md');
    expect(skillA.contentHash).toMatch(/^[0-9a-f]{16}$/);
    expect(skillA.validationErrors).toEqual([]);
    expect(skillA.resources.map((r) => r.path).sort()).toEqual([
      'references/guide.md',
      'scripts/run.js',
      'scripts/tool.py',
    ]);
    expect(skillA.resourceManifest).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'assets/logo.png', type: 'binary', readable: false }),
        expect.objectContaining({ path: 'references/guide.md', type: 'text', readable: true }),
      ]),
    );
    expect(skillA.validationWarnings.join('\n')).toContain('scripts/tool.py');
    expect(skillA.validationWarnings.join('\n')).toContain('assets/logo.png');

    const skillB = result.skills.find((s) => s.name === 'skill-b')!;
    expect(skillB.sourcePath).toBe('skills/skill-b/SKILL.md');

    const requestedUrls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(requestedUrls).toContain(rawUrl('o', 'r', 'sha1', 'skills/skill-a/SKILL.md'));
    expect(requestedUrls.some((url) => url.includes('/contents/'))).toBe(false);
  });

  it('支持子路径与 ref：解析目标 ref 为 commit SHA 并只扫描子路径下技能', async () => {
    const fetchMock = mockFetch({
      [commitsUrl('o', 'r', 'main')]: jsonRoute({ sha: 'sha-main' }),
      [treeUrl('o', 'r', 'sha-main')]: jsonRoute({
        tree: [
          { path: 'custom/a/SKILL.md', type: 'blob' },
          { path: 'skills/ignored/SKILL.md', type: 'blob' },
        ],
      }),
      [rawUrl('o', 'r', 'sha-main', 'custom/a/SKILL.md')]: textRoute(
        SKILL_MD_A.replace('skill-a', 'a'),
      ),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r/custom@main');

    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.sourcePath).toBe('custom/a/SKILL.md');
    expect(fetchMock.mock.calls[0]![0]).toBe(commitsUrl('o', 'r', 'main'));
  });

  it('携带 token 时 API 与 raw 请求头均包含 Bearer 认证', async () => {
    const fetchMock = mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({ tree: [] }),
    });
    await fetchSkillsFromGitHubDetailed('o/r', 'secret-token');
    for (const call of fetchMock.mock.calls) {
      const init = (call as unknown as [RequestInfo | URL, RequestInit | undefined])[1];
      expect(init?.headers).toEqual(
        expect.objectContaining({ Authorization: 'Bearer secret-token' }),
      );
    }
  });

  it('未携带 token 时请求头不包含 Authorization', async () => {
    const fetchMock = mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({ tree: [] }),
    });
    await fetchSkillsFromGitHubDetailed('o/r');
    for (const call of fetchMock.mock.calls) {
      const init = (call as unknown as [RequestInfo | URL, RequestInit | undefined])[1];
      expect(init?.headers).not.toHaveProperty('Authorization');
    }
  });

  it('Trees API 失败时降级逐文件（contents API）扫描', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: errorRoute(500, 'Server Error'),
      [contentsUrl('o', 'r', 'skills')]: jsonRoute([
        { name: 'skill-a', path: 'skills/skill-a', type: 'dir' },
      ]),
      [contentsUrl('o', 'r', 'skills/skill-a')]: jsonRoute([
        { name: 'SKILL.md', path: 'skills/skill-a/SKILL.md', type: 'file' },
        { name: 'helper.md', path: 'skills/skill-a/helper.md', type: 'file' },
      ]),
      [contentsUrl('o', 'r', 'skills/skill-a/SKILL.md')]: jsonRoute({
        encoding: 'base64',
        content: base64Encode(SKILL_MD_A),
      }),
      [contentsUrl('o', 'r', 'skills/skill-a/helper.md')]: jsonRoute({
        encoding: 'base64',
        content: base64Encode('resource data 中文内容'),
      }),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('skill-a');
    expect(result.skills[0]!.resources).toEqual([
      { path: 'helper.md', content: 'resource data 中文内容' },
    ]);
  });

  it('raw 内容读取失败时降级 contents API 读取同一文件', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [{ path: 'skills/skill-a/SKILL.md', type: 'blob' }],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/SKILL.md')]: errorRoute(404, 'Not Found'),
      [contentsUrl('o', 'r', 'skills/skill-a/SKILL.md', 'sha1')]: jsonRoute({
        encoding: 'base64',
        content: base64Encode(SKILL_MD_A),
      }),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('skill-a');
  });

  it('SKILL.md 本身读取失败时该技能不进入结果并在 errors 报告', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [
          { path: 'skills/broken/SKILL.md', type: 'blob' },
          { path: 'skills/skill-b/SKILL.md', type: 'blob' },
        ],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/broken/SKILL.md')]: errorRoute(500, 'Server Error'),
      [contentsUrl('o', 'r', 'skills/broken/SKILL.md', 'sha1')]: errorRoute(500, 'Server Error'),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-b/SKILL.md')]: textRoute(SKILL_MD_B),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('skill-b');
    expect(result.errors.join('\n')).toContain('skills/broken');
    expect(result.errors.join('\n')).toContain('SKILL.md');
  });

  it('部分资源读取失败记录到该技能 validationWarnings，不阻断其他资源', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [
          { path: 'skills/skill-a/SKILL.md', type: 'blob' },
          { path: 'skills/skill-a/good.md', type: 'blob' },
          { path: 'skills/skill-a/bad.md', type: 'blob' },
        ],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/SKILL.md')]: textRoute(SKILL_MD_A),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/good.md')]: textRoute('good content'),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/bad.md')]: errorRoute(500, 'Server Error'),
      [contentsUrl('o', 'r', 'skills/skill-a/bad.md', 'sha1')]: errorRoute(500, 'Server Error'),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.resources).toEqual([{ path: 'good.md', content: 'good content' }]);
    expect(result.skills[0]!.validationWarnings.join('\n')).toContain('bad.md');
  });

  it('严格校验错误进入 validationErrors 但仍返回待确认项供展示', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [{ path: 'skills/bad/SKILL.md', type: 'blob' }],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/bad/SKILL.md')]: textRoute(
        `---\nname: bad\ndescription: 描述\nextra-field: nope\n---\n正文`,
      ),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('bad');
    expect(result.skills[0]!.validationErrors.join('\n')).toContain('extra-field');
  });

  it('无 token 限流时降级 contents 也失败则记录限流警告', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: errorRoute(403, 'Forbidden'),
      [contentsUrl('o', 'r', 'skills')]: errorRoute(403, 'Forbidden'),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toEqual([]);
    expect(result.warnings.join('\n')).toContain('限流');
  });

  it('未指定 ref 时版本解析失败只产生警告并仍尝试拉取', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: errorRoute(500, 'Server Error'),
      [treeUrl('o', 'r', 'HEAD')]: jsonRoute({
        tree: [{ path: 'skills/skill-a/SKILL.md', type: 'blob' }],
      }),
      [rawUrl('o', 'r', 'HEAD', 'skills/skill-a/SKILL.md')]: textRoute(SKILL_MD_A),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.revision).toBeUndefined();
    expect(result.warnings.join('\n')).toContain('无法获取仓库版本');
    expect(result.skills).toHaveLength(1);
  });

  it('resolveGitHubRevision 解析目标 ref 的 commit SHA', async () => {
    const fetchMock = mockFetch({
      [commitsUrl('o', 'r', 'v1')]: jsonRoute({ sha: 'sha-v1' }),
    });
    await expect(resolveGitHubRevision('o/r@v1')).resolves.toBe('sha-v1');
    expect(fetchMock.mock.calls[0]![0]).toBe(commitsUrl('o', 'r', 'v1'));
  });

  it('resolveGitHubRevision 对非法地址与缺少 sha 的响应抛出错误', async () => {
    await expect(resolveGitHubRevision('bad')).rejects.toThrow('无法解析 GitHub 地址');
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({}),
    });
    await expect(resolveGitHubRevision('o/r')).rejects.toThrow('无法解析目标 ref');
  });

  it('raw 请求网络异常时降级 contents API 读取', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://raw.githubusercontent.com/')) throw new Error('network down');
      if (url === commitsUrl('o', 'r', 'HEAD')) return jsonRoute({ sha: 'sha1' })();
      if (url === treeUrl('o', 'r', 'sha1')) {
        return jsonRoute({ tree: [{ path: 'skills/skill-a/SKILL.md', type: 'blob' }] })();
      }
      if (url === contentsUrl('o', 'r', 'skills/skill-a/SKILL.md', 'sha1')) {
        return jsonRoute({ encoding: 'utf-8', content: SKILL_MD_A })();
      }
      return new Response('Not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('skill-a');
  });

  it('frontmatter 缺失时宽松回退到目录名与正文', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [{ path: 'skills/plain/SKILL.md', type: 'blob' }],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/plain/SKILL.md')]: textRoute('没有 frontmatter 的正文'),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('plain');
    expect(result.skills[0]!.description).toBe('');
    expect(result.skills[0]!.prompt).toBe('没有 frontmatter 的正文');
    expect(result.skills[0]!.validationErrors.length).toBeGreaterThan(0);
  });

  it('Trees API 返回被截断时记录警告，返回格式异常时降级', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        truncated: true,
        tree: [{ path: 'skills/skill-a/SKILL.md', type: 'blob' }],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/skill-a/SKILL.md')]: textRoute(SKILL_MD_A),
    });
    const truncated = await fetchSkillsFromGitHubDetailed('o/r');
    expect(truncated.warnings.join('\n')).toContain('截断');
    expect(truncated.skills).toHaveLength(1);

    vi.unstubAllGlobals();
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({}),
      [contentsUrl('o', 'r', 'skills')]: jsonRoute([
        { name: 'skill-a', path: 'skills/skill-a', type: 'dir' },
      ]),
      [contentsUrl('o', 'r', 'skills/skill-a')]: jsonRoute([
        { name: 'SKILL.md', path: 'skills/skill-a/SKILL.md', type: 'file' },
      ]),
      [contentsUrl('o', 'r', 'skills/skill-a/SKILL.md')]: jsonRoute({
        encoding: 'utf-8',
        content: SKILL_MD_A,
      }),
    });
    const fallback = await fetchSkillsFromGitHubDetailed('o/r');
    expect(fallback.skills).toHaveLength(1);
    expect(fallback.skills[0]!.name).toBe('skill-a');
  });

  it('contents 降级扫描支持 ref、嵌套子目录，并记录目录格式异常/SKILL.md/资源失败', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'main')]: jsonRoute({ sha: 'sha-main' }),
      [treeUrl('o', 'r', 'sha-main')]: errorRoute(500, 'Server Error'),
      [`${contentsUrl('o', 'r', 'skills')}?ref=main`]: jsonRoute([
        { name: 'skill-a', path: 'skills/skill-a', type: 'dir' },
        { name: 'broken', path: 'skills/broken', type: 'dir' },
      ]),
      [`${contentsUrl('o', 'r', 'skills/skill-a')}?ref=main`]: jsonRoute([
        { name: 'SKILL.md', path: 'skills/skill-a/SKILL.md', type: 'file' },
        { name: 'references', path: 'skills/skill-a/references', type: 'dir' },
        { name: 'missing.md', path: 'skills/skill-a/missing.md', type: 'file' },
      ]),
      [`${contentsUrl('o', 'r', 'skills/skill-a/references')}?ref=main`]: jsonRoute([
        { name: 'guide.md', path: 'skills/skill-a/references/guide.md', type: 'file' },
        { name: 'empty', path: 'skills/skill-a/references/empty', type: 'dir' },
      ]),
      [`${contentsUrl('o', 'r', 'skills/skill-a/references/empty')}?ref=main`]: jsonRoute([]),
      [`${contentsUrl('o', 'r', 'skills/skill-a/SKILL.md')}?ref=main`]: jsonRoute({
        encoding: 'base64',
        content: base64Encode(SKILL_MD_A),
      }),
      [`${contentsUrl('o', 'r', 'skills/skill-a/references/guide.md')}?ref=main`]: jsonRoute({
        encoding: 'base64',
        content: base64Encode('参考内容'),
      }),
      [`${contentsUrl('o', 'r', 'skills/broken')}?ref=main`]: jsonRoute([
        { name: 'SKILL.md', path: 'skills/broken/SKILL.md', type: 'file' },
      ]),
      [`${contentsUrl('o', 'r', 'skills/broken/SKILL.md')}?ref=main`]: errorRoute(
        500,
        'Server Error',
      ),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r@main');
    expect(result.revision).toBe('sha-main');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.resources).toEqual([
      { path: 'references/guide.md', content: '参考内容' },
    ]);
    expect(result.skills[0]!.validationWarnings.join('\n')).toContain('missing.md');
    expect(result.errors.join('\n')).toContain('skills/broken');
  });

  it('contents 降级扫描目录返回非数组时记录警告', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: errorRoute(500, 'Server Error'),
      [contentsUrl('o', 'r', 'skills')]: jsonRoute({ not: 'an array' }),
    });
    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toEqual([]);
    expect(result.warnings.join('\n')).toContain('返回格式异常');
  });
});

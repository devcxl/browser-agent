import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSkillsFromGitHubDetailed } from '../github-skill-fetcher';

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

const SKILL_MD = `---
name: skill-a
description: 技能 A 描述
---

# Skill A
`;

describe('github-skill-fetcher 分支覆盖', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('contents 降级：SKILL.md 位于子路径根目录（无斜杠目录名）并忽略未知类型条目', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: errorRoute(500, 'Server Error'),
      [contentsUrl('o', 'r', 'skills')]: jsonRoute([
        { name: 'SKILL.md', path: 'skills/SKILL.md', type: 'file' },
        { name: 'guide.md', path: 'skills/guide.md', type: 'file' },
        { name: 'link', path: 'skills/link', type: 'symlink' },
      ]),
      [contentsUrl('o', 'r', 'skills/SKILL.md')]: jsonRoute({
        encoding: 'base64',
        content: base64Encode(SKILL_MD),
      }),
      [contentsUrl('o', 'r', 'skills/guide.md')]: jsonRoute({
        encoding: 'utf-8',
        content: '参考内容',
      }),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.sourcePath).toBe('skills/SKILL.md');
    expect(result.skills[0]!.resources).toEqual([{ path: 'guide.md', content: '参考内容' }]);
  });

  it('contents 降级：资源目录返回非数组时按空列表处理', async () => {
    let dirCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === commitsUrl('o', 'r', 'HEAD')) return jsonRoute({ sha: 'sha1' })();
      if (url === treeUrl('o', 'r', 'sha1')) return errorRoute(500, 'Server Error')();
      if (url === contentsUrl('o', 'r', 'skills')) {
        return jsonRoute([{ name: 'skill-a', path: 'skills/skill-a', type: 'dir' }])();
      }
      if (url === contentsUrl('o', 'r', 'skills/skill-a')) {
        dirCalls++;
        if (dirCalls === 1) {
          return jsonRoute([{ name: 'SKILL.md', path: 'skills/skill-a/SKILL.md', type: 'file' }])();
        }
        return jsonRoute({ not: 'an array' })();
      }
      if (url === contentsUrl('o', 'r', 'skills/skill-a/SKILL.md')) {
        return jsonRoute({ encoding: 'base64', content: base64Encode(SKILL_MD) })();
      }
      return new Response('Not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.resources).toEqual([]);
    expect(dirCalls).toBe(2);
  });

  it('嵌套 SKILL.md 目录被父目录覆盖，不重复扫描', async () => {
    const skillMd = SKILL_MD.replace('skill-a', 'outer');
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [
          { path: 'skills/outer/SKILL.md', type: 'blob' },
          { path: 'skills/outer/nested/SKILL.md', type: 'blob' },
          { path: 'skills/outer/nested/notes.md', type: 'blob' },
        ],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/outer/SKILL.md')]: textRoute(skillMd),
      [rawUrl('o', 'r', 'sha1', 'skills/outer/nested/notes.md')]: textRoute('nested note'),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.sourcePath).toBe('skills/outer/SKILL.md');
  });

  it('frontmatter 缺少 description 时回退 extractBody 读取正文', async () => {
    mockFetch({
      [commitsUrl('o', 'r', 'HEAD')]: jsonRoute({ sha: 'sha1' }),
      [treeUrl('o', 'r', 'sha1')]: jsonRoute({
        tree: [{ path: 'skills/bad/SKILL.md', type: 'blob' }],
      }),
      [rawUrl('o', 'r', 'sha1', 'skills/bad/SKILL.md')]: textRoute(`---\nname: bad\n---\n正文内容`),
    });

    const result = await fetchSkillsFromGitHubDetailed('o/r');
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0]!.name).toBe('bad');
    expect(result.skills[0]!.description).toBe('');
    expect(result.skills[0]!.prompt).toBe('正文内容');
    expect(result.skills[0]!.validationErrors.join(' ')).toContain('description');
  });
});

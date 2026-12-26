import React from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SkillsSettingsSection } from '../components/settings/SkillsSettingsSection';
import { PendingSkillsConfirm } from '../components/settings/PendingSkillsConfirm';
import { SkillStore, SkillSubscriptionStore } from '@/shared/storage';
import type { PendingLocalSkill } from '@/shared/skills/local-skill-import';
import { mockBrowserStorage } from './test-utils';

let storageMock: ReturnType<typeof mockBrowserStorage>;

function makeBuiltinSkill(overrides: Record<string, unknown> = {}) {
  return {
    id: 'builtin-1',
    name: 'tab-cleanup',
    description: '清理重复和闲置标签页',
    prompt: '',
    resources: [],
    source: 'builtin:tabs',
    enabled: true,
    license: 'MIT',
    sourcePath: 'tab-cleanup/SKILL.md',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeLocalSkill(overrides: Record<string, unknown> = {}) {
  return {
    id: 'local-1',
    name: 'local-demo',
    description: '本地技能描述',
    prompt: '旧正文',
    resources: [],
    source: 'local',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeDirFile(content: string, relativePath: string, type = 'text/plain') {
  const file = new File([content], relativePath.split('/').pop()!, { type });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

async function uploadFiles(input: HTMLElement, files: File[]) {
  await act(async () => {
    fireEvent.change(input, { target: { files } });
  });
}

const VALID_DEMO_SKILL = `---
name: demo-skill
description: 演示本地导入技能
license: MIT
---

## 演示步骤

执行本地导入演示。
`;

beforeEach(() => {
  storageMock = mockBrowserStorage();
  SkillStore.resetInstance();
  SkillSubscriptionStore.resetInstance();
});

describe('SkillsSettingsSection 内置技能展示', () => {
  it('展示内置技能分组、名称与描述，可启停且不提供删除按钮', async () => {
    storageMock.storage.skills = [
      makeBuiltinSkill(),
      makeBuiltinSkill({
        id: 'builtin-2',
        name: 'bookmark-dedup',
        description: '清理重复书签',
        source: 'builtin:bookmarks',
        enabled: false,
      }),
    ];

    render(<SkillsSettingsSection />);

    expect(await screen.findByText('内置技能')).toBeInTheDocument();
    expect(await screen.findByText('tab-cleanup')).toBeInTheDocument();
    expect(screen.getByText('清理重复和闲置标签页')).toBeInTheDocument();
    expect(screen.getByText('bookmark-dedup')).toBeInTheDocument();

    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(2);
    // 内置技能不可删除
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'common.delete' })).not.toBeInTheDocument();
  });

  it('点击开关可切换内置技能启停状态', async () => {
    storageMock.storage.skills = [makeBuiltinSkill()];

    render(<SkillsSettingsSection />);

    const toggle = await screen.findByRole('switch', { name: 'tab-cleanup' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<{ enabled: boolean }>;
      expect(skills[0]!.enabled).toBe(false);
    });
  });

  it('仅有内置技能时不显示空状态提示', async () => {
    storageMock.storage.skills = [makeBuiltinSkill()];

    render(<SkillsSettingsSection />);

    await screen.findByText('内置技能');
    expect(screen.queryByText(/暂无订阅和技能/)).not.toBeInTheDocument();
  });
});

describe('SkillsSettingsSection 本地技能导入与逐次确认', () => {
  it('目录上传解析 SKILL.md 与资源后进入待确认页，展示预览、资源清单、警告与 scripts 说明', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const dirInput = await screen.findByLabelText('导入技能目录');
    await uploadFiles(dirInput, [
      makeDirFile(VALID_DEMO_SKILL, 'demo-skill/SKILL.md', 'text/markdown'),
      makeDirFile('console.log(1)', 'demo-skill/scripts/run.js'),
      makeDirFile('print(1)', 'demo-skill/scripts/tool.py'),
      makeDirFile('参考内容', 'demo-skill/references/guide.md'),
      makeDirFile('PNGDATA', 'demo-skill/assets/logo.png', 'image/png'),
    ]);

    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('demo-skill')).toBeInTheDocument();
    expect(within(detail).getByText('演示本地导入技能')).toBeInTheDocument();
    expect(within(detail).getByText('本地导入')).toBeInTheDocument();
    expect(within(detail).getByText('新增')).toBeInTheDocument();
    // 正文预览
    expect(detail.textContent).toContain('## 演示步骤');
    // 资源清单：文本/二进制、大小、可读性
    expect(detail.textContent).toContain('references/guide.md');
    expect(detail.textContent).toContain('scripts/run.js');
    expect(detail.textContent).toContain('scripts/tool.py');
    expect(detail.textContent).toContain('assets/logo.png');
    expect(within(detail).getByText('二进制')).toBeInTheDocument();
    expect(within(detail).getByText('不可读')).toBeInTheDocument();
    // 校验警告：非 JS 脚本不执行、二进制仅记清单
    expect(detail.textContent).toContain('scripts/tool.py');
    expect(detail.textContent).toMatch(/仅.*\.js.*\.mjs/);
    // scripts 授权说明
    expect(detail.textContent).toContain('其他语言脚本只读不执行');

    expect(screen.getByRole('button', { name: '确认导入' })).not.toBeDisabled();
  });

  it('确认后写入本地技能（source=local）并进入设置页本地技能分组', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const dirInput = await screen.findByLabelText('导入技能目录');
    await uploadFiles(dirInput, [
      makeDirFile(VALID_DEMO_SKILL, 'demo-skill/SKILL.md', 'text/markdown'),
      makeDirFile('console.log(1)', 'demo-skill/scripts/run.js'),
      makeDirFile('参考内容', 'demo-skill/references/guide.md'),
      makeDirFile('PNGDATA', 'demo-skill/assets/logo.png', 'image/png'),
    ]);

    await screen.findByText('待确认技能');
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<Record<string, unknown>>;
      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        name: 'demo-skill',
        description: '演示本地导入技能',
        source: 'local',
        enabled: true,
        license: 'MIT',
        sourcePath: 'demo-skill/SKILL.md',
      });
      expect(Array.isArray(skills[0]!.resourceManifest)).toBe(true);
      expect(skills[0]!.resourceManifest).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'references/guide.md',
            type: 'text',
            readable: true,
          }),
          expect.objectContaining({
            path: 'scripts/run.js',
            type: 'text',
            readable: true,
          }),
          expect.objectContaining({
            path: 'assets/logo.png',
            type: 'binary',
            readable: false,
          }),
        ]),
      );
    });

    // 正文与文本资源写入 IndexedDB
    const stored = await SkillStore.getInstance().getAll();
    const content = await SkillStore.getInstance().getContent(stored[0]!.id);
    expect(content?.prompt).toContain('## 演示步骤');
    expect(content?.resources.map((r) => r.path).sort()).toEqual([
      'references/guide.md',
      'scripts/run.js',
    ]);

    // 待确认页关闭，设置页展示本地技能及来源
    expect(screen.queryByText('待确认技能')).not.toBeInTheDocument();
    expect(await screen.findByText('本地技能')).toBeInTheDocument();
    expect(screen.getByText('本地导入')).toBeInTheDocument();
  });

  it('单文件上传仅读取 SKILL.md，资源为空', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const fileInput = await screen.findByLabelText('导入 SKILL.md');
    const file = new File(
      [`---\nname: single-skill\ndescription: 单文件导入技能\n---\n\n单文件正文`],
      'SKILL.md',
      { type: 'text/markdown' },
    );
    await uploadFiles(fileInput, [file]);

    await screen.findByText('待确认技能');
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('single-skill')).toBeInTheDocument();
    expect(within(detail).getByText('无资源文件')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<Record<string, unknown>>;
      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        name: 'single-skill',
        source: 'local',
        sourcePath: 'SKILL.md',
        resourceManifest: [],
      });
    });
    const stored = await SkillStore.getInstance().getAll();
    const content = await SkillStore.getInstance().getContent(stored[0]!.id);
    expect(content?.prompt).toBe('单文件正文');
    expect(content?.resources).toEqual([]);
  });

  it('取消不写入且不保留草稿，下次导入重新进入待确认页', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const dirInput = await screen.findByLabelText('导入技能目录');
    const files = [makeDirFile(VALID_DEMO_SKILL, 'demo-skill/SKILL.md', 'text/markdown')];
    await uploadFiles(dirInput, files);

    await screen.findByText('待确认技能');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    await waitFor(() => {
      expect(screen.queryByText('待确认技能')).not.toBeInTheDocument();
    });
    expect(storageMock.storage.skills).toEqual([]);

    // 再次导入同一目录仍然进入待确认页（没有保留草稿）
    await uploadFiles(screen.getByLabelText('导入技能目录'), files);
    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    expect(storageMock.storage.skills).toEqual([]);
  });

  it('严格校验错误阻断确认并展示错误', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const dirInput = await screen.findByLabelText('导入技能目录');
    const badSkill = `---\nname: bad-skill\ndescription: 描述\nextra-field: nope\n---\n正文`;
    await uploadFiles(dirInput, [makeDirFile(badSkill, 'bad-skill/SKILL.md', 'text/markdown')]);

    await screen.findByText('待确认技能');
    const detail = screen.getByTestId('pending-skill-detail');
    expect(detail.textContent).toContain('不支持的 frontmatter 字段: extra-field');
    expect(screen.getByRole('button', { name: '确认导入' })).toBeDisabled();
    expect(detail.textContent).toContain('存在校验错误');
  });

  it('目录缺少 SKILL.md 时进入待确认页并提示错误', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const dirInput = await screen.findByLabelText('导入技能目录');
    await uploadFiles(dirInput, [makeDirFile('x', 'no-skill/readme.txt')]);

    await screen.findByText('待确认技能');
    expect(screen.getByTestId('pending-skill-detail').textContent).toContain('缺少 SKILL.md');
    expect(screen.getByRole('button', { name: '确认导入' })).toBeDisabled();
  });

  it('同名本地技能重新导入视为更新，确认后原地更新并保留启停状态', async () => {
    storageMock.storage.skills = [
      makeLocalSkill({ id: 'local-1', name: 'demo-skill', description: '旧描述', enabled: false }),
    ];
    render(<SkillsSettingsSection />);

    const dirInput = await screen.findByLabelText('导入技能目录');
    await uploadFiles(dirInput, [
      makeDirFile(VALID_DEMO_SKILL, 'demo-skill/SKILL.md', 'text/markdown'),
    ]);

    await screen.findByText('待确认技能');
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('更新')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<Record<string, unknown>>;
      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        id: 'local-1',
        name: 'demo-skill',
        description: '演示本地导入技能',
        source: 'local',
        enabled: false,
      });
    });
  });

  it('本地技能展示来源与校验警告，并可删除', async () => {
    storageMock.storage.skills = [
      makeLocalSkill({
        validationWarnings: ['scripts/ 中的非 JS 脚本只读不执行: scripts/run.py'],
      }),
    ];
    render(<SkillsSettingsSection />);

    expect(await screen.findByText('本地技能')).toBeInTheDocument();
    expect(screen.getByText('本地导入')).toBeInTheDocument();
    expect(
      screen.getByText('scripts/ 中的非 JS 脚本只读不执行: scripts/run.py'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(storageMock.storage.skills).toEqual([]);
    });
  });

  it('读取导入文件失败时展示错误且不进入待确认页', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    const fileInput = await screen.findByLabelText('导入 SKILL.md');
    const badFile = new File(['x'], 'SKILL.md');
    vi.spyOn(badFile, 'text').mockRejectedValue(new Error('读取失败'));
    await uploadFiles(fileInput, [badFile]);

    await waitFor(() => {
      expect(screen.getByText(/读取导入文件失败/)).toBeInTheDocument();
    });
    expect(screen.queryByText('待确认技能')).not.toBeInTheDocument();
  });
});

describe('PendingSkillsConfirm 多个待确认项可逐个查看', () => {
  const baseItem = (overrides: Partial<PendingLocalSkill>): PendingLocalSkill => ({
    id: 'pending-1',
    name: 'skill-a',
    description: '技能 A',
    prompt: '正文 A',
    resources: [],
    resourceManifest: [],
    sourcePath: 'skill-a/SKILL.md',
    contentHash: 'hash-a',
    validationErrors: [],
    validationWarnings: [],
    changeType: 'new',
    ...overrides,
  });

  it('点击切换不同待确认项查看详情，整体确认传出全部项', async () => {
    const items = [
      baseItem({}),
      baseItem({
        id: 'pending-2',
        name: 'skill-b',
        description: '技能 B',
        prompt: '正文 B',
        changeType: 'update',
        validationWarnings: ['警告 B'],
      }),
    ];
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(<PendingSkillsConfirm items={items} onConfirm={onConfirm} onCancel={onCancel} />);

    expect(screen.getByTestId('pending-skill-detail').textContent).toContain('正文 A');

    fireEvent.click(screen.getByRole('button', { name: /skill-b/ }));
    const detail = screen.getByTestId('pending-skill-detail');
    expect(detail.textContent).toContain('技能 B');
    expect(detail.textContent).toContain('正文 B');
    expect(detail.textContent).toContain('更新');
    expect(detail.textContent).toContain('警告 B');

    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// GitHub 订阅对账与逐次确认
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

function mockFetchRoutes(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const hit = routes[url];
    if (hit) return hit();
    return new Response('Not found', { status: 404, statusText: 'Not Found' });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const GITHUB_SKILL_MD = `---
name: demo-skill
description: 来自 GitHub 的演示技能
license: MIT
---

## GitHub 步骤

执行远程技能步骤。
`;

function githubRoutes(base: {
  refPath: string;
  sha: string;
  subpath: string;
  skillDir: string;
  skillMd?: string;
  extraTree?: Array<{ path: string; type: 'blob' }>;
  extraRaw?: Record<string, () => Response>;
}) {
  const { refPath, sha, subpath, skillDir, skillMd = GITHUB_SKILL_MD } = base;
  const prefix = `${subpath}/${skillDir}`;
  return {
    [`https://api.github.com/repos/o/r/commits/${refPath}`]: jsonRoute({ sha }),
    [`https://api.github.com/repos/o/r/git/trees/${sha}?recursive=1`]: jsonRoute({
      tree: [
        { path: `${prefix}/SKILL.md`, type: 'blob' },
        { path: `${prefix}/references/guide.md`, type: 'blob' },
        { path: `${prefix}/scripts/tool.py`, type: 'blob' },
        ...(base.extraTree ?? []),
      ],
    }),
    [`https://raw.githubusercontent.com/o/r/${sha}/${prefix}/SKILL.md`]: textRoute(skillMd),
    [`https://raw.githubusercontent.com/o/r/${sha}/${prefix}/references/guide.md`]:
      textRoute('参考文档'),
    [`https://raw.githubusercontent.com/o/r/${sha}/${prefix}/scripts/tool.py`]:
      textRoute('print(1)'),
    ...(base.extraRaw ?? {}),
  };
}

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub-1',
    source: 'o/r',
    type: 'github',
    enabled: true,
    lastSyncedAt: null,
    createdAt: 1,
    ...overrides,
  };
}

function makeGithubSkill(overrides: Record<string, unknown> = {}) {
  return {
    id: 'gh-1',
    name: 'demo-skill',
    description: '旧描述',
    prompt: '旧正文',
    resources: [],
    source: 'github:o/r',
    enabled: false,
    sourcePath: 'skills/demo-skill/SKILL.md',
    contentHash: 'old-hash',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('SkillsSettingsSection GitHub 订阅对账与逐次确认', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('支持子路径与 ref 订阅，同步进入待确认页并展示来源/新增/预览/资源/警告，确认后写入且不持久化 token', async () => {
    storageMock.storage.skills = [];
    const routes = githubRoutes({
      refPath: 'main',
      sha: 'sha1',
      subpath: 'custom',
      skillDir: 'demo-skill',
    });
    const fetchMock = mockFetchRoutes(routes);
    render(<SkillsSettingsSection />);

    // 展开并填写 token（仅组件 state）
    fireEvent.click(await screen.findByRole('button', { name: /配置 GitHub Token/ }));
    fireEvent.change(screen.getByPlaceholderText('ghp_xxx 或 github_pat_xxx'), {
      target: { value: 'ghp_secret_token' },
    });

    fireEvent.change(screen.getByPlaceholderText(/输入 GitHub 仓库/), {
      target: { value: 'o/r/custom@main' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加' }));

    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('demo-skill')).toBeInTheDocument();
    expect(within(detail).getByText('来自 GitHub 的演示技能')).toBeInTheDocument();
    expect(within(detail).getByText('github:o/r/custom@main')).toBeInTheDocument();
    expect(within(detail).getByText('新增')).toBeInTheDocument();
    expect(detail.textContent).toContain('## GitHub 步骤');
    expect(detail.textContent).toContain('references/guide.md');
    expect(detail.textContent).toContain('scripts/tool.py');
    expect(detail.textContent).toContain('scripts/ 中的非 JS 脚本只读不执行');

    // 未确认前不写入技能
    expect(storageMock.storage.skills).toEqual([]);

    // token 已用于请求头
    const firstInit = (
      fetchMock.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit | undefined]
    )[1];
    expect(firstInit?.headers).toEqual(
      expect.objectContaining({ Authorization: 'Bearer ghp_secret_token' }),
    );

    fireEvent.click(screen.getByRole('button', { name: '确认同步' }));

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<Record<string, unknown>>;
      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        name: 'demo-skill',
        description: '来自 GitHub 的演示技能',
        source: 'github:o/r/custom@main',
        sourcePath: 'custom/demo-skill/SKILL.md',
        enabled: true,
        license: 'MIT',
      });
      expect(skills[0]!.contentHash).toMatch(/^[0-9a-f]{16}$/);
    });

    await waitFor(() => {
      const subs = storageMock.storage.skillSubscriptions as Array<Record<string, unknown>>;
      expect(subs).toHaveLength(1);
      expect(subs[0]).toMatchObject({
        source: 'o/r/custom@main',
        subpath: 'custom',
        ref: 'main',
        lastSyncedRevision: 'sha1',
      });
      expect(typeof subs[0]!.lastSyncedAt).toBe('number');
    });

    // token 不持久化到 storage
    expect(JSON.stringify(storageMock.storage)).not.toContain('ghp_secret_token');
  });

  it('revision 与目标 ref commit SHA 相同跳过同步并提示已是最新', async () => {
    storageMock.storage.skills = [makeGithubSkill()];
    storageMock.storage.skillSubscriptions = [
      makeSubscription({ lastSyncedRevision: 'sha1', lastSyncedAt: 1 }),
    ];
    const fetchMock = mockFetchRoutes({
      'https://api.github.com/repos/o/r/commits/HEAD': jsonRoute({ sha: 'sha1' }),
    });
    render(<SkillsSettingsSection />);

    fireEvent.click(await screen.findByRole('button', { name: '同步' }));

    expect(await screen.findByText('已是最新')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.github.com/repos/o/r/commits/HEAD');
  });

  it('内容变化进入更新项重新确认，确认后保留 enabled 与用户设置', async () => {
    storageMock.storage.skills = [
      makeGithubSkill({ enabled: false, contentHash: 'old-hash', license: 'MIT' }),
    ];
    storageMock.storage.skillSubscriptions = [
      makeSubscription({ lastSyncedRevision: 'sha0', lastSyncedAt: 1 }),
    ];
    mockFetchRoutes(
      githubRoutes({
        refPath: 'HEAD',
        sha: 'sha2',
        subpath: 'skills',
        skillDir: 'demo-skill',
      }),
    );
    render(<SkillsSettingsSection />);

    fireEvent.click(await screen.findByRole('button', { name: '同步' }));

    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('更新')).toBeInTheDocument();
    expect(detail.textContent).toContain('## GitHub 步骤');
    // 未确认前不更新
    expect((storageMock.storage.skills as Array<Record<string, unknown>>)[0]!.contentHash).toBe(
      'old-hash',
    );

    fireEvent.click(screen.getByRole('button', { name: '确认同步' }));

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<Record<string, unknown>>;
      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({
        id: 'gh-1',
        name: 'demo-skill',
        description: '来自 GitHub 的演示技能',
        enabled: false,
        license: 'MIT',
      });
      expect(skills[0]!.contentHash).not.toBe('old-hash');
    });
    await waitFor(() => {
      const subs = storageMock.storage.skillSubscriptions as Array<Record<string, unknown>>;
      expect(subs[0]!.lastSyncedRevision).toBe('sha2');
    });
  });

  it('取消不写入且不保留草稿，下次同步重新进入待确认页', async () => {
    storageMock.storage.skills = [];
    storageMock.storage.skillSubscriptions = [
      makeSubscription({ lastSyncedRevision: 'sha0', lastSyncedAt: 1 }),
    ];
    mockFetchRoutes(
      githubRoutes({
        refPath: 'HEAD',
        sha: 'sha1',
        subpath: 'skills',
        skillDir: 'demo-skill',
      }),
    );
    render(<SkillsSettingsSection />);

    fireEvent.click(await screen.findByRole('button', { name: '同步' }));
    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    await waitFor(() => {
      expect(screen.queryByText('待确认技能')).not.toBeInTheDocument();
    });
    expect(storageMock.storage.skills).toEqual([]);
    const subs = storageMock.storage.skillSubscriptions as Array<Record<string, unknown>>;
    expect(subs[0]!.lastSyncedRevision).toBe('sha0');

    // 再次同步仍重新进入待确认页（不保留草稿）
    fireEvent.click(screen.getByRole('button', { name: '同步' }));
    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    expect(storageMock.storage.skills).toEqual([]);
  });

  it('上游删除的技能进入删除项，确认后删除已有技能', async () => {
    storageMock.storage.skills = [makeGithubSkill({ id: 'gh-old', name: 'old-skill' })];
    storageMock.storage.skillSubscriptions = [
      makeSubscription({ lastSyncedRevision: 'sha0', lastSyncedAt: 1 }),
    ];
    mockFetchRoutes({
      'https://api.github.com/repos/o/r/commits/HEAD': jsonRoute({ sha: 'sha1' }),
      'https://api.github.com/repos/o/r/git/trees/sha1?recursive=1': jsonRoute({ tree: [] }),
    });
    render(<SkillsSettingsSection />);

    fireEvent.click(await screen.findByRole('button', { name: '同步' }));
    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('删除')).toBeInTheDocument();
    expect(within(detail).getByText('old-skill')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认同步' }));

    await waitFor(() => {
      expect(storageMock.storage.skills).toEqual([]);
    });
    await waitFor(() => {
      const subs = storageMock.storage.skillSubscriptions as Array<Record<string, unknown>>;
      expect(subs[0]!.lastSyncedRevision).toBe('sha1');
    });
  });

  it('SKILL.md 读取失败的技能不进入待确认页，并在确认页展示同步错误', async () => {
    storageMock.storage.skills = [];
    const routes = githubRoutes({
      refPath: 'HEAD',
      sha: 'sha1',
      subpath: 'skills',
      skillDir: 'demo-skill',
      extraTree: [{ path: 'skills/broken/SKILL.md', type: 'blob' }],
      extraRaw: {
        'https://raw.githubusercontent.com/o/r/sha1/skills/broken/SKILL.md': errorRoute(
          500,
          'Server Error',
        ),
        'https://api.github.com/repos/o/r/contents/skills/broken/SKILL.md?ref=sha1': errorRoute(
          500,
          'Server Error',
        ),
      },
    });
    mockFetchRoutes(routes);
    render(<SkillsSettingsSection />);

    fireEvent.change(screen.getByPlaceholderText(/输入 GitHub 仓库/), {
      target: { value: 'o/r' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加' }));

    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    const confirm = screen.getByTestId('pending-skills-confirm');
    expect(confirm.textContent).toContain('skills/broken');
    expect(confirm.textContent).toContain('SKILL.md');
    expect(screen.getByTestId('pending-skill-detail').textContent).toContain('demo-skill');
    expect(screen.queryByText('broken')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认同步' }));

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<Record<string, unknown>>;
      expect(skills).toHaveLength(1);
      expect(skills[0]!.name).toBe('demo-skill');
    });
    // 存在同步错误时不更新 lastSyncedRevision，便于下次重试失败技能
    const subs = storageMock.storage.skillSubscriptions as Array<Record<string, unknown>>;
    expect(subs[0]!.lastSyncedRevision).toBeUndefined();
  });

  it('非法订阅地址直接提示错误且不写入订阅', async () => {
    storageMock.storage.skills = [];
    render(<SkillsSettingsSection />);

    fireEvent.change(screen.getByPlaceholderText(/输入 GitHub 仓库/), {
      target: { value: 'not-a-repo' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加' }));

    expect(await screen.findByText(/无法解析订阅地址/)).toBeInTheDocument();
    expect(storageMock.storage.skillSubscriptions).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 同名优先级与设置页统一管理（#549）
// ---------------------------------------------------------------------------

describe('SkillsSettingsSection 同名优先级与统一管理', () => {
  it('同名冲突显示被覆盖提示：本地生效，订阅与内置提示被本地覆盖', async () => {
    storageMock.storage.skills = [
      makeBuiltinSkill({ id: 'builtin-1', name: 'tab-cleanup', source: 'builtin:tabs' }),
      makeGithubSkill({
        id: 'gh-1',
        name: 'tab-cleanup',
        source: 'github:o/r',
        enabled: true,
      }),
      makeLocalSkill({ id: 'local-1', name: 'tab-cleanup', source: 'local' }),
    ];

    render(<SkillsSettingsSection />);

    const builtinCard = await screen.findByTestId('skill-card-builtin-1');
    const githubCard = await screen.findByTestId('skill-card-gh-1');
    const localCard = await screen.findByTestId('skill-card-local-1');

    expect(within(builtinCard).getByTestId('skill-overridden-builtin-1').textContent).toContain(
      '已被',
    );
    expect(within(builtinCard).getByTestId('skill-overridden-builtin-1').textContent).toContain(
      '本地导入',
    );
    expect(within(githubCard).getByTestId('skill-overridden-gh-1').textContent).toContain('覆盖');
    expect(within(localCard).queryByTestId('skill-overridden-local-1')).not.toBeInTheDocument();
  });

  it('统一展示内置、订阅、本地三种来源并可启停；内置不可删除，本地可删除/重新导入', async () => {
    storageMock.storage.skills = [
      makeBuiltinSkill({ id: 'builtin-1', name: 'tab-cleanup' }),
      makeGithubSkill({
        id: 'gh-1',
        name: 'remote-skill',
        source: 'github:o/r',
        enabled: true,
      }),
      makeLocalSkill({ id: 'local-1', name: 'local-demo' }),
    ];
    storageMock.storage.skillSubscriptions = [
      makeSubscription({
        id: 'sub-1',
        source: 'o/r',
        subpath: 'custom',
        ref: 'main',
        lastSyncedRevision: 'abcdef1234567890',
        lastSyncedAt: 1,
      }),
    ];

    render(<SkillsSettingsSection />);

    expect(await screen.findByText('内置技能')).toBeInTheDocument();
    expect(screen.getByText('本地技能')).toBeInTheDocument();
    expect(screen.getByText('GitHub 订阅')).toBeInTheDocument();
    expect(screen.getAllByRole('switch')).toHaveLength(3);

    const builtinCard = screen.getByTestId('skill-card-builtin-1');
    expect(within(builtinCard).queryByRole('button', { name: '删除' })).not.toBeInTheDocument();

    const localCard = screen.getByTestId('skill-card-local-1');
    expect(within(localCard).getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(within(localCard).getByTestId('local-skill-reimport-local-1')).toBeInTheDocument();
    expect(within(localCard).getByText('重新导入')).toBeInTheDocument();

    // 订阅管理展示子路径 / ref / revision 状态与同步入口
    const subCard = screen.getByTestId('subscription-card-sub-1');
    expect(subCard.textContent).toContain('o/r');
    expect(subCard.textContent).toContain('子路径');
    expect(subCard.textContent).toContain('custom');
    expect(subCard.textContent).toContain('ref');
    expect(subCard.textContent).toContain('main');
    expect(subCard.textContent).toContain('revision');
    expect(subCard.textContent).toContain('abcdef1');
    expect(within(subCard).getByRole('button', { name: '同步' })).toBeInTheDocument();
  });

  it('未同步订阅展示 revision 未同步状态', async () => {
    storageMock.storage.skills = [];
    storageMock.storage.skillSubscriptions = [
      makeSubscription({ id: 'sub-1', source: 'o/r', lastSyncedRevision: undefined }),
    ];
    render(<SkillsSettingsSection />);

    const subCard = await screen.findByTestId('subscription-card-sub-1');
    expect(subCard.textContent).toContain('未同步');
  });

  it('展示标准字段（只读）、校验警告、来源与 scripts 授权说明', async () => {
    storageMock.storage.skills = [
      makeLocalSkill({
        id: 'local-1',
        name: 'rich-skill',
        license: 'MIT',
        compatibility: '浏览器扩展',
        metadata: { version: '1', author: 'me' },
        allowedTools: 'tab_search',
        validationWarnings: ['scripts/ 中的非 JS 脚本只读不执行: scripts/run.py'],
      }),
    ];

    render(<SkillsSettingsSection />);

    const fields = await screen.findByTestId('skill-fields-local-1');
    expect(fields.textContent).toContain('license');
    expect(fields.textContent).toContain('MIT');
    expect(fields.textContent).toContain('compatibility');
    expect(fields.textContent).toContain('浏览器扩展');
    expect(fields.textContent).toContain('metadata');
    expect(fields.textContent).toContain('version: 1');
    expect(fields.textContent).toContain('author: me');
    expect(fields.textContent).toContain('allowed-tools');
    expect(fields.textContent).toContain('tab_search');
    // 标准字段只读展示，不提供可编辑输入
    expect(screen.queryByDisplayValue('MIT')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('tab_search')).not.toBeInTheDocument();

    expect(
      screen.getByText('scripts/ 中的非 JS 脚本只读不执行: scripts/run.py'),
    ).toBeInTheDocument();
    expect(screen.getByText('本地导入')).toBeInTheDocument();
    const scriptsNotice = screen.getByTestId('skills-scripts-notice');
    expect(scriptsNotice.textContent).toContain('仅 .js / .mjs');
    expect(scriptsNotice.textContent).toContain('其他语言脚本只读不执行');
  });

  it('本地技能通过卡片重新导入同名技能进入更新确认', async () => {
    storageMock.storage.skills = [
      makeLocalSkill({ id: 'local-1', name: 'demo-skill', description: '旧描述' }),
    ];
    render(<SkillsSettingsSection />);

    const reimportInput = await screen.findByTestId('local-skill-reimport-local-1');
    await uploadFiles(reimportInput, [
      makeDirFile(VALID_DEMO_SKILL, 'demo-skill/SKILL.md', 'text/markdown'),
    ]);

    expect(await screen.findByText('待确认技能')).toBeInTheDocument();
    const detail = screen.getByTestId('pending-skill-detail');
    expect(within(detail).getByText('更新')).toBeInTheDocument();
    expect(within(detail).getByText('demo-skill')).toBeInTheDocument();
  });
});

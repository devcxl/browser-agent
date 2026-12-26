import React from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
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

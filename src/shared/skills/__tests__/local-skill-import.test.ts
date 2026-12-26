import { describe, it, expect } from 'vitest';
import type { Skill } from '@/shared/types';
import {
  isLocalSkill,
  pendingSkillFields,
  readDirectorySkill,
  readSingleSkillFile,
} from '../local-skill-import';
import { isExecutableScriptPath } from '../skill-parser';

const SKILL_MD = `---
name: demo-skill
description: 演示本地导入
license: MIT
compatibility: 浏览器扩展
metadata:
  version: "1"
allowed-tools: tab_search
---

## 正文
`;

function dirFile(content: string, relativePath: string, type = 'text/plain'): File {
  const file = new File([content], relativePath.split('/').pop()!, { type });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

function localSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'local-1',
    name: 'demo-skill',
    description: '旧描述',
    prompt: '旧正文',
    resources: [],
    source: 'local',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('local-skill-import', () => {
  it('目录导入解析 SKILL.md 与资源，二进制只记清单并生成警告', async () => {
    const pending = await readDirectorySkill(
      [
        dirFile(SKILL_MD, 'demo-skill/SKILL.md', 'text/markdown'),
        dirFile('console.log(1)', 'demo-skill/scripts/run.js'),
        dirFile('export const x = 1;', 'demo-skill/scripts/helper.mjs'),
        dirFile('print(1)', 'demo-skill/scripts/tool.py'),
        dirFile('参考内容', 'demo-skill/references/guide.md'),
        dirFile('PNG', 'demo-skill/assets/logo.png', 'image/png'),
      ],
      [],
    );

    expect(pending.name).toBe('demo-skill');
    expect(pending.description).toBe('演示本地导入');
    expect(pending.license).toBe('MIT');
    expect(pending.compatibility).toBe('浏览器扩展');
    expect(pending.metadata).toEqual({ version: '1' });
    expect(pending.allowedTools).toBe('tab_search');
    expect(pending.prompt).toContain('## 正文');
    expect(pending.sourcePath).toBe('demo-skill/SKILL.md');
    expect(pending.changeType).toBe('new');
    expect(pending.validationErrors).toEqual([]);
    expect(pending.contentHash).toMatch(/^[0-9a-f]{16}$/);

    expect(pending.resourceManifest).toEqual([
      { path: 'assets/logo.png', size: 3, type: 'binary', readable: false },
      { path: 'references/guide.md', size: 12, type: 'text', readable: true },
      { path: 'scripts/helper.mjs', size: 19, type: 'text', readable: true },
      { path: 'scripts/run.js', size: 14, type: 'text', readable: true },
      { path: 'scripts/tool.py', size: 8, type: 'text', readable: true },
    ]);
    expect(pending.resources.map((r) => r.path)).toEqual([
      'references/guide.md',
      'scripts/helper.mjs',
      'scripts/run.js',
      'scripts/tool.py',
    ]);

    expect(pending.validationWarnings).toEqual([
      '二进制资源仅记录清单，不存储内容: assets/logo.png',
      'scripts/ 中的非 JS 脚本只读不执行: scripts/tool.py',
    ]);
  });

  it('空文件列表按缺少 SKILL.md 处理', async () => {
    const pending = await readDirectorySkill([], []);

    expect(pending.name).toBe('');
    expect(pending.validationErrors).toEqual(['缺少 SKILL.md']);
  });

  it('目录缺少 SKILL.md 时返回校验错误', async () => {
    const pending = await readDirectorySkill([dirFile('x', 'demo-skill/readme.txt')], []);

    expect(pending.name).toBe('demo-skill');
    expect(pending.validationErrors).toEqual(['缺少 SKILL.md']);
    expect(pending.prompt).toBe('');
    expect(pending.changeType).toBe('new');
  });

  it('目录名与 name 不一致时严格校验报错', async () => {
    const pending = await readDirectorySkill(
      [dirFile(SKILL_MD, 'other-dir/SKILL.md', 'text/markdown')],
      [],
    );

    expect(pending.validationErrors.join(' ')).toContain('目录名');
  });

  it('忽略路径穿越的非法资源路径并记录警告', async () => {
    const pending = await readDirectorySkill(
      [
        dirFile(SKILL_MD, 'demo-skill/SKILL.md', 'text/markdown'),
        dirFile('secret', 'demo-skill/../escape.txt'),
      ],
      [],
    );

    expect(pending.validationWarnings.join(' ')).toContain('忽略非法资源路径');
    expect(pending.resourceManifest).toEqual([]);
  });

  it('无根目录前缀的文件按扁平目录处理', async () => {
    const flatSkillMd = new File([SKILL_MD], 'SKILL.md', { type: 'text/markdown' });
    const pending = await readDirectorySkill([flatSkillMd], []);

    expect(pending.name).toBe('demo-skill');
    expect(pending.sourcePath).toBe('SKILL.md');
    expect(pending.validationErrors).toEqual([]);
  });

  it('按内容 NUL 字节识别二进制资源', async () => {
    const pending = await readDirectorySkill(
      [
        dirFile(SKILL_MD, 'demo-skill/SKILL.md', 'text/markdown'),
        dirFile('a\u0000b', 'demo-skill/data.txt'),
      ],
      [],
    );

    expect(pending.resourceManifest).toEqual([
      { path: 'data.txt', size: 3, type: 'binary', readable: false },
    ]);
    expect(pending.resources).toEqual([]);
    expect(pending.validationWarnings.join(' ')).toContain('二进制资源仅记录清单');
  });

  it('单文件导入仅读取 SKILL.md，资源为空', async () => {
    const file = new File([SKILL_MD], 'SKILL.md', { type: 'text/markdown' });
    const pending = await readSingleSkillFile(file, []);

    expect(pending.name).toBe('demo-skill');
    expect(pending.sourcePath).toBe('SKILL.md');
    expect(pending.resources).toEqual([]);
    expect(pending.resourceManifest).toEqual([]);
    expect(pending.validationErrors).toEqual([]);
  });

  it('仅同名本地技能视为更新，订阅/内置同名技能不视为更新', async () => {
    const file = new File([SKILL_MD], 'SKILL.md', { type: 'text/markdown' });

    const updated = await readSingleSkillFile(file, [localSkill({ id: 'local-9' })]);
    expect(updated.changeType).toBe('update');
    expect(updated.existingSkillId).toBe('local-9');

    const legacyLocal = await readSingleSkillFile(file, [
      localSkill({ id: 'legacy', source: undefined }),
    ]);
    expect(legacyLocal.changeType).toBe('update');

    const githubSameName = await readSingleSkillFile(file, [
      localSkill({ id: 'gh-1', source: 'github:owner/repo' }),
    ]);
    expect(githubSameName.changeType).toBe('new');
    expect(githubSameName.existingSkillId).toBeUndefined();
  });

  it('isExecutableScriptPath 仅 .js / .mjs 可执行', () => {
    expect(isExecutableScriptPath('scripts/run.js')).toBe(true);
    expect(isExecutableScriptPath('scripts/run.mjs')).toBe(true);
    expect(isExecutableScriptPath('scripts/RUN.JS')).toBe(true);
    expect(isExecutableScriptPath('scripts/run.py')).toBe(false);
    expect(isExecutableScriptPath('scripts/run.sh')).toBe(false);
  });

  it('isLocalSkill 识别 local 来源与旧的无来源技能', () => {
    expect(isLocalSkill(localSkill())).toBe(true);
    expect(isLocalSkill(localSkill({ source: undefined }))).toBe(true);
    expect(isLocalSkill(localSkill({ source: 'builtin:tabs' }))).toBe(false);
    expect(isLocalSkill(localSkill({ source: 'github:owner/repo' }))).toBe(false);
  });

  it('最小 SKILL.md 的 pendingSkillFields 不包含未声明的可选字段', async () => {
    const minimal = `---\nname: minimal-skill\ndescription: 最小技能\n---\n正文`;
    const pending = await readSingleSkillFile(
      new File([minimal], 'SKILL.md', { type: 'text/markdown' }),
      [],
    );
    const fields = pendingSkillFields(pending);

    expect(fields).not.toHaveProperty('license');
    expect(fields).not.toHaveProperty('compatibility');
    expect(fields).not.toHaveProperty('metadata');
    expect(fields).not.toHaveProperty('allowedTools');
  });

  it('pendingSkillFields 生成 source=local 的写入字段并保留标准字段', async () => {
    const pending = await readSingleSkillFile(
      new File([SKILL_MD], 'SKILL.md', { type: 'text/markdown' }),
      [],
    );
    const fields = pendingSkillFields(pending);

    expect(fields).toMatchObject({
      name: 'demo-skill',
      description: '演示本地导入',
      prompt: pending.prompt,
      resources: [],
      source: 'local',
      license: 'MIT',
      compatibility: '浏览器扩展',
      metadata: { version: '1' },
      allowedTools: 'tab_search',
      sourcePath: 'SKILL.md',
      contentHash: pending.contentHash,
      resourceManifest: [],
      validationWarnings: [],
    });
  });
});

import { describe, it, expect } from 'vitest';
import {
  parseSkillMarkdown,
  buildResourceManifest,
  computeSkillContentHash,
  isBinaryResource,
  STANDARD_FRONTMATTER_FIELDS,
} from '../skill-parser';

const VALID_SKILL = `---
name: demo-skill
description: 当用户需要演示技能时使用
license: MIT
compatibility: 需要浏览器扩展环境
metadata:
  category: demo
  version: "1"
allowed-tools: tab_search tab_open
---

## 演示技能

请按步骤执行。
`;

describe('skill-parser', () => {
  it('标准 6 字段白名单', () => {
    expect(STANDARD_FRONTMATTER_FIELDS).toEqual([
      'name',
      'description',
      'license',
      'compatibility',
      'metadata',
      'allowed-tools',
    ]);
  });

  it('严格模式解析完整合法 SKILL.md', () => {
    const result = parseSkillMarkdown(VALID_SKILL, {
      mode: 'strict',
      dirName: 'demo-skill',
      sourcePath: 'demo-skill/SKILL.md',
    });
    expect(result.ok).toBe(true);
    expect(result.skipped).toBe(false);
    expect(result.errors).toEqual([]);
    expect(result.skill).toMatchObject({
      name: 'demo-skill',
      description: '当用户需要演示技能时使用',
      license: 'MIT',
      compatibility: '需要浏览器扩展环境',
      metadata: { category: 'demo', version: '1' },
      allowedTools: 'tab_search tab_open',
      prompt: '## 演示技能\n\n请按步骤执行。',
    });
  });

  it('严格模式：缺少 frontmatter 阻断', () => {
    const result = parseSkillMarkdown('# 没有 frontmatter', { mode: 'strict' });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('frontmatter');
  });

  it('宽松模式：YAML 无法解析时跳过并记录错误', () => {
    const raw = `---\nname: [unclosed\ndescription: x\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'x' });
    expect(result.ok).toBe(false);
    expect(result.skipped).toBe(true);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('严格模式：额外字段报错', () => {
    const raw = `---\nname: demo\ndescription: 描述\nextra-field: nope\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'strict', dirName: 'demo' });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('extra-field');
  });

  it('宽松模式：额外字段不阻断并记录警告', () => {
    const raw = `---\nname: demo\ndescription: 描述\nextra-field: nope\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'demo' });
    expect(result.ok).toBe(true);
    expect(result.skill?.validationWarnings?.join(' ')).toContain('extra-field');
  });

  it('宽松模式：缺少 description 跳过', () => {
    const raw = `---\nname: demo\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'demo' });
    expect(result.ok).toBe(false);
    expect(result.skipped).toBe(true);
  });

  it('宽松模式：空 description 跳过', () => {
    const raw = `---\nname: demo\ndescription: "   "\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'demo' });
    expect(result.ok).toBe(false);
    expect(result.skipped).toBe(true);
  });

  it('严格模式：name 规则校验', () => {
    const badNames = [
      'Upper',
      '-leading',
      'trailing-',
      'double--hyphen',
      'anthropic-skill',
      'my-claude',
      'bad<tag>',
      'a'.repeat(65),
    ];
    for (const name of badNames) {
      const raw = `---\nname: "${name}"\ndescription: 描述\n---\nbody`;
      const result = parseSkillMarkdown(raw, { mode: 'strict' });
      expect(result.ok, name).toBe(false);
    }
  });

  it('严格模式：name 必须与目录名一致', () => {
    const raw = `---\nname: demo\ndescription: 描述\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'strict', dirName: 'other' });
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toContain('目录名');
  });

  it('严格模式：description 长度与 XML 标签校验', () => {
    const tooLong = `---\nname: demo\ndescription: "${'a'.repeat(1025)}"\n---\nbody`;
    expect(parseSkillMarkdown(tooLong, { mode: 'strict' }).ok).toBe(false);
    const xml = `---\nname: demo\ndescription: "含 <tag> 的描述"\n---\nbody`;
    expect(parseSkillMarkdown(xml, { mode: 'strict' }).ok).toBe(false);
  });

  it('严格模式：compatibility 必须为字符串且 ≤500', () => {
    const num = `---\nname: demo\ndescription: 描述\ncompatibility: 123\n---\nbody`;
    expect(parseSkillMarkdown(num, { mode: 'strict' }).ok).toBe(false);
    const tooLong = `---\nname: demo\ndescription: 描述\ncompatibility: "${'a'.repeat(501)}"\n---\nbody`;
    expect(parseSkillMarkdown(tooLong, { mode: 'strict' }).ok).toBe(false);
  });

  it('严格模式：metadata 为字符串键值映射（值统一转字符串）', () => {
    const raw = `---\nname: demo\ndescription: 描述\nmetadata:\n  version: 2\n  enabled: true\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'strict' });
    expect(result.ok).toBe(true);
    expect(result.skill?.metadata).toEqual({ version: '2', enabled: 'true' });
  });

  it('严格模式：metadata 嵌套对象报错', () => {
    const raw = `---\nname: demo\ndescription: 描述\nmetadata:\n  nested:\n    a: b\n---\nbody`;
    expect(parseSkillMarkdown(raw, { mode: 'strict' }).ok).toBe(false);
  });

  it('严格模式：allowed-tools 必须为字符串', () => {
    const raw = `---\nname: demo\ndescription: 描述\nallowed-tools:\n  - a\n---\nbody`;
    expect(parseSkillMarkdown(raw, { mode: 'strict' }).ok).toBe(false);
  });

  it('宽松模式：非法 name 回退目录名并记录警告', () => {
    const raw = `---\nname: BadName\ndescription: 描述\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'fallback-dir' });
    expect(result.ok).toBe(true);
    expect(result.skill?.name).toBe('fallback-dir');
    expect(result.skill?.validationWarnings?.length).toBeGreaterThan(0);
  });

  it('宽松模式：无 name 且无目录名仍加载并记录警告', () => {
    const raw = `---\ndescription: 描述\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient' });
    expect(result.ok).toBe(true);
    expect(result.skill?.validationWarnings?.length).toBeGreaterThan(0);
  });

  it('isBinaryResource 按扩展名与 NUL 内容识别', () => {
    expect(isBinaryResource({ path: 'assets/logo.png', content: 'x' })).toBe(true);
    expect(isBinaryResource({ path: 'scripts/run.mjs', content: 'console.log(1)' })).toBe(false);
    expect(isBinaryResource({ path: 'notes.txt', content: 'a\u0000b' })).toBe(true);
  });

  it('buildResourceManifest 区分 text 与 binary 并计算大小', () => {
    const manifest = buildResourceManifest([
      { path: 'references/guide.md', content: '你好' },
      { path: 'assets/logo.png', content: 'abc' },
    ]);
    expect(manifest).toEqual([
      { path: 'references/guide.md', size: 6, type: 'text', readable: true },
      { path: 'assets/logo.png', size: 3, type: 'binary', readable: false },
    ]);
  });

  it('computeSkillContentHash 确定性且随内容变化', () => {
    const a = computeSkillContentHash('prompt', [{ path: 'a.md', content: 'A' }]);
    const b = computeSkillContentHash('prompt', [{ path: 'a.md', content: 'A' }]);
    const c = computeSkillContentHash('prompt', [{ path: 'a.md', content: 'B' }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

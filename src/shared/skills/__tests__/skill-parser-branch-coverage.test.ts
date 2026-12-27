import { describe, it, expect } from 'vitest';
import { isBinaryResource, parseSkillMarkdown } from '../skill-parser';

const VALID_SKILL = `---
name: demo
description: 演示技能
---
正文`;

describe('skill-parser 分支覆盖', () => {
  it('省略 options 时默认 strict 模式', () => {
    const result = parseSkillMarkdown(VALID_SKILL);
    expect(result.ok).toBe(true);
    expect(result.skill?.name).toBe('demo');
  });

  it('metadata 不是键值映射时记录错误', () => {
    for (const value of ['bad', '["a"]', 'null']) {
      const raw = `---\nname: demo\ndescription: 描述\nmetadata: ${value}\n---\nbody`;
      const result = parseSkillMarkdown(raw, { mode: 'strict' });
      expect(result.ok, value).toBe(false);
      expect(result.errors.join(' ')).toContain('metadata 必须为字符串键值映射');
    }
  });

  it('metadata 值为 null 时归一化为空字符串', () => {
    const raw = `---\nname: demo\ndescription: 描述\nmetadata:\n  empty: null\n  blank:\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'strict' });
    expect(result.ok).toBe(true);
    expect(result.skill?.metadata).toEqual({ empty: '', blank: '' });
  });

  it('frontmatter 不是对象时拒绝（数组与 null）', () => {
    const arrayRaw = `---\n- a\n- b\n---\nbody`;
    const arrayResult = parseSkillMarkdown(arrayRaw, { mode: 'strict' });
    expect(arrayResult.ok).toBe(false);
    expect(arrayResult.errors.join(' ')).toContain('frontmatter 必须为键值映射');

    const nullRaw = `---\nnull\n---\nbody`;
    const nullResult = parseSkillMarkdown(nullRaw, { mode: 'lenient', dirName: 'demo' });
    expect(nullResult.ok).toBe(false);
    expect(nullResult.skipped).toBe(true);
  });

  it('宽松模式：合法 name 与目录名不一致时回退到目录名并记录警告', () => {
    const raw = `---\nname: demo\ndescription: 描述\n---\nbody`;
    const result = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'other-dir' });
    expect(result.ok).toBe(true);
    expect(result.skill?.name).toBe('other-dir');
    expect(result.warnings.join(' ')).toContain('目录名');
  });

  it('license 非字符串时记录错误', () => {
    const raw = `---\nname: demo\ndescription: 描述\nlicense: 123\n---\nbody`;
    const strict = parseSkillMarkdown(raw, { mode: 'strict' });
    expect(strict.ok).toBe(false);
    expect(strict.errors.join(' ')).toContain('license 必须为字符串');

    const lenient = parseSkillMarkdown(raw, { mode: 'lenient', dirName: 'demo' });
    expect(lenient.ok).toBe(true);
    expect(lenient.skill?.license).toBeUndefined();
    expect(lenient.warnings.join(' ')).toContain('license 必须为字符串');
  });

  it('isBinaryResource 对无扩展名路径仍按 NUL 字节判断', () => {
    expect(isBinaryResource({ path: 'README', content: 'plain text' })).toBe(false);
    expect(isBinaryResource({ path: 'README', content: 'has\u0000nul' })).toBe(true);
  });
});

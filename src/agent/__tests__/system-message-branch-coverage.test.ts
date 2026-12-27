import { describe, it, expect } from 'vitest';
import type { ModelMessage } from 'ai';
import type { Skill } from '@/shared/types/skill';
import {
  buildPageTargetMessage,
  buildPreservedSkillsMessage,
  buildSkillCatalogMessage,
  injectSourceReferences,
  isSourceReferencesMessage,
} from '../system-message';

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    id: 'skill-1',
    name: 'caveman',
    description: 'Speak like a caveman',
    prompt: 'Speak in caveman style.',
    resources: [],
    source: 'builtin:fun',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('system-message 分支覆盖', () => {
  it('技能 name/description 为空字符串时归一化为空字段', () => {
    const message = buildSkillCatalogMessage([
      makeSkill({ name: 'named', description: '' }),
      makeSkill({ id: 's2', name: '', description: 'desc-only' }),
    ]);
    const content = String(message?.content);
    expect(content).toContain('- named: ');
    expect(content).toContain('- : desc-only');
  });

  it('技能 description 超过上限时截断并追加省略号', () => {
    const longDesc = 'a'.repeat(1100);
    const message = buildSkillCatalogMessage([makeSkill({ description: longDesc })]);
    const content = String(message?.content);
    expect(content).toContain(`${'a'.repeat(1024)}…`);
    expect(content).not.toContain('a'.repeat(1025));
  });

  it('压缩保留技能：空来源省略来源后缀，缺失 instructions 时输出空正文', () => {
    const message = buildPreservedSkillsMessage([
      { name: 'no-source', source: '', instructions: undefined },
    ]);
    const content = String(message?.content);
    expect(content).toContain('### no-source');
    expect(content).not.toContain('来源：');
  });

  it('页面目标缺少标题与 URL 时只输出 tabId 与 windowId', () => {
    const content = String(buildPageTargetMessage({ windowId: 2, tabId: 1, url: '', boundAt: 1 }).content);
    expect(content).toContain('- tabId 1 | windowId 2\n');
  });

  it('没有来源时移除已有引用消息', () => {
    const history: ModelMessage[] = [
      { role: 'system', content: 'static prompt' },
      { role: 'user', content: '问题' },
    ];
    const withRefs = injectSourceReferences(history, [{ ref: 1, url: 'https://a.test/' }]);
    const removed = injectSourceReferences(withRefs, []);

    expect(removed).toEqual(history);
    expect(removed.some(isSourceReferencesMessage)).toBe(false);
  });

  it('首条消息不是 system 时把引用表插到最前', () => {
    const result = injectSourceReferences(
      [{ role: 'user', content: '问题' }],
      [{ ref: 1, url: 'https://a.test/' }],
    );

    expect(isSourceReferencesMessage(result[0]!)).toBe(true);
    expect(result[1]).toEqual({ role: 'user', content: '问题' });
  });
});

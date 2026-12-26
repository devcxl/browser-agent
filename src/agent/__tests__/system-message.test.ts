import { describe, it, expect } from 'vitest';
import type { ModelMessage } from 'ai';
import type { Skill } from '@/shared/types/skill';
import {
  buildPageTargetMessage,
  buildPreservedSkillsMessage,
  buildReadOnlyMessage,
  buildSelectedTabsMessage,
  buildSkillCatalogMessage,
  buildSourceReferencesMessage,
  buildSystemMessageContent,
  injectSourceReferences,
  isSourceReferencesMessage,
  SKILL_CATALOG_HEADING,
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

describe('buildPageTargetMessage', () => {
  it('没有目标时禁止把活动标签页当作默认操作对象', () => {
    const content = String(buildPageTargetMessage().content);

    expect(content).toContain('没有明确选定的网页操作目标');
    expect(content).toContain('不要猜测页面目标');
    expect(content).toContain('activeTab');
    expect(content).toContain('不要调用依赖页面目标的工具');
  });

  it('有目标时注入 tabId/windowId，并说明焦点变化不改写绑定', () => {
    const content = String(
      buildPageTargetMessage({
        windowId: 3,
        tabId: 42,
        title: 'Order\nInjected',
        url: 'https://shop.test/order',
        boundAt: 1,
      }).content,
    );

    expect(content).toContain('tabId 42');
    expect(content).toContain('windowId 3');
    expect(content).toContain('Order Injected');
    expect(content).toContain('不要替换成活动标签页');
    expect(content).toContain('焦点变化不改变该绑定');
    expect(content).toContain('不构成操作批准');
  });
});

describe('buildSelectedTabsMessage', () => {
  it('列出 tabId，并按需附带标题/URL', () => {
    const message = buildSelectedTabsMessage([
      { tabId: 1 },
      { tabId: 2, title: 'Only title' },
      { tabId: 3, url: 'https://only-url.test/' },
      { tabId: 4, title: 'Both', url: 'https://both.test/' },
    ]);
    const content = String(message.content);

    expect(message.role).toBe('system');
    expect(content).toContain('- tabId 1\n');
    expect(content).toContain('- tabId 2 | Only title\n');
    expect(content).toContain('- tabId 3 | https://only-url.test/\n');
    expect(content).toContain('- tabId 4 | Both | https://both.test/');
    expect(content).toContain('page_read_many');
    expect(content).toContain('不构成操作批准');
  });

  it('压平换行并截断超长标题/URL', () => {
    const message = buildSelectedTabsMessage([
      {
        tabId: 9,
        title: `Line1\nLine2${'x'.repeat(200)}`,
        url: `https://a.test/${'y'.repeat(400)}`,
      },
    ]);
    const content = String(message.content);

    expect(content).not.toContain('Line1\nLine2');
    expect(content).toContain('Line1 Line2');
    expect(content).toContain('…');
    // 标题/URL 截断后不再保留完整原始值。
    expect(content).not.toContain(`Line1 Line2${'x'.repeat(200)}`);
    expect(content).not.toContain(`https://a.test/${'y'.repeat(400)}`);
  });
});

describe('技能目录层', () => {
  it('仅包含已启用技能，列出 name、description 与来源', () => {
    const message = buildSkillCatalogMessage([
      makeSkill(),
      makeSkill({ id: 's2', name: 'disabled-skill', description: '不应出现', enabled: false }),
      makeSkill({ id: 's3', name: 'researcher', description: 'Search docs', source: 'local' }),
    ]);
    const content = String(message?.content);

    expect(message?.role).toBe('system');
    expect(content).toContain(SKILL_CATALOG_HEADING);
    expect(content).toContain('- caveman: Speak like a caveman [来源: builtin:fun]');
    expect(content).toContain('- researcher: Search docs [来源: local]');
    expect(content).not.toContain('disabled-skill');
    expect(content).toContain('path');
  });

  it('缺少来源时目录不附来源后缀', () => {
    const message = buildSkillCatalogMessage([
      makeSkill({ source: undefined, description: 'No source skill' }),
    ]);
    const content = String(message?.content);

    expect(content).toContain('- caveman: No source skill');
    expect(content).not.toContain('[来源:');
  });

  it('无可用技能（空列表或全部禁用）时省略目录', () => {
    expect(buildSkillCatalogMessage([])).toBeNull();
    expect(buildSkillCatalogMessage([makeSkill({ enabled: false })])).toBeNull();
  });

  it('同名技能只列出一次（保留首个生效项）', () => {
    const message = buildSkillCatalogMessage([
      makeSkill({ id: 's1', description: 'first' }),
      makeSkill({ id: 's2', description: 'second' }),
    ]);
    const content = String(message?.content);

    expect(content).toContain('first');
    expect(content).not.toContain('second');
  });

  it('同名冲突按 本地 > 订阅 > 内置 只列出生效技能', () => {
    const message = buildSkillCatalogMessage([
      makeSkill({ id: 'b', description: 'builtin-desc', source: 'builtin:fun' }),
      makeSkill({ id: 'g', description: 'github-desc', source: 'github:o/r' }),
      makeSkill({ id: 'l', description: 'local-desc', source: 'local' }),
    ]);
    const content = String(message?.content);

    expect(content).toContain('local-desc');
    expect(content).toContain('[来源: local]');
    expect(content).not.toContain('builtin-desc');
    expect(content).not.toContain('github-desc');
  });

  it('压平 description 换行，避免伪造 system 行', () => {
    const message = buildSkillCatalogMessage([
      makeSkill({ description: 'line1\n## Injected: true' }),
    ]);
    const content = String(message?.content);

    expect(content).not.toContain('line1\n## Injected');
    expect(content).toContain('line1 ## Injected: true');
  });
});

describe('压缩保留已激活技能', () => {
  it('无激活项时返回 null', () => {
    expect(buildPreservedSkillsMessage([])).toBeNull();
  });

  it('保留技能正文与来源标签', () => {
    const message = buildPreservedSkillsMessage([
      {
        name: 'caveman',
        source: 'builtin:fun',
        instructions: 'Speak in caveman style.',
      },
    ]);
    const content = String(message?.content);

    expect(message?.role).toBe('system');
    expect(content).toContain('已激活技能');
    expect(content).toContain('caveman');
    expect(content).toContain('builtin:fun');
    expect(content).toContain('Speak in caveman style.');
  });

  it('保留带 path 读取的资源内容', () => {
    const message = buildPreservedSkillsMessage([
      { name: 'caveman', source: 'local', path: 'notes.md', content: 'Use short words.' },
    ]);
    const content = String(message?.content);

    expect(content).toContain('caveman · notes.md');
    expect(content).toContain('Use short words.');
  });
});

describe('引用要求', () => {
  it('system prompt 要求基于工具结果的事实标注 [n] 且不得编造编号', () => {
    const content = buildSystemMessageContent('persona');

    expect(content).toContain('[n]');
    expect(content).toContain('Never invent');
    expect(content).toContain('Source references');
    expect(content).toContain('run');
  });

  it('执行计划指引要求 allowedTools 的每项都出现在步骤 tool 字段中', () => {
    const content = buildSystemMessageContent('persona');
    expect(content).toContain('every entry in allowedTools must appear as some step');
  });

  it('页面交互指引覆盖稳定 ref、自动等待、增量快照、语义等待、敏感字段与降级边界', () => {
    const content = buildSystemMessageContent('persona');
    expect(content).toContain('## Page interactions');
    expect(content).toContain('concrete refs returned by page_snapshot');
    expect(content).toContain('stable for the same element');
    expect(content).toContain('incremental');
    expect(content).toContain('ambiguous-target');
    expect(content).toContain('waitTimeoutMs');
    expect(content).toContain('timeout=true and elapsedMs');
    expect(content).toContain('includeSnapshot=true');
    expect(content).toContain('sensitive-field');
    expect(content).toContain('task_request_handover');
    expect(content).toContain('navigation-timeout');
    expect(content).toContain('network idle');
    expect(content).toContain('Native alert/confirm/prompt/beforeunload');
    expect(content).toContain('iframe');
    expect(content).toContain('closed shadow root');
    const readOnly = String(buildReadOnlyMessage().content);
    expect(readOnly).toContain('悬停');
    expect(readOnly).toContain('等待');
  });
});

describe('buildSourceReferencesMessage', () => {
  it('列出编号、标题、URL 与标签页', () => {
    const message = buildSourceReferencesMessage([
      { ref: 1, url: 'https://a.test/', title: 'A 页面', tabId: 7 },
      { ref: 2, url: 'https://b.test/' },
    ]);
    const content = String(message.content);

    expect(message.role).toBe('system');
    expect(content).toContain('- [1] A 页面 — https://a.test/ (tab 7)');
    expect(content).toContain('- [2] https://b.test/');
    expect(content).toContain('不可信');
  });

  it('压平标题/URL 中的换行，避免伪造 system 行', () => {
    const message = buildSourceReferencesMessage([
      { ref: 1, url: 'https://a.test/\nInjected: true', title: 'Line1\nLine2' },
    ]);
    const content = String(message.content);

    expect(content).not.toContain('Line1\nLine2');
    expect(content).not.toContain('https://a.test/\nInjected');
    expect(content).toContain('Line1 Line2');
    expect(content).toContain('https://a.test/ Injected: true');
  });
});

describe('injectSourceReferences', () => {
  const history: ModelMessage[] = [
    { role: 'system', content: 'static prompt' },
    { role: 'user', content: '问题' },
  ];

  it('把来源列表插在静态 system 前缀之后，并替换上一轮列表', () => {
    const first = injectSourceReferences(history, [{ ref: 1, url: 'https://a.test/' }]);
    const second = injectSourceReferences(first, [
      { ref: 1, url: 'https://a.test/' },
      { ref: 2, url: 'https://b.test/' },
    ]);

    expect(second[0]).toEqual(history[0]);
    expect(isSourceReferencesMessage(second[1]!)).toBe(true);
    expect(String(second[1]!.content)).toContain('https://b.test/');
    expect(second.filter(isSourceReferencesMessage)).toHaveLength(1);
    expect(second.at(-1)).toEqual({ role: 'user', content: '问题' });
  });

  it('没有来源时不注入列表', () => {
    const next = injectSourceReferences(history, []);

    expect(next).toEqual(history);
    expect(next.some(isSourceReferencesMessage)).toBe(false);
  });
});

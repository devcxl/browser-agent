import { describe, it, expect } from 'vitest';
import type { ModelMessage } from 'ai';
import {
  buildPageTargetMessage,
  buildReadOnlyMessage,
  buildSelectedTabsMessage,
  buildSourceReferencesMessage,
  buildSystemMessageContent,
  injectSourceReferences,
  isSourceReferencesMessage,
} from '../system-message';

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

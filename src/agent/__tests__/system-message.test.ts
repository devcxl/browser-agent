import { describe, it, expect } from 'vitest';
import { buildSelectedTabsMessage } from '../system-message';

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

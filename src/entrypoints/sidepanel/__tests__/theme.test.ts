import { afterEach, describe, expect, it } from 'vitest';
import { applyTheme } from '../theme';

afterEach(() => {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

describe('applyTheme 聊天列宽 CSS 变量', () => {
  it('写入 --chat-column-width 并按 920–1400 clamp', () => {
    applyTheme('dark', '#2563eb', 1200);
    expect(document.documentElement.style.getPropertyValue('--chat-column-width')).toBe('1200px');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    applyTheme('light', '#2563eb', 5000);
    expect(document.documentElement.style.getPropertyValue('--chat-column-width')).toBe('1400px');

    applyTheme('system', '#2563eb', 300);
    expect(document.documentElement.style.getPropertyValue('--chat-column-width')).toBe('920px');
  });

  it('缺省列宽回退 920', () => {
    applyTheme('system', '#2563eb');
    expect(document.documentElement.style.getPropertyValue('--chat-column-width')).toBe('920px');
  });
});

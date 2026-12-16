import { describe, expect, it } from 'vitest';
import { checkPageKey } from '../page-key-rules';

describe('page-key-rules', () => {
  it('归一化常用键名与空格', () => {
    expect(checkPageKey('enter', [])).toMatchObject({ ok: true, key: 'Enter', escalated: true });
    expect(checkPageKey('Space', [])).toMatchObject({ ok: true, key: ' ', escalated: false });
    expect(checkPageKey('a', ['Shift', 'Control'])).toMatchObject({
      ok: true,
      key: 'a',
      modifiers: ['Shift', 'Control'],
    });
  });

  it('拒绝非法键、非法修饰键与保留组合（含 Alt+Tab/Escape/Space、Meta+Q、Ctrl+L）', () => {
    expect(checkPageKey('', [])).toMatchObject({ ok: false, reason: 'invalid-key' });
    expect(checkPageKey('NotAKey', [])).toMatchObject({ ok: false, reason: 'invalid-key' });
    expect(checkPageKey('a', 'bad')).toMatchObject({ ok: false, reason: 'invalid-modifier' });
    expect(checkPageKey('a', ['Hyper'])).toMatchObject({ ok: false, reason: 'invalid-modifier' });
    for (const [key, modifiers] of [
      ['l', ['Control']],
      ['t', ['Meta']],
      ['q', ['Meta']],
      ['ArrowLeft', ['Alt']],
      ['ArrowRight', ['Alt']],
      ['Tab', ['Alt']],
      ['Escape', ['Alt']],
      ['Space', ['Alt']],
    ] as const) {
      expect(checkPageKey(key, [...modifiers])).toMatchObject({
        ok: false,
        reason: 'reserved-shortcut',
      });
    }
  });
});

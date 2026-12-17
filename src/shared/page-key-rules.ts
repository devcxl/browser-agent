/** page_press_key 的页面级按键/修饰键规则与提交类风险升级判定。 */

export const PAGE_KEY_MODIFIERS = ['Alt', 'Control', 'Meta', 'Shift'] as const;
export type PageKeyModifier = (typeof PAGE_KEY_MODIFIERS)[number];

const NAMED_KEYS: Record<string, string> = {
  enter: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  backspace: 'Backspace',
  delete: 'Delete',
  space: ' ',
  spacebar: ' ',
  home: 'Home',
  end: 'End',
};

export type PageKeyCheck =
  | { ok: true; key: string; modifiers: PageKeyModifier[]; escalated: boolean }
  | {
      ok: false;
      reason: 'invalid-key' | 'invalid-modifier' | 'reserved-shortcut';
      message: string;
    };

export function checkPageKey(keyInput: unknown, modifiersInput: unknown): PageKeyCheck {
  if (typeof keyInput !== 'string' || keyInput.length === 0) {
    return { ok: false, reason: 'invalid-key', message: 'key 必须是非空字符串' };
  }
  let key = keyInput;
  if (key.length > 1) {
    const named = NAMED_KEYS[key.toLowerCase()];
    if (!named) {
      return {
        ok: false,
        reason: 'invalid-key',
        message: 'key 必须是 Enter/Tab/Escape/方向键/Backspace/Delete/Space/Home/End 或单个字符',
      };
    }
    key = named;
  }
  const rawModifiers = modifiersInput ?? [];
  if (!Array.isArray(rawModifiers)) {
    return { ok: false, reason: 'invalid-modifier', message: 'modifiers 必须是数组' };
  }
  const modifiers: PageKeyModifier[] = [];
  for (const item of rawModifiers) {
    if (typeof item !== 'string' || !(PAGE_KEY_MODIFIERS as readonly string[]).includes(item)) {
      return {
        ok: false,
        reason: 'invalid-modifier',
        message: `不支持的修饰键；可用: ${PAGE_KEY_MODIFIERS.join(', ')}`,
      };
    }
    if (!modifiers.includes(item as PageKeyModifier)) modifiers.push(item as PageKeyModifier);
  }

  const hasPrimaryModifier = modifiers.includes('Control') || modifiers.includes('Meta');
  const lowerKey = key.toLowerCase();
  if (hasPrimaryModifier && !['a', 'c', 'v', 'x', 'z', 'y'].includes(lowerKey)) {
    return {
      ok: false,
      reason: 'reserved-shortcut',
      message: `组合键 ${modifiers.join('+')}+${key} 属于浏览器保留或高风险快捷键，已拒绝`,
    };
  }
  if (
    modifiers.includes('Alt') &&
    (key === 'ArrowLeft' ||
      key === 'ArrowRight' ||
      key === 'Tab' ||
      key === 'Escape' ||
      key === ' ')
  ) {
    return {
      ok: false,
      reason: 'reserved-shortcut',
      message: `组合键 ${modifiers.join('+')}+${key} 属于浏览器/系统保留快捷键，已拒绝`,
    };
  }

  const escalated = key === 'Enter';
  return { ok: true, key, modifiers, escalated };
}

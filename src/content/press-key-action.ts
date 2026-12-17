import { describeElement, getVisibilityIssue } from './click-safety';
import { resolveRefOrFailure, validateElementInteraction } from './interaction-utils';
import { isSensitiveField } from './sensitive-fields';
import { checkInteractionBoundary } from './interaction-boundaries';
import { checkPageKey } from '@/shared/page-key-rules';

export interface PressKeyResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
  data?: {
    ref: string;
    element: string;
    key: string;
    modifiers: string[];
    escalated: boolean;
  };
}

function isFocusable(el: Element): boolean {
  if (!(el instanceof HTMLElement) || typeof el.focus !== 'function') return false;
  const tag = el.tagName.toLowerCase();
  if (['input', 'textarea', 'select', 'button', 'a'].includes(tag)) return true;
  if (el.isContentEditable) return true;
  if (
    el.getAttribute('contenteditable') !== null &&
    el.getAttribute('contenteditable') !== 'false'
  ) {
    return true;
  }
  return el.tabIndex >= 0;
}

export function pressKeyOnElement(params: Record<string, unknown>): PressKeyResult {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (!ref) {
    return {
      success: false,
      error: 'page_press_key 需要 page_snapshot 返回的 ref',
      reason: 'invalid-ref',
    };
  }
  const keyCheck = checkPageKey(params.key, params.modifiers);
  if (!keyCheck.ok) {
    return { success: false, error: keyCheck.message, reason: keyCheck.reason };
  }

  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) return { success: false, error: resolved.error, reason: resolved.reason };
  const el = resolved.element;

  if (isSensitiveField(el)) {
    return {
      success: false,
      error: '目标是密码/验证码/支付等敏感字段，已拒绝键盘操作；请调用任务接管请求或由用户手动操作',
      reason: 'sensitive-field',
      ref: resolved.ref,
    };
  }
  const boundary = checkInteractionBoundary(el, {
    action: 'pressKey',
    ref: resolved.ref,
    submitLikeKey: keyCheck.key === 'Enter',
  });
  if (boundary) return boundary;
  if (!isFocusable(el)) {
    return {
      success: false,
      error: `${describeElement(el)} 不可聚焦，无法发送键盘事件`,
      reason: 'not-focusable',
      ref: resolved.ref,
    };
  }
  const visibility = getVisibilityIssue(el);
  if (visibility) {
    return {
      success: false,
      error: `元素不可见（${visibility}），未发送键盘事件`,
      reason: 'hidden',
      ref: resolved.ref,
    };
  }
  const safety = validateElementInteraction(el, resolved.ref);
  if (!safety.ok) {
    return {
      success: false,
      error: safety.error.replace('未执行操作', '未发送键盘事件'),
      reason: safety.reason,
      ref: resolved.ref,
    };
  }

  const focusTarget = el as HTMLElement;
  try {
    focusTarget.focus({ preventScroll: true });
  } catch {
    return {
      success: false,
      error: `${describeElement(el)} 聚焦失败，无法发送键盘事件`,
      reason: 'not-focusable',
      ref: resolved.ref,
    };
  }
  const active =
    el.getRootNode() instanceof ShadowRoot
      ? (el.getRootNode() as ShadowRoot).activeElement
      : document.activeElement;
  if (active !== el) {
    return {
      success: false,
      error: `${describeElement(el)} 未能获得焦点，无法发送键盘事件`,
      reason: 'not-focusable',
      ref: resolved.ref,
    } as PressKeyResult;
  }

  const mods = keyCheck.modifiers;
  const eventInit: KeyboardEventInit = {
    key: keyCheck.key,
    code:
      keyCheck.key.length === 1 && keyCheck.key !== ' '
        ? `Key${keyCheck.key.toUpperCase()}`
        : keyCheck.key === ' '
          ? 'Space'
          : keyCheck.key,
    bubbles: true,
    cancelable: true,
    composed: true,
    ctrlKey: mods.includes('Control'),
    metaKey: mods.includes('Meta'),
    shiftKey: mods.includes('Shift'),
    altKey: mods.includes('Alt'),
  };
  el.dispatchEvent(new KeyboardEvent('keydown', eventInit));
  if (keyCheck.key === 'Enter' || keyCheck.key.length === 1) {
    el.dispatchEvent(new KeyboardEvent('keypress', eventInit));
  }
  el.dispatchEvent(new KeyboardEvent('keyup', eventInit));

  return {
    success: true,
    ref: resolved.ref,
    data: {
      ref: resolved.ref,
      element: describeElement(el),
      key: keyCheck.key,
      modifiers: mods,
      escalated: keyCheck.escalated,
    },
  };
}

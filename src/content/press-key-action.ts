import { describeElement } from './click-safety';
import { resolveRefOrFailure } from './interaction-utils';
import { isSensitiveField } from './sensitive-fields';
import { checkInteractionBoundary } from './interaction-boundaries';
import { waitForActionable } from './actionability';
import { checkPageKey } from '@/shared/page-key-rules';

export interface PressKeyResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
  timeout?: boolean;
  elapsedMs?: number;
  data?: {
    ref: string;
    element: string;
    key: string;
    modifiers: string[];
    escalated: boolean;
  };
}

function validatePressTarget(
  el: Element,
  ref: string,
  submitLikeKey: boolean,
): PressKeyResult | null {
  if (isSensitiveField(el)) {
    return {
      success: false,
      error: '目标是密码/验证码/支付等敏感字段，已拒绝键盘操作；请调用任务接管请求或由用户手动操作',
      reason: 'sensitive-field',
      ref,
    };
  }
  const boundary = checkInteractionBoundary(el, {
    action: 'pressKey',
    ref,
    submitLikeKey,
  });
  if (boundary) return boundary;
  return null;
}

export async function pressKeyOnElement(params: Record<string, unknown>): Promise<PressKeyResult> {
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
  const submitLikeKey = keyCheck.key === 'Enter';

  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) return { success: false, error: resolved.error, reason: resolved.reason };

  const initialFailure = validatePressTarget(resolved.element, resolved.ref, submitLikeKey);
  if (initialFailure) return initialFailure;

  const waited = await waitForActionable({
    action: 'pressKey',
    ref: resolved.ref,
    waitTimeoutMs: params.waitTimeoutMs,
    expectedIdentity: resolved.identity,
  });
  if (!waited.ok) {
    return {
      success: false,
      error: waited.error.replace('未执行操作', '未发送键盘事件'),
      reason: waited.reason,
      ref: waited.ref ?? resolved.ref,
      ...(waited.timeout ? { timeout: true } : {}),
      ...(waited.elapsedMs !== undefined ? { elapsedMs: waited.elapsedMs } : {}),
    };
  }

  const final = resolveRefOrFailure(resolved.ref, resolved.identity);
  if (!final.ok) {
    return { success: false, error: final.error, reason: final.reason };
  }
  const finalFailure = validatePressTarget(final.element, final.ref, submitLikeKey);
  if (finalFailure) return finalFailure;

  const el = final.element;
  const focusTarget = el as HTMLElement;
  try {
    focusTarget.focus({ preventScroll: true });
  } catch {
    return {
      success: false,
      error: `${describeElement(el)} 聚焦失败，无法发送键盘事件`,
      reason: 'not-focusable',
      ref: final.ref,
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
      ref: final.ref,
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
    ref: final.ref,
    data: {
      ref: final.ref,
      element: describeElement(el),
      key: keyCheck.key,
      modifiers: mods,
      escalated: keyCheck.escalated,
    },
  };
}

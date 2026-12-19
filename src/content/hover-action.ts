import { elementCenter, resolveRefOrFailure } from './interaction-utils';
import { describeElement } from './click-safety';
import { checkInteractionBoundary } from './interaction-boundaries';
import { isSensitiveField } from './sensitive-fields';
import { waitForActionable } from './actionability';

export interface HoverResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
  timeout?: boolean;
  elapsedMs?: number;
  data?: { ref: string; element: string };
}

export async function hoverElement(params: Record<string, unknown>): Promise<HoverResult> {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (!ref) {
    return {
      success: false,
      error: 'page_hover 需要 page_snapshot 返回的 ref',
      reason: 'invalid-ref',
    };
  }
  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) return { success: false, error: resolved.error, reason: resolved.reason };

  const validateHoverTarget = (element: Element, targetRef: string): HoverResult | null => {
    if (isSensitiveField(element)) {
      return {
        success: false,
        error: '目标是密码/验证码/支付等敏感字段，已拒绝悬停；请调用任务接管请求或由用户手动操作',
        reason: 'sensitive-field',
        ref: targetRef,
      };
    }
    const boundary = checkInteractionBoundary(element, { action: 'hover', ref: targetRef });
    return boundary ? { ...boundary, ref: targetRef } : null;
  };
  const initialFailure = validateHoverTarget(resolved.element, resolved.ref);
  if (initialFailure) return initialFailure;

  const waited = await waitForActionable({
    action: 'hover',
    ref: resolved.ref,
    waitTimeoutMs: params.waitTimeoutMs,
    expectedIdentity: resolved.identity,
  });
  if (!waited.ok) {
    return {
      success: false,
      error: waited.error.replace('未执行操作', '未执行悬停'),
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
  const finalFailure = validateHoverTarget(final.element, final.ref);
  if (finalFailure) return finalFailure;

  const el = final.element;
  const { clientX, clientY } = elementCenter(el);
  const base = {
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY,
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: 64,
  } as MouseEventInit;
  if (typeof PointerEvent === 'function') {
    el.dispatchEvent(
      new PointerEvent('pointerover', {
        ...base,
        pointerId: 64,
        pointerType: 'mouse',
        isPrimary: true,
      }),
    );
    el.dispatchEvent(
      new PointerEvent('pointerenter', {
        ...base,
        bubbles: false,
        pointerId: 64,
        pointerType: 'mouse',
        isPrimary: true,
      }),
    );
    el.dispatchEvent(
      new PointerEvent('pointermove', {
        ...base,
        pointerId: 64,
        pointerType: 'mouse',
        isPrimary: true,
      }),
    );
  }
  el.dispatchEvent(new MouseEvent('mouseover', base));
  el.dispatchEvent(new MouseEvent('mouseenter', { ...base, bubbles: false }));
  el.dispatchEvent(new MouseEvent('mousemove', base));
  return {
    success: true,
    ref: final.ref,
    data: { ref: final.ref, element: describeElement(final.element) },
  };
}

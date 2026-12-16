import { describeElement, getVisibilityIssue } from './click-safety';
import { elementCenter, resolveRefOrFailure, scrollElementIntoView } from './interaction-utils';

export interface HoverResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
  data?: { ref: string; element: string };
}

export function hoverElement(params: Record<string, unknown>): HoverResult {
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
  const el = resolved.element;
  scrollElementIntoView(el);
  const visibility = getVisibilityIssue(el);
  if (visibility) {
    return {
      success: false,
      error: `元素不可见（${visibility}），未执行悬停`,
      reason: 'hidden',
      ref: resolved.ref,
    };
  }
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
    ref: resolved.ref,
    data: { ref: resolved.ref, element: describeElement(el) },
  };
}

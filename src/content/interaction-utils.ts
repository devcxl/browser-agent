import {
  resolveSnapshotRef,
  type SnapshotElementIdentity,
  type SnapshotRefFailureReason,
} from './element-snapshot';
import {
  checkOcclusion,
  describeElement,
  getClickBlock,
  getVisibilityIssue,
  type ClickBlockReason,
} from './click-safety';

export type ElementActionFailureReason = SnapshotRefFailureReason | ClickBlockReason;

export interface ElementActionFailure {
  success: false;
  error: string;
  reason: ElementActionFailureReason;
  ref?: string;
}

export function scrollElementIntoView(el: Element): void {
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
  }
}

/** 可点击/可交互前检查：禁用、可见性、pointer-events、scrollIntoView 后遮挡 */
export function validateElementInteraction(
  el: Element,
  ref?: string,
): { ok: true } | ({ ok: false } & ElementActionFailure) {
  const block = getClickBlock(el);
  if (block) {
    return {
      success: false,
      ok: false,
      error: block.message,
      reason: block.reason,
      ...(ref ? { ref } : {}),
    };
  }
  scrollElementIntoView(el);
  const visibilityIssue = getVisibilityIssue(el);
  if (visibilityIssue) {
    return {
      success: false,
      ok: false,
      error: `元素不可见（${visibilityIssue}），未执行操作`,
      reason: 'hidden',
      ...(ref ? { ref } : {}),
    };
  }
  const occlusion = checkOcclusion(el, el.getBoundingClientRect());
  if (occlusion.status === 'occluded') {
    const occluder = occlusion.occluder
      ? `被 ${describeElement(occlusion.occluder)} 遮挡`
      : '目标位置没有命中任何元素（可能被遮挡或不在视口内）';
    return {
      success: false,
      ok: false,
      error: `${occluder}，未执行操作`,
      reason: 'occluded',
      ...(ref ? { ref } : {}),
    };
  }
  return { ok: true };
}

export function resolveRefOrFailure(
  ref: string,
  expectedIdentity?: SnapshotElementIdentity,
):
  | { ok: true; ref: string; element: Element; identity: SnapshotElementIdentity }
  | ({ ok: false } & ElementActionFailure) {
  const resolved = resolveSnapshotRef(ref, expectedIdentity);
  if (!resolved.ok) {
    return { success: false, ok: false, error: resolved.message, reason: resolved.reason };
  }
  return {
    ok: true,
    ref: resolved.ref,
    element: resolved.element,
    identity: resolved.identity,
  };
}

export function elementCenter(el: Element): { clientX: number; clientY: number } {
  const rect = el.getBoundingClientRect();
  return {
    clientX: Math.round(rect.left + rect.width / 2),
    clientY: Math.round(rect.top + rect.height / 2),
  };
}

/** 升级后的点击合成分发：pointer + mouse + focus + 元素中心坐标 */
export function dispatchSyntheticClick(el: Element): void {
  const { clientX, clientY } = elementCenter(el);
  const base = {
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY,
  };
  const pointer = (type: string, buttons: number, extra: Record<string, unknown> = {}) =>
    typeof PointerEvent === 'function'
      ? new PointerEvent(type, {
          ...base,
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          ...extra,
        })
      : new MouseEvent(type, {
          ...base,
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons,
          ...extra,
        });
  const mouse = (type: string, buttons: number, extra: Record<string, unknown> = {}) =>
    new MouseEvent(type, {
      ...base,
      bubbles: true,
      cancelable: true,
      composed: true,
      button: 0,
      buttons,
      ...extra,
    });

  el.dispatchEvent(pointer('pointerover', 0));
  el.dispatchEvent(mouse('mouseover', 0));
  el.dispatchEvent(pointer('pointerenter', 0, { bubbles: false }));
  el.dispatchEvent(mouse('mouseenter', 0, { bubbles: false }));
  el.dispatchEvent(pointer('pointermove', 0));
  el.dispatchEvent(mouse('mousemove', 0));
  el.dispatchEvent(pointer('pointerdown', 1));
  el.dispatchEvent(mouse('mousedown', 1));
  if (el instanceof HTMLElement && typeof el.focus === 'function') {
    try {
      el.focus({ preventScroll: true });
    } catch {
      // 不可聚焦元素忽略
    }
  }
  el.dispatchEvent(pointer('pointerup', 0));
  el.dispatchEvent(mouse('mouseup', 0));
  el.dispatchEvent(mouse('click', 0, { detail: 1 }));
}

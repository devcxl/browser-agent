/**
 * 页面动作可操作性等待。
 *
 * 在敏感字段/高级交互边界等硬拒绝之后、真正派发动作之前，于限定时间内等待目标
 * 达到可操作状态：ref 连接/身份/导航有效、未禁用、非 inert、可见、位置连续两帧
 * 稳定、pointer-events 可接收且中心点未被遮挡。超时返回最后一次阻塞原因并标明
 * `timeout/elapsedMs`，绝不把临时不可操作当作成功，也不改用同名替代元素。
 */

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
import { scrollElementIntoView } from './interaction-utils';

export type ActionKind = 'click' | 'type' | 'select' | 'hover' | 'pressKey';

export type ActionabilityBlockReason =
  ClickBlockReason | 'unstable' | 'not-editable' | 'not-focusable';

export type ActionabilityFailureReason = SnapshotRefFailureReason | ActionabilityBlockReason;

export interface ActionabilityFailure {
  ok: false;
  success: false;
  reason: ActionabilityFailureReason;
  error: string;
  ref?: string;
  timeout?: boolean;
  elapsedMs?: number;
}

export type ActionabilityResult =
  { ok: true; element: Element; ref?: string; elapsedMs: number } | ActionabilityFailure;

export const DEFAULT_ACTION_WAIT_TIMEOUT_MS = 2000;
export const MIN_ACTION_WAIT_TIMEOUT_MS = 20;
export const MAX_ACTION_WAIT_TIMEOUT_MS = 5000;

const POSITION_TOLERANCE_PX = 0.5;
const FALLBACK_TICK_MS = 16;
const FRAME_FALLBACK_TIMEOUT_MS = 50;

/** 归一化动作等待上限：默认 2000ms，单次可覆盖，范围 20–5000ms。 */
export function resolveActionWaitTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_ACTION_WAIT_TIMEOUT_MS;
  }
  return Math.min(Math.max(value, MIN_ACTION_WAIT_TIMEOUT_MS), MAX_ACTION_WAIT_TIMEOUT_MS);
}

function waitForNextTick(): Promise<void> {
  return new Promise((resolve) => {
    let rafId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      if (timerId !== null) clearTimeout(timerId);
      resolve();
    };
    if (typeof requestAnimationFrame === 'function' && !document.hidden) {
      rafId = requestAnimationFrame(finish);
      // 后台/帧节流兜底：即使 rAF 不触发也会继续等待循环并最终超时。
      timerId = setTimeout(finish, FRAME_FALLBACK_TIMEOUT_MS);
    } else {
      timerId = setTimeout(finish, FALLBACK_TICK_MS);
    }
  });
}

function rectsStable(a: DOMRect, b: DOMRect): boolean {
  return (
    Math.abs(a.left - b.left) <= POSITION_TOLERANCE_PX &&
    Math.abs(a.top - b.top) <= POSITION_TOLERANCE_PX &&
    Math.abs(a.width - b.width) <= POSITION_TOLERANCE_PX &&
    Math.abs(a.height - b.height) <= POSITION_TOLERANCE_PX
  );
}

export function isReadOnlyEditable(el: Element): boolean {
  if (el.getAttribute('aria-readonly') === 'true') return true;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    return Boolean((el as HTMLInputElement | HTMLTextAreaElement).readOnly);
  }
  return false;
}

export function isElementFocusable(el: Element): boolean {
  if (!(el instanceof HTMLElement) || typeof el.focus !== 'function') return false;
  const tag = el.tagName.toLowerCase();
  if (['input', 'textarea', 'select', 'button', 'a'].includes(tag)) return true;
  if (el.isContentEditable) return true;
  const contentEditable = el.getAttribute('contenteditable');
  if (contentEditable !== null && contentEditable !== 'false') return true;
  return el.tabIndex >= 0;
}

type CheckResult =
  | { ok: true; rect: DOMRect }
  | {
      ok: false;
      reason: Exclude<ActionabilityBlockReason, 'unstable'>;
      error: string;
    };

function checkActionableState(el: Element, action: ActionKind): CheckResult {
  const block = getClickBlock(el);
  if (block) {
    return { ok: false, reason: block.reason, error: block.message };
  }

  if (action === 'type' && isReadOnlyEditable(el)) {
    return {
      ok: false,
      reason: 'not-editable',
      error: `${describeElement(el)} 是只读控件，未执行操作`,
    };
  }
  if (action === 'pressKey' && !isElementFocusable(el)) {
    return {
      ok: false,
      reason: 'not-focusable',
      error: `${describeElement(el)} 不可聚焦，未执行操作`,
    };
  }

  scrollElementIntoView(el);
  const visibilityIssue = getVisibilityIssue(el);
  if (visibilityIssue) {
    return {
      ok: false,
      reason: 'hidden',
      error: `元素不可见（${visibilityIssue}），未执行操作`,
    };
  }

  const rect = el.getBoundingClientRect();
  const occlusion = checkOcclusion(el, rect);
  if (occlusion.status === 'occluded') {
    const occluder = occlusion.occluder
      ? `被 ${describeElement(occlusion.occluder)} 遮挡`
      : '目标位置没有命中任何元素（可能被遮挡或不在视口内）';
    return { ok: false, reason: 'occluded', error: `${occluder}，未执行操作` };
  }

  return { ok: true, rect };
}

export interface WaitForActionableOptions {
  action: ActionKind;
  /** 快照 ref；等待每轮重新解析并校验连接/身份/导航。 */
  ref?: string;
  /** 遗留定位路径已经解析好的固定元素；不在等待中切换目标。 */
  element?: Element;
  waitTimeoutMs?: unknown;
  /** 动作开始时冻结的 ref 身份基线；并发新快照不得覆盖它。 */
  expectedIdentity?: SnapshotElementIdentity;
}

export async function waitForActionable(
  options: WaitForActionableOptions,
): Promise<ActionabilityResult> {
  const timeoutMs = resolveActionWaitTimeoutMs(options.waitTimeoutMs);
  const normalizedRef = typeof options.ref === 'string' ? options.ref.trim() : '';
  const startedAt = Date.now();

  if (!normalizedRef && !options.element) {
    return {
      ok: false,
      success: false,
      reason: 'invalid-ref',
      error: '缺少可操作目标 ref',
    };
  }

  const resolveTarget = ():
    { ok: true; element: Element; ref?: string } | { ok: false; failure: ActionabilityFailure } => {
    if (normalizedRef) {
      const resolved = resolveSnapshotRef(normalizedRef, options.expectedIdentity);
      if (!resolved.ok) {
        return {
          ok: false,
          failure: {
            ok: false,
            success: false,
            reason: resolved.reason,
            error: resolved.message,
          },
        };
      }
      return { ok: true, element: resolved.element, ref: resolved.ref };
    }
    const element = options.element!;
    if (!element.isConnected || element.ownerDocument !== document) {
      return {
        ok: false,
        failure: {
          ok: false,
          success: false,
          reason: 'detached',
          error: '元素已从页面移除，未执行操作',
        },
      };
    }
    return { ok: true, element };
  };

  let lastBlock: { reason: ActionabilityBlockReason; error: string } = {
    reason: 'unstable',
    error: '元素位置仍在变化，尚未稳定，未执行操作',
  };
  let previousRect: DOMRect | null = null;
  let lastRef: string | undefined;

  // 目标可能持续不可操作，循环由 timeoutMs 兜底，不会无限等待。
  for (;;) {
    const resolved = resolveTarget();
    if (!resolved.ok) return resolved.failure;
    lastRef = resolved.ref;

    const check = checkActionableState(resolved.element, options.action);
    let stableSuccess = false;
    if (!check.ok) {
      lastBlock = { reason: check.reason, error: check.error };
      previousRect = null;
    } else if (previousRect && rectsStable(previousRect, check.rect)) {
      stableSuccess = true;
    } else {
      previousRect = check.rect;
      lastBlock = {
        reason: 'unstable',
        error: '元素位置仍在变化，尚未稳定，未执行操作',
      };
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= timeoutMs) {
      // 截止时间优先于成功判定：节流/长时间等待恢复后不得在超时后派发。
      return {
        ok: false,
        success: false,
        reason: lastBlock.reason,
        error: `${lastBlock.error}（等待 ${timeoutMs}ms 后仍无法操作）`,
        ...(lastRef ? { ref: lastRef } : {}),
        timeout: true,
        elapsedMs,
      };
    }
    if (stableSuccess) {
      return {
        ok: true,
        element: resolved.element,
        ...(resolved.ref ? { ref: resolved.ref } : {}),
        elapsedMs,
      };
    }
    await waitForNextTick();
  }
}

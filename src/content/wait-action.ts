import { getVisibilityIssue, isElementDisabled } from './click-safety';
import { resolveSnapshotRef } from './element-snapshot';

export type WaitCondition = 'appear' | 'disappear' | 'visible' | 'enabled' | 'stable';

export interface WaitResult {
  success: boolean;
  error?: string;
  reason?: string;
  data?: {
    condition: WaitCondition;
    elapsedMs: number;
  };
}

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 30000;
const POLL_INTERVAL_MS = 40;
const STABLE_QUIET_MS = 150;

function evaluateTarget(
  params: Record<string, unknown>,
  condition: Exclude<WaitCondition, 'stable'>,
): { met: boolean; failure?: WaitResult } {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  const selector = typeof params.selector === 'string' ? params.selector.trim() : '';
  let el: Element | null = null;
  if (ref) {
    const resolved = resolveSnapshotRef(ref);
    if (!resolved.ok) {
      if (resolved.reason === 'detached') {
        return { met: condition === 'disappear' };
      }
      return {
        met: false,
        failure: { success: false, error: resolved.message, reason: resolved.reason },
      };
    }
    el = resolved.element;
  } else if (selector) {
    el = document.querySelector(selector);
  }

  switch (condition) {
    case 'appear':
      return { met: el !== null };
    case 'disappear':
      return { met: el === null };
    case 'visible':
      return { met: el !== null && getVisibilityIssue(el) === null };
    case 'enabled':
      return {
        met:
          el !== null &&
          !isElementDisabled(el) &&
          getVisibilityIssue(el) === null &&
          window.getComputedStyle(el).pointerEvents !== 'none',
      };
  }
}

export function waitForCondition(params: Record<string, unknown>): Promise<WaitResult> {
  const rawCondition = typeof params.condition === 'string' ? params.condition : 'appear';
  const validConditions: WaitCondition[] = ['appear', 'disappear', 'visible', 'enabled', 'stable'];
  if (!validConditions.includes(rawCondition as WaitCondition)) {
    return Promise.resolve({
      success: false,
      error: `不支持的等待条件: ${rawCondition}`,
      reason: 'invalid-argument',
    });
  }
  const condition = rawCondition as WaitCondition;
  if (
    condition !== 'stable' &&
    !(typeof params.ref === 'string' && params.ref.trim()) &&
    !(typeof params.selector === 'string' && params.selector.trim())
  ) {
    return Promise.resolve({
      success: false,
      error: `${condition} 条件需要提供 ref 或 selector`,
      reason: 'invalid-argument',
    });
  }
  const requestedTimeout =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)
      ? params.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.min(Math.max(requestedTimeout, 50), MAX_TIMEOUT_MS);
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let lastMutationAt = Date.now();
    let observer: MutationObserver | null = null;

    const finish = (result: WaitResult) => {
      if (settled) return;
      settled = true;
      window.clearInterval(timer);
      observer?.disconnect();
      resolve(result);
    };
    const elapsed = () => Date.now() - startedAt;
    const timeout = () =>
      finish({
        success: false,
        error: `等待超时：条件 ${condition} 在 ${timeoutMs}ms 内未满足`,
        reason: 'timeout',
        data: { condition, elapsedMs: elapsed() },
      });

    const check = () => {
      if (condition === 'stable') {
        if (document.readyState !== 'loading' && Date.now() - lastMutationAt >= STABLE_QUIET_MS) {
          finish({ success: true, data: { condition, elapsedMs: elapsed() } });
        }
        return;
      }
      const result = evaluateTarget(params, condition);
      if (result.failure) {
        finish(result.failure);
        return;
      }
      if (result.met) {
        finish({ success: true, data: { condition, elapsedMs: elapsed() } });
      }
    };

    if (condition === 'stable' && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        lastMutationAt = Date.now();
      });
      const root = document.documentElement ?? document.body;
      if (root) observer.observe(root, { childList: true, subtree: true });
    }

    const timer = window.setInterval(() => {
      if (Date.now() - startedAt >= timeoutMs) {
        timeout();
        return;
      }
      check();
    }, POLL_INTERVAL_MS);
    check();
    if (!settled && Date.now() - startedAt >= timeoutMs) timeout();
  });
}

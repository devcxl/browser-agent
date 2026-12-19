import type { SnapshotRefFailureReason } from './element-snapshot';
import { describeElement, type ClickBlockReason } from './click-safety';
import { dispatchSyntheticClick, resolveRefOrFailure } from './interaction-utils';
import { isSensitiveField } from './sensitive-fields';
import {
  checkInteractionBoundary,
  isRightClickRequest,
  isShadowPiercingSelector,
} from './interaction-boundaries';
import { waitForActionable, type ActionabilityFailure } from './actionability';

/** ref 失败原因：需要重新快照，或目标当前不可点击 */
export type ClickFailureReason =
  | SnapshotRefFailureReason
  | ClickBlockReason
  | 'unstable'
  | 'not-editable'
  | 'not-focusable'
  | 'sensitive-field'
  | 'not-found'
  | 'unsupported-interaction'
  | 'unsupported-control'
  | 'iframe-unsupported'
  | 'closed-shadow-root-unsupported'
  | 'native-dialog-required'
  | 'file-upload-requires-handover';

export interface SimulateClickResult {
  success: boolean;
  /** 成功时为目标元素标签；既有失败场景下承载“未找到元素”提示 */
  element?: string;
  error?: string;
  reason?: ClickFailureReason;
  ref?: string;
  /** 是否通过 selector/xpath/text 遗留兼容路径定位 */
  legacy?: boolean;
  /** 可操作性等待超时标记与耗时 */
  timeout?: boolean;
  elapsedMs?: number;
}

function mapWaitFailure(failure: ActionabilityFailure, legacy = false): SimulateClickResult {
  return {
    success: false,
    error: failure.error.replace('未执行操作', '未执行点击'),
    reason: failure.reason,
    ...(failure.ref ? { ref: failure.ref } : {}),
    ...(legacy ? { legacy: true } : {}),
    ...(failure.timeout ? { timeout: true } : {}),
    ...(failure.elapsedMs !== undefined ? { elapsedMs: failure.elapsedMs } : {}),
  };
}

async function clickByRef(ref: string, waitTimeoutMs: unknown): Promise<SimulateClickResult> {
  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) {
    return { success: false, error: resolved.error, reason: resolved.reason };
  }
  const validateClickSecurity = (
    element: Element,
    targetRef: string,
  ): SimulateClickResult | null => {
    if (isSensitiveField(element)) {
      return {
        success: false,
        error: '目标是密码/验证码/支付等敏感字段，已拒绝点击；请调用任务接管请求或由用户手动操作',
        reason: 'sensitive-field',
        ref: targetRef,
      };
    }
    const boundary = checkInteractionBoundary(element, {
      action: 'click',
      ref: targetRef,
    });
    return boundary ? { ...boundary, ref: targetRef } : null;
  };
  const initialFailure = validateClickSecurity(resolved.element, resolved.ref);
  if (initialFailure) return initialFailure;

  const waited = await waitForActionable({
    action: 'click',
    ref: resolved.ref,
    waitTimeoutMs,
    expectedIdentity: resolved.identity,
  });
  if (!waited.ok) return mapWaitFailure(waited);

  // 等待结束后再次解析并复验身份/边界，派发前同步完成，避免等待期间被替换。
  const final = resolveRefOrFailure(resolved.ref, resolved.identity);
  if (!final.ok) {
    return { success: false, error: final.error, reason: final.reason };
  }
  const finalFailure = validateClickSecurity(final.element, final.ref);
  if (finalFailure) return finalFailure;

  dispatchSyntheticClick(final.element);
  return { success: true, element: describeElement(final.element), ref: final.ref };
}

function findLegacyTarget(params: Record<string, unknown>): {
  element: Element | null;
  hint: string;
} {
  const selector = params.selector as string | undefined;
  const xpath = params.xpath as string | undefined;
  const text = params.text as string | undefined;

  if (selector) {
    try {
      return { element: document.querySelector(selector), hint: `选择器 "${selector}"` };
    } catch {
      return { element: null, hint: `选择器 "${selector}"` };
    }
  }
  if (xpath) {
    try {
      const result = document.evaluate(
        xpath,
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null,
      );
      return { element: result.singleNodeValue as Element | null, hint: `XPath "${xpath}"` };
    } catch {
      return { element: null, hint: `XPath "${xpath}"` };
    }
  }
  if (text) {
    const allElements = document.querySelectorAll(
      'button, a, input, [role="button"], [role="link"], span, li, label',
    );
    for (const elem of allElements) {
      if (elem.textContent?.trim() === text) {
        return { element: elem, hint: `文本 "${text}"` };
      }
    }
    return { element: null, hint: `文本 "${text}"` };
  }
  return { element: null, hint: '未提供 selector / xpath / text' };
}

function unsupportedLegacyQuery(
  params: Record<string, unknown>,
  hint: string,
): SimulateClickResult | null {
  const queryText = [
    typeof params.selector === 'string' ? params.selector : '',
    typeof params.xpath === 'string' ? params.xpath : '',
  ]
    .join(' ')
    .trim();
  if (isShadowPiercingSelector(queryText)) {
    return {
      success: false,
      error:
        'closed shadow root 无法通过 DOM API 访问，深穿透选择器不受支持。' +
        '请调用 task_request_handover 或让用户手动完成。',
      reason: 'closed-shadow-root-unsupported',
      legacy: true,
    };
  }
  if (/\b(iframe|frame)\b/i.test(queryText)) {
    return {
      success: false,
      error:
        `未找到元素: ${hint}（iframe/frame 内元素不在快照与点击范围，不支持自动操作）。` +
        '请调用 task_request_handover 或让用户手动完成。',
      reason: 'iframe-unsupported',
      legacy: true,
    };
  }
  return null;
}

export async function simulateClick(params: Record<string, unknown>): Promise<SimulateClickResult> {
  if (isRightClickRequest(params)) {
    return {
      success: false,
      error:
        'page_click 不支持右键/原生上下文菜单，请调用 task_request_handover 或让用户手动完成。',
      reason: 'unsupported-interaction',
    };
  }

  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (ref) return clickByRef(ref, params.waitTimeoutMs);

  const { element: el, hint } = findLegacyTarget(params);
  if (!el) {
    const unsupported = unsupportedLegacyQuery(params, hint);
    if (unsupported) return unsupported;
    return { success: false, element: `未找到元素: ${hint}`, legacy: true };
  }
  // 遗留 selector/xpath/text 路径补齐与 ref 一致的交互边界与动作前等待/安全检查
  const validateLegacySecurity = (): SimulateClickResult | null => {
    if (isSensitiveField(el)) {
      return {
        success: false,
        error: '目标是密码/验证码/支付等敏感字段，已拒绝点击；请调用任务接管请求或由用户手动操作',
        reason: 'sensitive-field',
        legacy: true,
      };
    }
    const boundary = checkInteractionBoundary(el, { action: 'click' });
    return boundary ? { ...boundary, legacy: true } : null;
  };
  const boundary = validateLegacySecurity();
  if (boundary) return boundary;

  const waited = await waitForActionable({
    action: 'click',
    element: el,
    waitTimeoutMs: params.waitTimeoutMs,
  });
  if (!waited.ok) return mapWaitFailure(waited, true);

  const finalBoundary = validateLegacySecurity();
  if (finalBoundary) return finalBoundary;

  dispatchSyntheticClick(el);
  return { success: true, element: describeElement(el), legacy: true };
}

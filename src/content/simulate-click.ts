import type { SnapshotRefFailureReason } from './element-snapshot';
import { describeElement } from './click-safety';
import {
  dispatchSyntheticClick,
  resolveRefOrFailure,
  validateElementInteraction,
} from './interaction-utils';
import {
  checkInteractionBoundary,
  isRightClickRequest,
  isShadowPiercingSelector,
} from './interaction-boundaries';

/** ref 失败原因：需要重新快照，或目标当前不可点击 */
export type ClickFailureReason =
  | SnapshotRefFailureReason
  | 'disabled'
  | 'hidden'
  | 'pointer-events'
  | 'occluded'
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
}

function clickByRef(ref: string): SimulateClickResult {
  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) {
    return { success: false, error: resolved.error, reason: resolved.reason };
  }
  const boundary = checkInteractionBoundary(resolved.element, {
    action: 'click',
    ref: resolved.ref,
  });
  if (boundary) return boundary;
  const check = validateElementInteraction(resolved.element, resolved.ref);
  if (!check.ok) {
    return {
      success: false,
      error: check.error.replace('未执行操作', '未执行点击'),
      reason: check.reason,
      ref: resolved.ref,
    };
  }
  dispatchSyntheticClick(resolved.element);
  return { success: true, element: describeElement(resolved.element), ref: resolved.ref };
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

export function simulateClick(params: Record<string, unknown>): SimulateClickResult {
  if (isRightClickRequest(params)) {
    return {
      success: false,
      error:
        'page_click 不支持右键/原生上下文菜单，请调用 task_request_handover 或让用户手动完成。',
      reason: 'unsupported-interaction',
    };
  }

  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (ref) return clickByRef(ref);

  const { element: el, hint } = findLegacyTarget(params);
  if (!el) {
    const unsupported = unsupportedLegacyQuery(params, hint);
    if (unsupported) return unsupported;
    return { success: false, element: `未找到元素: ${hint}`, legacy: true };
  }
  // 遗留 selector/xpath/text 路径补齐与 ref 一致的交互边界与可交互前安全检查
  const boundary = checkInteractionBoundary(el, { action: 'click' });
  if (boundary) return { ...boundary, legacy: true };
  const check = validateElementInteraction(el);
  if (!check.ok) {
    return {
      success: false,
      error: check.error.replace('未执行操作', '未执行点击'),
      reason: check.reason,
      legacy: true,
    };
  }
  dispatchSyntheticClick(el);
  return { success: true, element: describeElement(el), legacy: true };
}

/**
 * 页面点击：供 page_click 通过 content.execute 调用。
 *
 * 定位优先级：ref > selector > xpath > text。
 * - ref 来自 `page_snapshot`，点击前做禁用、可见性、pointer-events 与遮挡检查；
 * - selector / xpath / text 保持既有行为（不附加快照安全检查）。
 */

import { resolveSnapshotRef, type SnapshotRefFailureReason } from './element-snapshot';
import {
  checkOcclusion,
  describeElement,
  getClickBlock,
  getVisibilityIssue,
  type ClickBlockReason,
} from './click-safety';

/** ref 失败原因：需要重新快照，或目标当前不可点击 */
export type ClickFailureReason = SnapshotRefFailureReason | ClickBlockReason;

export interface SimulateClickResult {
  success: boolean;
  /** 成功时为目标元素标签；既有失败场景下承载“未找到元素”提示 */
  element?: string;
  /** ref 点击失败时的具体原因 */
  error?: string;
  /** 结构化失败原因，便于模型判断是否需要重新快照 */
  reason?: ClickFailureReason;
  /** 实际点击的快照 ref */
  ref?: string;
}

function dispatchClick(el: Element): void {
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function scrollIntoView(el: Element): void {
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
  }
}

function clickByRef(ref: string): SimulateClickResult {
  const resolved = resolveSnapshotRef(ref);
  if (!resolved.ok) {
    return { success: false, error: resolved.message, reason: resolved.reason };
  }

  const el = resolved.element;
  const block = getClickBlock(el);
  if (block) {
    return { success: false, error: block.message, reason: block.reason, ref: resolved.ref };
  }

  scrollIntoView(el);

  // 滚动后重新取几何信息：元素可能刚进入视口
  const rect = el.getBoundingClientRect();
  const visibilityIssue = getVisibilityIssue(el);
  if (visibilityIssue) {
    return {
      success: false,
      error: `元素不可见（${visibilityIssue}），未执行点击`,
      reason: 'hidden',
      ref: resolved.ref,
    };
  }

  const occlusion = checkOcclusion(el, rect);
  if (occlusion.status === 'occluded') {
    const occluder = occlusion.occluder
      ? `被 ${describeElement(occlusion.occluder)} 遮挡`
      : '点击位置没有命中任何元素（可能被遮挡或不在视口内）';
    return {
      success: false,
      error: `${occluder}，未执行点击`,
      reason: 'occluded',
      ref: resolved.ref,
    };
  }

  dispatchClick(el);
  return { success: true, element: describeElement(el), ref: resolved.ref };
}

function findLegacyTarget(params: Record<string, unknown>): {
  element: Element | null;
  hint: string;
} {
  const selector = params.selector as string | undefined;
  const xpath = params.xpath as string | undefined;
  const text = params.text as string | undefined;

  if (selector) {
    return {
      element: document.querySelector(selector),
      hint: `选择器 "${selector}"`,
    };
  }

  if (xpath) {
    const result = document.evaluate(
      xpath,
      document,
      null,
      XPathResult.FIRST_ORDERED_NODE_TYPE,
      null,
    );
    return {
      element: result.singleNodeValue as Element | null,
      hint: `XPath "${xpath}"`,
    };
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

export function simulateClick(params: Record<string, unknown>): SimulateClickResult {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (ref) return clickByRef(ref);

  const { element: el, hint } = findLegacyTarget(params);

  if (!el) {
    return { success: false, element: `未找到元素: ${hint}` };
  }

  scrollIntoView(el);
  dispatchClick(el);

  return { success: true, element: describeElement(el) };
}

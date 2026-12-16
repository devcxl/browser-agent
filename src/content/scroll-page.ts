/**
 * 页面滚动：供 page_scroll 工具通过 content.execute 调用。
 *
 * 支持 window 与内部可滚动容器：
 * - ref：优先校验快照 ref，目标自身可滚动则作为容器，否则取最近可滚动祖先，无祖先时回退 window；
 * - targetSelector：保留原有兼容行为，把匹配元素滚到视口中央；
 * - direction/amount/pages/top/bottom 作用于所选容器；
 * - 返回滚动度量，不等待网络空闲。
 */

import { describeElement } from './click-safety';
import { resolveSnapshotRef, type SnapshotRefFailureReason } from './element-snapshot';

export interface ScrollParams {
  direction?: 'up' | 'down' | 'top' | 'bottom';
  /** 滚动像素数（up/down 时生效） */
  amount?: number;
  /** 滚动屏数（up/down 时生效，1 屏 = 容器或视口高度） */
  pages?: number;
  /** 目标元素选择器：保留兼容，将元素滚到视口中央 */
  targetSelector?: string;
  /** 快照 ref：指向滚动容器或其后代元素 */
  ref?: string;
}

export interface ScrollResult {
  success: boolean;
  error?: string;
  reason?: SnapshotRefFailureReason | 'invalid-argument' | 'not-found';
  /** 旧字段：window 滚动位置信息，保持向后兼容 */
  scrollY?: number;
  totalHeight?: number;
  viewportHeight?: number;
  /** 通用滚动度量（window 或内部容器） */
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  atTop?: boolean;
  atBottom?: boolean;
  /** 实际操作的容器摘要（仅内部容器时返回） */
  container?: string;
}

function positionSnapshot(): { scrollY: number; totalHeight: number; viewportHeight: number } {
  const doc = document.documentElement;
  return {
    scrollY: Math.round(window.scrollY),
    totalHeight: doc.scrollHeight,
    viewportHeight: window.innerHeight,
  };
}

function withWindowMetrics(): ScrollResult {
  const legacy = positionSnapshot();
  const scrollTop = legacy.scrollY;
  const scrollHeight = legacy.totalHeight;
  const clientHeight = legacy.viewportHeight;
  const max = Math.max(0, scrollHeight - clientHeight);
  return {
    success: true,
    ...legacy,
    scrollTop,
    scrollHeight,
    clientHeight,
    atTop: scrollTop <= 0,
    atBottom: scrollTop >= max - 1,
  };
}

function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function isScrollableContainer(el: Element): boolean {
  const style = window.getComputedStyle(el);
  const overflowY = style.overflowY;
  const allowsScroll = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
  return allowsScroll && el.scrollHeight > el.clientHeight + 1;
}

function findScrollContainer(el: Element): Element | null {
  let node: Element | null = el;
  while (node) {
    if (isScrollableContainer(node)) return node;
    node = composedParent(node);
  }
  return null;
}

function scrollToTop(container: Element, top: number): void {
  const target = Math.max(
    0,
    Math.min(top, Math.max(0, container.scrollHeight - container.clientHeight)),
  );
  const withScrollTo = container as Element & { scrollTo?: (options: ScrollToOptions) => void };
  if (typeof withScrollTo.scrollTo === 'function') {
    withScrollTo.scrollTo({ top: target, behavior: 'instant' });
  }
  if (container.scrollTop !== target) {
    container.scrollTop = target;
  }
}

function scrollContainerResult(container: Element): ScrollResult {
  const scrollTop = Math.round(container.scrollTop);
  const scrollHeight = container.scrollHeight;
  const clientHeight = container.clientHeight;
  const max = Math.max(0, scrollHeight - clientHeight);
  return {
    success: true,
    scrollTop,
    scrollHeight,
    clientHeight,
    atTop: scrollTop <= 0,
    atBottom: scrollTop >= max - 1,
    container: describeElement(container),
  };
}

export function scrollPage(params: ScrollParams): ScrollResult {
  const { direction = 'down', amount, pages, targetSelector, ref } = params ?? {};

  // 1. 快照 ref：选择内部滚动容器（自身或最近可滚动祖先），无则回退 window
  if (typeof ref === 'string' && ref.trim()) {
    const resolved = resolveSnapshotRef(ref.trim());
    if (!resolved.ok) {
      return { success: false, error: resolved.message, reason: resolved.reason };
    }
    const container = findScrollContainer(resolved.element);
    if (container) {
      const current = container.scrollTop;
      const clientHeight = container.clientHeight;
      const max = Math.max(0, container.scrollHeight - clientHeight);
      let targetTop: number;
      if (direction === 'top') targetTop = 0;
      else if (direction === 'bottom') targetTop = max;
      else {
        let delta = clientHeight;
        if (typeof amount === 'number' && amount > 0) delta = amount;
        else if (typeof pages === 'number' && pages > 0) delta = clientHeight * pages;
        targetTop = current + (direction === 'up' ? -delta : delta);
      }
      scrollToTop(container, targetTop);
      return scrollContainerResult(container);
    }
    // 无内部可滚动祖先：按方向滚动 window
    if (direction === 'top' || direction === 'bottom') {
      window.scrollTo({
        top: direction === 'top' ? 0 : document.documentElement.scrollHeight,
        behavior: 'instant',
      });
    } else {
      let delta = window.innerHeight;
      if (typeof amount === 'number' && amount > 0) delta = amount;
      else if (typeof pages === 'number' && pages > 0) delta = window.innerHeight * pages;
      window.scrollBy({ top: direction === 'up' ? -delta : delta, behavior: 'instant' });
    }
    return withWindowMetrics();
  }

  // 2. 兼容 targetSelector：把元素滚到视口中央
  if (targetSelector) {
    const el = document.querySelector(targetSelector);
    if (!el) {
      return { success: false, error: `未找到元素: "${targetSelector}"`, reason: 'not-found' };
    }
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
    return withWindowMetrics();
  }

  // 3. window 直达页顶/页底
  if (direction === 'top' || direction === 'bottom') {
    window.scrollTo({
      top: direction === 'top' ? 0 : document.documentElement.scrollHeight,
      behavior: 'instant',
    });
    return withWindowMetrics();
  }

  // 4. window 按距离滚动：amount 优先，其次 pages，缺省一屏
  let delta = window.innerHeight;
  if (typeof amount === 'number' && amount > 0) delta = amount;
  else if (typeof pages === 'number' && pages > 0) delta = window.innerHeight * pages;
  window.scrollBy({ top: direction === 'up' ? -delta : delta, behavior: 'instant' });
  return withWindowMetrics();
}

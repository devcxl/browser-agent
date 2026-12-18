/**
 * 点击安全判定：可见性、禁用、pointer-events 与遮挡。
 *
 * 这些规则同时服务 `page_snapshot` 的 visible 字段与 `page_click` 的 ref 点击前检查。
 * 取舍：
 * - 可见性依据 display / visibility / 几何尺寸，不把 opacity:0 判为不可点击
 *   （透明元素仍能接收指针事件）；
 * - 位于视口外但已完成布局的元素仍算“可见”，点击前会先 scrollIntoView；
 * - 不依赖 offsetParent（fixed 元素与 jsdom 下会误判）。
 */

/** 点击被拦截的原因，供工具结果结构化返回 */
export type ClickBlockReason = 'disabled' | 'inert' | 'hidden' | 'pointer-events' | 'occluded';

export interface ClickBlock {
  reason: ClickBlockReason;
  message: string;
}

/** 元素在组合树（composed tree）中的父元素，可跨越 open shadow root */
function composedParentElement(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/**
 * 返回元素不可见的原因；可见时返回 null。
 * 仅覆盖 display / visibility / 尺寸，见文件头取舍说明。
 */
export function getVisibilityIssue(el: Element): string | null {
  if (!el.isConnected) return '元素不在文档中';

  let node: Element | null = el;
  while (node) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none') return 'display: none';
    if (style.visibility === 'hidden' || style.visibility === 'collapse') {
      return `visibility: ${style.visibility}`;
    }
    node = composedParentElement(node);
  }

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return '元素尺寸为 0';
  return null;
}

/** 元素是否可见（snapshot 的 visible 字段） */
export function isElementVisible(el: Element): boolean {
  return getVisibilityIssue(el) === null;
}

/** 会受 fieldset[disabled] 影响的原生表单控件 */
const FIELDSET_DISABLED_TAGS = new Set([
  'button',
  'input',
  'select',
  'textarea',
  'fieldset',
  'object',
  'output',
]);

/** 元素是否被自身或祖先的 disabled / aria-disabled 标记为不可用 */
export function isElementDisabled(el: Element): boolean {
  let node: Element | null = el;
  while (node) {
    if (node.getAttribute('aria-disabled') === 'true') return true;

    if ((node as { disabled?: boolean }).disabled === true) {
      if (node.tagName.toLowerCase() !== 'fieldset') return true;

      // HTML 规范：fieldset[disabled] 只影响表单控件，且第一个 legend 的后代豁免。
      const disablesTarget =
        FIELDSET_DISABLED_TAGS.has(el.tagName.toLowerCase()) && !isInsideFirstLegend(el, node);
      if (disablesTarget) return true;
    }

    node = composedParentElement(node);
  }
  return false;
}

function isInsideFirstLegend(target: Element, fieldset: Element): boolean {
  const legend = fieldset.querySelector(':scope > legend');
  return Boolean(legend && isComposedDescendantOrSelf(legend, target));
}

/** 元素是否位于 inert 子树（原生 inert 属性使后代不可交互） */
export function isElementInert(el: Element): boolean {
  let node: Element | null = el;
  while (node) {
    if (node.hasAttribute('inert')) return true;
    node = composedParentElement(node);
  }
  return false;
}

/**
 * 点击前的同步检查：禁用、inert、可见性、pointer-events。
 * 遮挡需要坐标，单独用 `checkOcclusion`。
 */
export function getClickBlock(el: Element): ClickBlock | null {
  if (isElementDisabled(el)) {
    return {
      reason: 'disabled',
      message: '元素已禁用（disabled 或 aria-disabled="true"），未执行操作',
    };
  }

  if (isElementInert(el)) {
    return {
      reason: 'inert',
      message: '元素处于 inert 子树，无法交互，未执行操作',
    };
  }

  const visibilityIssue = getVisibilityIssue(el);
  if (visibilityIssue) {
    return {
      reason: 'hidden',
      message: `元素不可见（${visibilityIssue}），未执行操作`,
    };
  }

  if (window.getComputedStyle(el).pointerEvents === 'none') {
    return {
      reason: 'pointer-events',
      message: '元素设置了 pointer-events: none，无法接收点击，未执行操作',
    };
  }

  return null;
}

/** 组合树中包含关系：hit 是 target 本身或其后代（含 shadow 后代） */
function isComposedDescendantOrSelf(target: Element, hit: Node): boolean {
  let current: Node | null = hit;
  while (current) {
    if (current === target) return true;
    if (current.parentNode) {
      current = current.parentNode;
      continue;
    }
    const root = current.getRootNode();
    current = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

/** 在包含 open shadow root 的页面中取坐标处最深的元素 */
function topmostElementAt(doc: Document, x: number, y: number): Element | null {
  let hit = doc.elementFromPoint(x, y);
  while (hit?.shadowRoot && typeof hit.shadowRoot.elementFromPoint === 'function') {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

export type OcclusionCheck =
  | { status: 'clear' }
  /** 当前环境不支持 elementFromPoint（如 jsdom），跳过遮挡判定 */
  | { status: 'unverifiable' }
  | { status: 'occluded'; occluder: Element | null };

/**
 * 用元素中心点做命中测试。
 * `elementFromPoint` 不可用时返回 unverifiable，由调用方决定是否继续。
 */
export function checkOcclusion(el: Element, rect?: DOMRect): OcclusionCheck {
  const doc = el.ownerDocument;
  if (typeof doc.elementFromPoint !== 'function') return { status: 'unverifiable' };

  const box = rect ?? el.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const hit = topmostElementAt(doc, x, y);

  if (!hit) return { status: 'occluded', occluder: null };
  if (isComposedDescendantOrSelf(el, hit)) return { status: 'clear' };
  return { status: 'occluded', occluder: hit };
}

/** 生成简短的元素标签，用于工具结果回显（保持 page_click 既有格式） */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : '';
  const cls = Array.from(el.classList).slice(0, 2).join('.');
  return [tag, id, cls].filter(Boolean).join('.');
}

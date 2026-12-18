/**
 * 页面元素快照：为模型提供可交互元素与稳定 ref。
 *
 * 覆盖范围：
 * - 顶层文档 + 所有 **open** shadow root（closed shadow root 不可访问，自然跳过）；
 * - **排除 iframe / frame**（同源与跨域都不进入快照内容，iframe 元素本身也不列出）。
 *
 * ref 生命周期（与 ADR `2026-12-13-element-snapshot-refs.md` 修订版一致）：
 * - 同一文档内每个元素分配稳定 ref（s<文档编号>:<元素序号>），后续快照复用；
 * - 新快照、无关 DOM 增删不再使全部 ref 失效；
 * - 每次使用按目标校验：连接性、身份（tag/role/name）、导航；移除返回 detached，
 *   身份变化返回 identity-changed，导航返回 navigated，不猜测替代元素。
 * - 首次快照返回全量；同文档后续默认返回增量（新增/语义变化项 + removed refs），
 *   仅 bbox 抖动不算语义变化；传 full=true 可恢复全量。
 */

import { isElementDisabled, isElementVisible } from './click-safety';

export interface SnapshotBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapshotOption {
  value: string;
  label: string;
  selected: boolean;
}

export interface SnapshotItem {
  ref: string;
  role: string;
  name: string;
  tag: string;
  bbox: SnapshotBBox;
  disabled: boolean;
  visible: boolean;
  /** 是否为可编辑控件（input/textarea/contenteditable）；不读取当前值 */
  editable: boolean;
  /** input 的 type（password/email/text 等），非 input 时省略 */
  inputType?: string;
  readOnly: boolean;
  /** 是否已有内容（布尔），绝不返回输入值/文本内容 */
  hasValue: boolean;
  checked?: boolean;
  selected?: boolean;
  expanded?: boolean;
  /** select/listbox 的选项摘要，限制数量与长度 */
  options?: SnapshotOption[];
  optionsTruncated?: boolean;
}

export interface SnapshotResult {
  /** 当前文档的 ref 标识空间（同一文档内稳定） */
  snapshotId: number;
  /** 同一文档内每次快照递增的修订号 */
  revision: number;
  /** true=本次返回完整清单；false=本次仅返回新增/语义变化项与 removed */
  full: boolean;
  /** 当前文档本次捕获到的交互元素总数（最多 200） */
  itemCount: number;
  truncated: boolean;
  /** 是否因节点预算提前结束 */
  nodeLimitReached: boolean;
  /** 全量时包含全部当前项；增量时仅包含新增或语义变化项 */
  items: SnapshotItem[];
  /** 增量模式下从上一份清单移除的 ref（全量模式为空） */
  removed: string[];
  /** 坐标口径 / 覆盖范围说明，直接交给模型 */
  note: string;
}

/** 遍历时的节点预算，避免超大页面同步阻塞内容脚本 */
export interface SnapshotOptions {
  nodeBudget?: number;
  /** true 强制返回全量清单；默认首次全量、后续增量 */
  full?: boolean;
}

export type SnapshotRefFailureReason =
  | 'no-snapshot'
  | 'invalid-ref'
  | 'stale-ref'
  | 'navigated'
  | 'not-found'
  | 'detached'
  | 'identity-changed';

export type SnapshotRefResolution =
  | {
      ok: true;
      ref: string;
      snapshotId: number;
      element: Element;
      identity: SnapshotElementIdentity;
    }
  | { ok: false; reason: SnapshotRefFailureReason; message: string };

export const MAX_SNAPSHOT_ITEMS = 200;
export const MAX_SNAPSHOT_NAME_LENGTH = 100;
export const MAX_SNAPSHOT_OPTIONS = 50;
const MAX_OPTION_LABEL_LENGTH = 100;
/** 单次快照最多遍历的 DOM 节点数；超出后提前结束，避免大页面长时间阻塞主线程 */
export const MAX_SNAPSHOT_NODES = 20_000;
/** 快照条目 JSON 总长度预算；与工具 maxResultChars 配套，避免结果被全局截断成字符串后增量基线失真 */
export const MAX_SNAPSHOT_OUTPUT_CHARS = 48_000;
const REF_PATTERN = /^s(\d+):(\d+)$/;

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'slider',
  'spinbutton',
  'treeitem',
  'gridcell',
]);

const INPUT_ROLE: Record<string, string> = {
  checkbox: 'checkbox',
  radio: 'radio',
  submit: 'button',
  button: 'button',
  reset: 'button',
  range: 'slider',
  number: 'spinbutton',
  search: 'searchbox',
  email: 'textbox',
  tel: 'textbox',
  url: 'textbox',
  password: 'textbox',
  text: 'textbox',
};

interface ActiveSnapshot {
  id: number;
  href: string;
  revision: number;
  records: Map<string, SnapshotRefRecord>;
  elementRefs: WeakMap<Element, string>;
  lastItems: Map<string, SnapshotItem>;
}

/** 快照时的元素身份；点击前重新推导并比对，防止 DOM 原地复用导致语义漂移 */
export interface SnapshotElementIdentity {
  role: string;
  name: string;
  tag: string;
}

interface SnapshotRefRecord {
  element: Element;
  identity: SnapshotElementIdentity;
}

function semanticSignature(item: SnapshotItem): string {
  return JSON.stringify({ ...item, bbox: undefined });
}

/** 每文档随机种子，避免新文档从 1 重新编号导致旧 ref 在另页/新文档 coincidentally 可用 */
function createDocumentSnapshotSeed(): number {
  try {
    const buffer = new Uint32Array(1);
    globalThis.crypto?.getRandomValues?.(buffer);
    const value = buffer[0]!;
    // 保留在安全正整数范围，且确保不为 1（避免与旧固定编号测试/旧文档刚好碰撞）
    return 1_000_000 + (value % 1_000_000_000);
  } catch {
    return 1_000_000 + Math.floor(Math.random() * 1_000_000_000);
  }
}

let nextSnapshotId = createDocumentSnapshotSeed();
let nextElementOrdinal = 0;
let activeSnapshot: ActiveSnapshot | null = null;

function isIframeTag(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag === 'iframe' || tag === 'frame';
}

function hasRole(el: Element): boolean {
  const role = el.getAttribute('role');
  if (!role) return false;
  return INTERACTIVE_ROLES.has(role.trim().split(/\s+/)[0]!);
}

/** 是否属于“可交互元素”，只做保守判断，避免把整页文本节点塞进快照 */
export function isInteractiveElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (isIframeTag(el)) return false;

  switch (tag) {
    case 'a':
      return el.hasAttribute('href');
    case 'button':
    case 'select':
    case 'textarea':
    case 'summary':
    case 'label':
      return true;
    case 'input':
      return (el as HTMLInputElement).type !== 'hidden';
    case 'audio':
    case 'video':
      return el.hasAttribute('controls');
    default:
      break;
  }

  const contentEditable = el.getAttribute('contenteditable');
  if (contentEditable !== null && contentEditable !== 'false') return true;

  const tabIndex = el.getAttribute('tabindex');
  if (tabIndex !== null && Number(tabIndex) >= 0) return true;

  if (el.hasAttribute('onclick')) return true;
  return hasRole(el);
}

function isContentEditableElement(el: Element): boolean {
  // contenteditable 可继承；沿祖先链找到最近显式声明，false 可截断可编辑状态。
  let node: Element | null = el;
  while (node) {
    const value = node.getAttribute('contenteditable');
    if (value !== null) return value.toLowerCase() !== 'false';
    node = node.parentElement;
  }
  return false;
}

function inferRole(el: Element): string {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
  if (explicit) return explicit.toLowerCase();

  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case 'a':
      return el.hasAttribute('href') ? 'link' : 'generic';
    case 'button':
    case 'summary':
      return 'button';
    case 'select': {
      const select = el as HTMLSelectElement;
      return select.multiple || select.size > 1 ? 'listbox' : 'combobox';
    }
    case 'textarea':
      return 'textbox';
    case 'label':
      return 'label';
    case 'option':
      return 'option';
    case 'input': {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
      return INPUT_ROLE[type] ?? 'textbox';
    }
    case 'audio':
      return 'audio';
    case 'video':
      return 'video';
    default:
      return 'generic';
  }
}

/** 可编辑控件/区域承载用户输入，不得把其内容当作可访问名称来源 */
function isValueBearingElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || isContentEditableElement(el);
}

function textFromContents(el: Element): string {
  let out = '';
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      out += ` ${node.textContent ?? ''}`;
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'template') return;
    if (element.getAttribute('aria-hidden') === 'true') return;
    if (tag === 'img' || tag === 'area') {
      out += ` ${element.getAttribute('alt') ?? ''}`;
      return;
    }
    if (isValueBearingElement(element)) return;
    for (const child of Array.from(element.childNodes)) visit(child);
  };
  for (const child of Array.from(el.childNodes)) visit(child);
  return out;
}

interface NodeSearchBudget {
  remaining: number;
}

function findByIdInTree(root: ParentNode, id: string, budget: NodeSearchBudget): Element | null {
  const withGetById = root as ParentNode & { getElementById?: (value: string) => Element | null };
  if (typeof withGetById.getElementById === 'function') {
    const direct = withGetById.getElementById(id);
    if (direct) return direct;
  }
  if (budget.remaining <= 0) return null;
  const doc = (root as { ownerDocument?: Document | null }).ownerDocument ?? document;
  const walker = doc.createTreeWalker(root as unknown as Node, 1 /* NodeFilter.SHOW_ELEMENT */);
  let current = walker.nextNode();
  while (current && budget.remaining > 0) {
    budget.remaining -= 1;
    const candidate = current as Element;
    if (candidate.id === id) return candidate;
    if (candidate.shadowRoot) {
      const nested = findByIdInTree(candidate.shadowRoot, id, budget);
      if (nested) return nested;
    }
    current = walker.nextNode();
  }
  return null;
}

function findReferencedElement(el: Element, id: string): Element | null {
  const budget: NodeSearchBudget = { remaining: MAX_SNAPSHOT_NODES };
  const ownRoot = el.getRootNode();
  if (ownRoot instanceof Document || ownRoot instanceof ShadowRoot) {
    const own = findByIdInTree(ownRoot, id, budget);
    if (own) return own;
  }
  const doc = el.ownerDocument ?? document;
  if (ownRoot !== doc) {
    const inDoc = findByIdInTree(doc, id, budget);
    if (inDoc) return inDoc;
  }
  return null;
}

function textFromReferencedElement(target: Element): string {
  if (isValueBearingElement(target)) return '';
  const ariaLabel = target.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;
  const alt = target.getAttribute('alt')?.trim();
  if (alt) return alt;
  return textFromContents(target);
}

function textFromLabelledBy(el: Element): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (!labelledBy) return '';

  return labelledBy
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => {
      const target = findReferencedElement(el, id);
      return target ? textFromReferencedElement(target) : '';
    })
    .join(' ');
}

function textFromLabels(el: Element): string {
  const labels = (el as HTMLInputElement).labels;
  if (!labels) return '';
  return Array.from(labels)
    .map((label) => textFromContents(label))
    .join(' ');
}

/** 可访问名称的保守推导；不读取文本输入框/可编辑区域的当前值或用户输入内容。 */
export function accessibleName(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const inputType = tag === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : '';
  const editableLike = tag === 'input' || tag === 'textarea' || isContentEditableElement(el);

  const candidates: string[] = [
    textFromLabelledBy(el),
    el.getAttribute('aria-label') ?? '',
    textFromLabels(el),
    el.getAttribute('alt') ?? '',
  ];
  if (
    tag === 'input' &&
    (inputType === 'button' || inputType === 'submit' || inputType === 'reset')
  ) {
    candidates.push((el as HTMLInputElement).value);
  }
  if (!editableLike) candidates.push(textFromContents(el));
  candidates.push(el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '');

  const first = candidates.find((text) => text.trim().length > 0) ?? '';
  return first.replace(/\s+/g, ' ').trim().slice(0, MAX_SNAPSHOT_NAME_LENGTH);
}

/**
 * 只读语义等待使用：按推导 role 与可访问名称在顶层文档 + open shadow root 中查找匹配元素。
 * 不访问 iframe 与 closed shadow root；调用方负责唯一性/歧义判断。
 */
export function findElementsByRoleAndName(role: string, name: string): Element[] {
  const targetRole = role.trim().toLowerCase();
  const normalizedName = name.replace(/\s+/g, ' ').trim().slice(0, MAX_SNAPSHOT_NAME_LENGTH);
  if (!targetRole || !normalizedName) return [];
  const matches: Element[] = [];
  const visitRoot = (root: ParentNode): void => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (isIframeTag(el)) continue;
      if (inferRole(el) === targetRole && accessibleName(el) === normalizedName) {
        matches.push(el);
      }
      if (el.shadowRoot) visitRoot(el.shadowRoot);
    }
  };
  visitRoot(document);
  return matches;
}

function elementIdentity(el: Element): SnapshotElementIdentity {
  return {
    role: inferRole(el),
    name: accessibleName(el),
    tag: el.tagName.toLowerCase(),
  };
}

const NON_EDITABLE_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'hidden',
  'range',
  'color',
  'image',
]);

function isReadOnlyControl(el: Element): boolean {
  if (el.getAttribute('aria-readonly') === 'true') return true;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    return Boolean((el as HTMLInputElement | HTMLTextAreaElement).readOnly);
  }
  return false;
}

function hasCurrentValue(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    return (el as HTMLInputElement | HTMLTextAreaElement).value.length > 0;
  }
  if (isContentEditableElement(el)) return (el.textContent ?? '').length > 0;
  return false;
}

function collectOptions(el: Element): { options?: SnapshotOption[]; truncated?: boolean } {
  const tag = el.tagName.toLowerCase();
  const raw: Array<{ value: string; label: string; selected: boolean }> = [];
  if (tag === 'select') {
    for (const option of Array.from((el as HTMLSelectElement).options)) {
      raw.push({
        value: option.value,
        label: option.label || option.textContent?.trim() || option.value,
        selected: option.selected,
      });
      if (raw.length > MAX_SNAPSHOT_OPTIONS) break;
    }
  } else {
    const role = el.getAttribute('role')?.trim().split(/\s+/)[0];
    if (role !== 'combobox' && role !== 'listbox') return {};
    for (const option of Array.from(el.querySelectorAll('[role="option"]'))) {
      raw.push({
        value: option.getAttribute('data-value') ?? option.getAttribute('value') ?? '',
        label: option.textContent?.trim() ?? '',
        selected: option.getAttribute('aria-selected') === 'true',
      });
      if (raw.length > MAX_SNAPSHOT_OPTIONS) break;
    }
  }
  if (raw.length === 0) return {};
  const truncated = raw.length > MAX_SNAPSHOT_OPTIONS;
  const options = raw.slice(0, MAX_SNAPSHOT_OPTIONS).map((option) => ({
    value: option.value.slice(0, MAX_SNAPSHOT_NAME_LENGTH),
    label: option.label.replace(/\s+/g, ' ').trim().slice(0, MAX_OPTION_LABEL_LENGTH),
    selected: option.selected,
  }));
  return { options, ...(truncated ? { truncated: true } : {}) };
}

function buildItem(
  el: Element,
  ref: string,
  identity: SnapshotElementIdentity = elementIdentity(el),
): SnapshotItem {
  const rect = el.getBoundingClientRect();
  const tag = el.tagName.toLowerCase();
  const inputType =
    tag === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : undefined;
  const editable =
    tag === 'textarea' ||
    isContentEditableElement(el) ||
    (tag === 'input' && !NON_EDITABLE_INPUT_TYPES.has(inputType!));
  const checkedAttr = el.getAttribute('aria-checked');
  const checked =
    tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')
      ? Boolean((el as HTMLInputElement).checked)
      : checkedAttr === 'true' || checkedAttr === 'false'
        ? checkedAttr === 'true'
        : undefined;
  const ariaSelected = el.getAttribute('aria-selected');
  const selected =
    tag === 'option'
      ? Boolean((el as HTMLOptionElement).selected)
      : ariaSelected === 'true' || ariaSelected === 'false'
        ? ariaSelected === 'true'
        : undefined;
  const ariaExpanded = el.getAttribute('aria-expanded');
  const expanded =
    ariaExpanded === 'true' || ariaExpanded === 'false' ? ariaExpanded === 'true' : undefined;
  const { options, truncated } = collectOptions(el);
  return {
    ref,
    role: identity.role,
    name: identity.name,
    tag,
    bbox: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    disabled: isElementDisabled(el),
    visible: isElementVisible(el),
    editable,
    ...(inputType ? { inputType } : {}),
    readOnly: isReadOnlyControl(el),
    hasValue: hasCurrentValue(el),
    ...(checked !== undefined ? { checked } : {}),
    ...(selected !== undefined ? { selected } : {}),
    ...(expanded !== undefined ? { expanded } : {}),
    ...(options ? { options } : {}),
    ...(truncated ? { optionsTruncated: true } : {}),
  };
}

function describeIdentity(identity: SnapshotElementIdentity): string {
  return `${identity.tag} role=${identity.role} name="${identity.name}"`;
}

/**
 * 创建或刷新当前文档的元素快照：
 * - 首次或 full=true 返回全量；后续默认返回增量（added/changed + removed refs）
 * - 同一文档内元素 ref 稳定；移除返回 detached、身份变化返回 identity-changed
 */
export function captureElementSnapshot(options: SnapshotOptions = {}): SnapshotResult {
  const href = window.location.href;
  let doc = activeSnapshot;
  if (doc && doc.href !== href) {
    // SPA 导航到新 URL：开启新的文档级 ref 标识空间，旧 ref 自然失效。
    doc = null;
  }
  if (!doc) {
    doc = {
      id: nextSnapshotId++,
      href,
      revision: 0,
      records: new Map(),
      elementRefs: new WeakMap(),
      lastItems: new Map(),
    };
    activeSnapshot = doc;
    nextElementOrdinal = 0;
  }

  const isFirstForDocument = doc.revision === 0;
  const revision = ++doc.revision;
  const full = options.full === true || isFirstForDocument;

  const nodeBudget = options.nodeBudget ?? MAX_SNAPSHOT_NODES;
  const currentItems: SnapshotItem[] = [];
  const currentMap = new Map<string, SnapshotItem>();
  let visitedNodes = 0;
  let outputChars = 0;
  let truncated = false;
  let nodeLimitReached = false;

  const visitRoot = (root: ParentNode): boolean => {
    for (const el of root.querySelectorAll('*')) {
      visitedNodes += 1;
      if (visitedNodes > nodeBudget) {
        truncated = true;
        nodeLimitReached = true;
        return false;
      }

      // iframe / frame 整体排除：既不列出元素本身，也不进入其内部文档。
      if (isIframeTag(el)) continue;

      if (isInteractiveElement(el)) {
        if (currentItems.length >= MAX_SNAPSHOT_ITEMS) {
          truncated = true;
          return false;
        }
        let ref = doc.elementRefs.get(el);
        if (!ref) {
          ref = `s${doc.id}:${nextElementOrdinal++}`;
          doc.elementRefs.set(el, ref);
        }
        const identity = elementIdentity(el);
        const item = buildItem(el, ref, identity);
        const itemChars = JSON.stringify(item).length + 1;
        if (currentItems.length > 0 && outputChars + itemChars > MAX_SNAPSHOT_OUTPUT_CHARS) {
          truncated = true;
          return false;
        }
        outputChars += itemChars;
        doc.records.set(ref, { element: el, identity });
        currentItems.push(item);
        currentMap.set(ref, item);
      }

      if (el.shadowRoot) {
        if (!visitRoot(el.shadowRoot)) return false;
      }
    }
    return true;
  };

  visitRoot(document);

  const removed: string[] = [];
  for (const ref of doc.lastItems.keys()) {
    if (!currentMap.has(ref)) removed.push(ref);
  }

  const diffItems: SnapshotItem[] = [];
  if (!full) {
    for (const item of currentItems) {
      const previous = doc.lastItems.get(item.ref);
      if (!previous || semanticSignature(previous) !== semanticSignature(item)) {
        diffItems.push(item);
      }
    }
  }
  doc.lastItems = currentMap;

  const items = full ? currentItems : diffItems;
  const modeNote = full
    ? '本次为全量快照（full=true）。'
    : '本次为增量快照（full=false）：items 仅包含新增或语义变化项，removed 为移除的 ref，其余旧 ref 保持有效；必要时可传 full=true 恢复全量。';

  return {
    snapshotId: doc.id,
    revision,
    full,
    itemCount: currentItems.length,
    truncated,
    nodeLimitReached,
    items,
    removed: full ? [] : removed,
    note:
      'bbox 为视口坐标（getBoundingClientRect，单位 px）；仅覆盖顶层文档与 open Shadow DOM；' +
      'iframe/frame 已整体排除。同一文档内每个元素 ref 稳定（s<文档编号>:<元素序号>），' +
      '无关 DOM 增删不会令全部 ref 失效；元素移除返回 detached、身份变化返回 identity-changed、' +
      '页面导航返回 navigated；写操作仍只接受具体 ref，失败时请重新快照且不猜测替代元素。' +
      modeNote +
      '仅滚动/动画造成的 bbox 抖动不作为语义变化逐项重发。' +
      'editable/inputType/readOnly/hasValue/checked/selected/options 为表单元数据，绝不读取或返回输入框当前值。' +
      `单次快照最多遍历 ${nodeBudget} 个节点，超出时提前结束并标记 truncated。`,
  };
}

/** 解析 ref 并返回仍有效的元素；失效时给出明确原因，绝不回退到其它元素 */
export function resolveSnapshotRef(
  ref: string,
  expectedIdentity?: SnapshotElementIdentity,
): SnapshotRefResolution {
  const normalized = ref.trim();
  const match = REF_PATTERN.exec(normalized);

  if (!activeSnapshot) {
    return {
      ok: false,
      reason: 'no-snapshot',
      message: '尚未创建页面快照，请先调用 page_snapshot 获取 ref 后重试',
    };
  }

  if (!match) {
    return {
      ok: false,
      reason: 'invalid-ref',
      message: `ref 格式无效（期望 s<文档编号>:<元素序号>），请重新快照`,
    };
  }

  if (activeSnapshot.href !== window.location.href) {
    return {
      ok: false,
      reason: 'navigated',
      message: '页面已导航，快照已失效，请重新快照',
    };
  }

  const docId = Number(match[1]);
  if (docId !== activeSnapshot.id) {
    return {
      ok: false,
      reason: 'stale-ref',
      message: `快照已失效：ref 来自旧文档 s${docId}，当前文档为 s${activeSnapshot.id}，请重新快照`,
    };
  }

  const record = activeSnapshot.records.get(normalized);
  if (!record) {
    return {
      ok: false,
      reason: 'not-found',
      message: `ref "${normalized}" 不在当前页面快照中，请重新快照`,
    };
  }

  const { element, identity } = record;
  if (!element.isConnected || element.ownerDocument !== document) {
    return {
      ok: false,
      reason: 'detached',
      message: '快照中的元素已不在当前文档（detached），请重新快照',
    };
  }

  // 页面可能原地复用 DOM：属性/文本变化不触发节点增删，必须比对身份；
  // 动作等待可传入开始时冻结的身份，避免并发快照覆盖基线。
  const baseline = expectedIdentity ?? identity;
  const currentIdentity = elementIdentity(element);
  if (
    currentIdentity.role !== baseline.role ||
    currentIdentity.name !== baseline.name ||
    currentIdentity.tag !== baseline.tag
  ) {
    return {
      ok: false,
      reason: 'identity-changed',
      message:
        `元素身份已变化（快照时 ${describeIdentity(baseline)}，现在 ${describeIdentity(currentIdentity)}），` +
        '请重新快照',
    };
  }

  return { ok: true, ref: normalized, snapshotId: docId, element, identity: currentIdentity };
}

/**
 * 仅测试使用：清空快照注册表并重置编号。
 * 生产代码不需要调用；content script 导航重建时模块状态自然重置。
 */
export function resetElementSnapshotState(): void {
  activeSnapshot = null;
  nextSnapshotId = 1;
  nextElementOrdinal = 0;
}

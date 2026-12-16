/**
 * 页面元素快照：为模型提供可交互元素与稳定 ref。
 *
 * 覆盖范围：
 * - 顶层文档 + 所有 **open** shadow root（closed shadow root 不可访问，自然跳过）；
 * - **排除 iframe / frame**（同源与跨域都不进入快照内容，iframe 元素本身也不列出）。
 *
 * ref 生命周期（与 ADR `2026-12-13-element-snapshot-refs.md` 一致）：
 * - 形如 `s<snapshotId>:<index>`，snapshotId 单调递增；
 * - 新快照会立即让旧 ref 失效；
 * - 页面导航、或 DOM 节点增删累计超过阈值时失效；
 * - 失效后 `page_click` 只返回明确错误，不猜测替代元素。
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
  /** select/listbox 的选项摘要，限制数量与长度 */
  options?: SnapshotOption[];
  optionsTruncated?: boolean;
}

export interface SnapshotResult {
  snapshotId: number;
  itemCount: number;
  truncated: boolean;
  /** 是否因节点预算提前结束 */
  nodeLimitReached: boolean;
  items: SnapshotItem[];
  /** 坐标口径 / 覆盖范围说明，直接交给模型 */
  note: string;
}

/** 遍历时的节点预算，避免超大页面同步阻塞内容脚本 */
export interface SnapshotOptions {
  nodeBudget?: number;
}

export type SnapshotRefFailureReason =
  | 'no-snapshot'
  | 'invalid-ref'
  | 'stale-ref'
  | 'dom-changed'
  | 'navigated'
  | 'not-found'
  | 'detached'
  | 'identity-changed';

export type SnapshotRefResolution =
  | { ok: true; ref: string; snapshotId: number; element: Element }
  | { ok: false; reason: SnapshotRefFailureReason; message: string };

export const MAX_SNAPSHOT_ITEMS = 200;
export const MAX_SNAPSHOT_NAME_LENGTH = 100;
export const MAX_SNAPSHOT_OPTIONS = 50;
const MAX_OPTION_LABEL_LENGTH = 100;
/** 单次快照最多遍历的 DOM 节点数；超出后提前结束，避免大页面长时间阻塞主线程 */
export const MAX_SNAPSHOT_NODES = 20_000;
/** DOM 节点增删累计超过该阈值即视为“大变更”，旧 ref 失效 */
export const SNAPSHOT_MUTATION_THRESHOLD = 50;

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
  refs: Map<string, SnapshotRefRecord>;
  observer: MutationObserver | null;
  mutationCount: number;
  invalidReason: string | null;
}

/** 快照时的元素身份；点击前重新推导并比对，防止 DOM 原地复用导致语义漂移 */
interface SnapshotElementIdentity {
  role: string;
  name: string;
  tag: string;
}

interface SnapshotRefRecord {
  element: Element;
  identity: SnapshotElementIdentity;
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

function inferRole(el: Element): string {
  const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
  if (explicit) return explicit;

  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case 'a':
      return 'link';
    case 'button':
    case 'summary':
      return 'button';
    case 'select':
      return 'combobox';
    case 'textarea':
      return 'textbox';
    case 'label':
      return 'label';
    case 'input': {
      const type = (el as HTMLInputElement).type;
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

function textFromLabelledBy(el: Element): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (!labelledBy) return '';

  const root = el.getRootNode() as Document | ShadowRoot;

  return labelledBy
    .trim()
    .split(/\s+/)
    .map((id) => root.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function textFromLabels(el: Element): string {
  const labels = (el as HTMLInputElement).labels;
  if (!labels) return '';
  return Array.from(labels)
    .map((label) => label.textContent ?? '')
    .join(' ');
}

/** 可访问名称的保守推导；不读取文本输入框的 value，避免把用户输入带回对话 */
export function accessibleName(el: Element): string {
  const candidates = [
    el.getAttribute('aria-label') ?? '',
    textFromLabelledBy(el),
    el.getAttribute('alt') ?? '',
    el.getAttribute('title') ?? '',
    textFromLabels(el),
    el.getAttribute('placeholder') ?? '',
  ];

  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type;
    if (type === 'button' || type === 'submit' || type === 'reset') {
      candidates.push((el as HTMLInputElement).value);
    }
  }

  // 可编辑控件不把 textContent 当作可访问名称：textarea/contenteditable 的文本属于用户内容/现值，不能进入快照。
  const tagName = el.tagName.toLowerCase();
  const editableLike =
    tagName === 'input' ||
    tagName === 'textarea' ||
    (el.getAttribute('contenteditable') !== null && el.getAttribute('contenteditable') !== 'false');
  if (!editableLike) candidates.push(el.textContent ?? '');

  const first = candidates.find((text) => text.trim().length > 0) ?? '';
  return first.replace(/\s+/g, ' ').trim().slice(0, MAX_SNAPSHOT_NAME_LENGTH);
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

function isContentEditable(el: Element): boolean {
  const value = el.getAttribute('contenteditable');
  return value !== null && value !== 'false';
}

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
  if (isContentEditable(el)) return (el.textContent ?? '').length > 0;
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
    isContentEditable(el) ||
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
    ...(options ? { options } : {}),
    ...(truncated ? { optionsTruncated: true } : {}),
  };
}

function describeIdentity(identity: SnapshotElementIdentity): string {
  return `${identity.tag} role=${identity.role} name="${identity.name}"`;
}

/**
 * 创建新快照并使旧 ref 失效。
 * 遍历顺序为组合树文档顺序：宿主元素之后紧跟其 open shadow root 内容。
 */
export function captureElementSnapshot(options: SnapshotOptions = {}): SnapshotResult {
  activeSnapshot?.observer?.disconnect();
  activeSnapshot = null;

  const snapshotId = nextSnapshotId++;
  const nodeBudget = options.nodeBudget ?? MAX_SNAPSHOT_NODES;
  const refs = new Map<string, SnapshotRefRecord>();
  const items: SnapshotItem[] = [];
  const shadowRoots: ShadowRoot[] = [];
  let visitedNodes = 0;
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
        if (items.length >= MAX_SNAPSHOT_ITEMS) {
          truncated = true;
          return false;
        }
        const ref = `s${snapshotId}:${items.length}`;
        const identity = elementIdentity(el);
        items.push(buildItem(el, ref, identity));
        refs.set(ref, { element: el, identity });
      }

      if (el.shadowRoot) {
        // MutationObserver 不跨 shadow 边界，需要逐个观察 open shadow root。
        shadowRoots.push(el.shadowRoot);
        if (!visitRoot(el.shadowRoot)) return false;
      }
    }
    return true;
  };

  visitRoot(document);

  const snapshot: ActiveSnapshot = {
    id: snapshotId,
    href: window.location.href,
    refs,
    observer: null,
    mutationCount: 0,
    invalidReason: null,
  };

  // 只观察子节点增删，不观察属性变化：样式/类名切换不应轻易作废旧 ref。
  const observer = new MutationObserver((records) => {
    let changedNodes = 0;
    for (const record of records) {
      changedNodes += record.addedNodes.length + record.removedNodes.length;
    }
    snapshot.mutationCount += changedNodes;

    if (snapshot.mutationCount > SNAPSHOT_MUTATION_THRESHOLD) {
      snapshot.invalidReason = `页面 DOM 已发生较大变化（累计 ${snapshot.mutationCount} 个节点增删）`;
      observer.disconnect();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  for (const root of shadowRoots) {
    observer.observe(root, { childList: true, subtree: true });
  }
  snapshot.observer = observer;

  activeSnapshot = snapshot;

  return {
    snapshotId,
    itemCount: items.length,
    truncated,
    nodeLimitReached,
    items,
    note:
      'bbox 为视口坐标（getBoundingClientRect，单位 px）；仅覆盖顶层文档与 open Shadow DOM；' +
      'iframe/frame 已整体排除。ref 会在重新快照、页面导航、DOM 较大变化或元素身份变化后失效；' +
      'editable/inputType/readOnly/hasValue/checked/selected/options 为表单元数据，绝不读取或返回输入框当前值。' +
      `单次快照最多遍历 ${nodeBudget} 个节点，超出时提前结束并标记 truncated。`,
  };
}

/** 解析 ref 并返回仍有效的元素；失效时给出明确原因，绝不回退到其它元素 */
export function resolveSnapshotRef(ref: string): SnapshotRefResolution {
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
      message: `ref 格式无效（期望 s<snapshotId>:<index>），请重新快照`,
    };
  }

  if (activeSnapshot.invalidReason) {
    return {
      ok: false,
      reason: 'dom-changed',
      message: `${activeSnapshot.invalidReason}，快照已失效，请重新快照`,
    };
  }

  if (activeSnapshot.href !== window.location.href) {
    return {
      ok: false,
      reason: 'navigated',
      message: '页面已导航，快照已失效，请重新快照',
    };
  }

  const snapshotId = Number(match[1]);
  const index = Number(match[2]);
  if (snapshotId !== activeSnapshot.id) {
    return {
      ok: false,
      reason: 'stale-ref',
      message: `快照已失效：ref 来自 s${snapshotId}，当前快照为 s${activeSnapshot.id}，请重新快照`,
    };
  }

  const record = activeSnapshot.refs.get(`s${snapshotId}:${index}`);
  if (!record) {
    return {
      ok: false,
      reason: 'not-found',
      message: `ref "${normalized}" 不在当前快照中，请重新快照`,
    };
  }

  const { element, identity } = record;
  if (!element.isConnected) {
    return {
      ok: false,
      reason: 'detached',
      message: '快照中的元素已从页面移除，快照已失效，请重新快照',
    };
  }

  // 页面可能原地复用 DOM：属性/文本变化不计入 childList 阈值，必须比对身份。
  const currentIdentity = elementIdentity(element);
  if (
    currentIdentity.role !== identity.role ||
    currentIdentity.name !== identity.name ||
    currentIdentity.tag !== identity.tag
  ) {
    return {
      ok: false,
      reason: 'identity-changed',
      message:
        `元素身份已变化（快照时 ${describeIdentity(identity)}，现在 ${describeIdentity(currentIdentity)}），` +
        '快照已失效，请重新快照',
    };
  }

  return { ok: true, ref: normalized, snapshotId, element };
}

/**
 * 仅测试使用：清空快照注册表并重置编号。
 * 生产代码不需要调用；content script 导航重建时模块状态自然重置。
 */
export function resetElementSnapshotState(): void {
  activeSnapshot?.observer?.disconnect();
  activeSnapshot = null;
  nextSnapshotId = 1;
}

/**
 * 高级交互降级边界：原生对话框、文件上传、拖拽/右键、复杂富文本编辑器、Canvas、
 * iframe 与 closed shadow root。命中的操作 fail closed，返回结构化原因并建议接管或手动。
 *
 * 说明：isolated world 无法观测/覆盖页面 MAIN world 的 alert/confirm/prompt 调用；
 * 这里只对可静态识别的内联处理器、javascript: 链接与 beforeunload 声明做前置拦截，
 * 其余场景依赖工具说明与系统提示要求模型在弹框出现时转接管。
 */

export type UnsupportedInteractionReason =
  | 'unsupported-interaction'
  | 'unsupported-control'
  | 'iframe-unsupported'
  | 'closed-shadow-root-unsupported'
  | 'native-dialog-required'
  | 'file-upload-requires-handover';

export interface InteractionBoundaryFailure {
  success: false;
  error: string;
  reason: UnsupportedInteractionReason;
  ref?: string;
}

export type InteractionAction = 'click' | 'type' | 'select' | 'pressKey' | 'hover';

export interface InteractionBoundaryOptions {
  action: InteractionAction;
  ref?: string;
  /** 文件上传控件使用的结构化原因：page_click 为 file-upload-requires-handover，填写/选择为 unsupported-control */
  fileReason?: 'file-upload-requires-handover' | 'unsupported-control';
  /** 按键类操作是否为 Enter/提交类按键（检查 onsubmit 与原生对话框风险） */
  submitLikeKey?: boolean;
}

const COMPLEX_EDITOR_SELECTOR = [
  '.ProseMirror',
  '[data-slate-editor]',
  '.SlateEditor',
  '[data-lexical-editor]',
  '.ql-editor',
  '.CodeMirror',
  '.cm-editor',
  '.monaco-editor',
  '.ace_editor',
].join(',');

const INLINE_DIALOG_RE = /\b(?:alert|confirm|prompt)\s*\(/i;
const CLICK_DIALOG_ATTRS = [
  'onclick',
  'onmousedown',
  'onpointerdown',
  'onmouseup',
  'onsubmit',
] as const;
const KEY_DIALOG_ATTRS = ['onkeydown', 'onkeypress', 'onkeyup', 'onsubmit'] as const;
const INPUT_DIALOG_ATTRS = ['oninput', 'onchange'] as const;

function isIframeTag(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag === 'iframe' || tag === 'frame';
}

function composedParent(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function walkComposedAncestors(el: Element): Element[] {
  const nodes: Element[] = [];
  let node: Element | null = el;
  while (node) {
    nodes.push(node);
    node = composedParent(node);
  }
  return nodes;
}

function matchesSelector(el: Element, selector: string): boolean {
  return typeof el.matches === 'function' && el.matches(selector);
}

export function isIframeElement(el: Element): boolean {
  return isIframeTag(el);
}

export function findComplexEditor(el: Element): Element | null {
  for (const node of walkComposedAncestors(el)) {
    if (matchesSelector(node, COMPLEX_EDITOR_SELECTOR)) return node;
  }
  return null;
}

export function findCanvas(el: Element): Element | null {
  for (const node of walkComposedAncestors(el)) {
    if (node.tagName.toLowerCase() === 'canvas') return node;
  }
  return null;
}

export function findDraggable(el: Element): Element | null {
  for (const node of walkComposedAncestors(el)) {
    if (node.getAttribute('draggable') === 'true') return node;
  }
  return null;
}

function findInlineDialogMarker(el: Element, attrs: readonly string[]): string | null {
  for (const node of walkComposedAncestors(el)) {
    for (const attr of attrs) {
      const value = node.getAttribute(attr);
      if (value && (INLINE_DIALOG_RE.test(value) || /beforeunload/i.test(value))) {
        return `${node.tagName.toLowerCase()}[${attr}]`;
      }
    }
    if (node.tagName.toLowerCase() === 'a') {
      const href = node.getAttribute('href') ?? '';
      if (/^\s*javascript:/i.test(href) && INLINE_DIALOG_RE.test(href)) {
        return 'a[href^="javascript:"]';
      }
    }
  }
  return null;
}

function fileFailure(
  reason: 'file-upload-requires-handover' | 'unsupported-control',
  ref?: string,
): InteractionBoundaryFailure {
  return {
    success: false,
    error:
      '文件上传控件不能由模型点击、填写或选择，请调用 task_request_handover 或让用户手动选择文件',
    reason,
    ...(ref ? { ref } : {}),
  };
}

/** 检查无法由扩展自动完成的原生对话框、拖拽/右键、复杂编辑器、Canvas、iframe 与文件上传边界。 */
export function checkInteractionBoundary(
  el: Element,
  options: InteractionBoundaryOptions,
): InteractionBoundaryFailure | null {
  const ref = options.ref;

  if (isIframeTag(el)) {
    return {
      success: false,
      error:
        '目标位于 iframe/frame 内或为 iframe 元素；iframe 不在快照与交互范围，不支持自动操作。' +
        '请调用 task_request_handover 或让用户手动完成。',
      reason: 'iframe-unsupported',
      ...(ref ? { ref } : {}),
    };
  }

  if (
    el.tagName.toLowerCase() === 'input' &&
    ((el as HTMLInputElement).type || '').toLowerCase() === 'file'
  ) {
    return fileFailure(options.fileReason ?? 'file-upload-requires-handover', ref);
  }

  if (options.action === 'click') {
    const dialogMarker = findInlineDialogMarker(el, CLICK_DIALOG_ATTRS);
    if (dialogMarker) {
      return {
        success: false,
        error:
          `目标（${dialogMarker}）可能触发原生 alert/confirm/prompt 对话框；扩展不会自动确认或取消。` +
          '请调用 task_request_handover 或让用户手动处理。',
        reason: 'native-dialog-required',
        ...(ref ? { ref } : {}),
      };
    }
  }

  if (options.action === 'pressKey') {
    const attrs = options.submitLikeKey
      ? KEY_DIALOG_ATTRS
      : (['onkeydown', 'onkeypress', 'onkeyup'] as const);
    const dialogMarker = findInlineDialogMarker(el, attrs);
    if (dialogMarker) {
      return {
        success: false,
        error:
          `目标（${dialogMarker}）的按键操作可能触发原生对话框；扩展不会自动确认或取消。` +
          '请调用 task_request_handover 或让用户手动处理。',
        reason: 'native-dialog-required',
        ...(ref ? { ref } : {}),
      };
    }
  }

  if (options.action === 'type' || options.action === 'select') {
    const dialogMarker = findInlineDialogMarker(el, INPUT_DIALOG_ATTRS);
    if (dialogMarker) {
      return {
        success: false,
        error:
          `目标（${dialogMarker}）的输入操作可能触发原生对话框；扩展不会自动确认或取消。` +
          '请调用 task_request_handover 或让用户手动处理。',
        reason: 'native-dialog-required',
        ...(ref ? { ref } : {}),
      };
    }
  }

  if (findComplexEditor(el)) {
    return {
      success: false,
      error:
        '目标位于复杂富文本编辑器（ProseMirror/Slate/Lexical/Quill/CodeMirror/Monaco 等）内，' +
        '不支持直接交互。请调用 task_request_handover 或让用户手动完成。',
      reason: 'unsupported-interaction',
      ...(ref ? { ref } : {}),
    };
  }

  if (findCanvas(el)) {
    return {
      success: false,
      error:
        '目标为 Canvas/游戏画布，不支持直接交互。请调用 task_request_handover 或让用户手动完成。',
      reason: 'unsupported-interaction',
      ...(ref ? { ref } : {}),
    };
  }

  if (options.action === 'click' && findDraggable(el)) {
    return {
      success: false,
      error:
        '目标是可拖拽元素，page_click 不执行拖拽操作。请调用 task_request_handover 或让用户手动完成。',
      reason: 'unsupported-interaction',
      ...(ref ? { ref } : {}),
    };
  }

  return null;
}

/** page_click 不提供右键；显式传入右键参数时返回结构化不支持。 */
export function isRightClickRequest(params: Record<string, unknown>): boolean {
  const raw =
    params.button !== undefined
      ? params.button
      : params.mouseButton !== undefined
        ? params.mouseButton
        : params.clickButton;
  if (typeof raw === 'number') return raw === 2;
  if (typeof raw === 'string') {
    const normalized = raw.toLowerCase();
    return normalized === 'right' || normalized === 'secondary' || normalized === 'contextmenu';
  }
  return false;
}

/** 检测页面声明了 beforeunload 离开确认（可静态识别的部分） */
export function inspectNavigationDialog(): {
  blocked: boolean;
  reason?: 'native-dialog-required';
  error?: string;
} {
  const candidates: Element[] = [];
  if (document.documentElement) candidates.push(document.documentElement);
  if (document.body) candidates.push(document.body);

  let hasBeforeUnload = false;
  for (const node of candidates) {
    if (node.hasAttribute('onbeforeunload')) {
      hasBeforeUnload = true;
      break;
    }
  }
  if (!hasBeforeUnload) {
    try {
      if (typeof window.onbeforeunload === 'function') hasBeforeUnload = true;
    } catch {
      // 某些极端环境读取 window 属性会抛错，按无声明处理
    }
  }

  if (!hasBeforeUnload) return { blocked: false };
  return {
    blocked: true,
    reason: 'native-dialog-required',
    error:
      '页面注册了 beforeunload 离开确认（原生对话框）；扩展不会自动确认或取消。' +
      '请调用 task_request_handover 或让用户手动导航。',
  };
}

/** 选择器显式使用 shadow DOM 深穿透语法时给出 closed shadow root 不支持提示 */
export function isShadowPiercingSelector(selector: string): boolean {
  return />>>|\/deep\/|::shadow/i.test(selector);
}

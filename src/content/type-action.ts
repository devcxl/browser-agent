import { resolveRefOrFailure } from './interaction-utils';
import { isFileInput, isSensitiveField } from './sensitive-fields';
import { checkInteractionBoundary } from './interaction-boundaries';
import { describeElement } from './click-safety';
import { isReadOnlyEditable, waitForActionable } from './actionability';

export type TypeMode = 'replace' | 'append' | 'clear';

export interface TypeActionResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
  timeout?: boolean;
  elapsedMs?: number;
  data?: {
    ref: string;
    element: string;
    mode: TypeMode;
    length: number;
  };
}

function isContentEditable(el: Element): boolean {
  const value = el.getAttribute('contenteditable');
  return value !== null && value !== 'false';
}

function isEditableTarget(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return ![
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
    ].includes(type);
  }
  return isContentEditable(el);
}

function validateTypeTarget(el: Element, ref: string): TypeActionResult | null {
  if (isFileInput(el)) {
    return {
      success: false,
      error: '文件上传控件不支持由模型填写，请调用任务接管请求或由用户手动选择文件',
      reason: 'unsupported-control',
      ref,
    };
  }
  if (isSensitiveField(el)) {
    return {
      success: false,
      error: '目标是密码/验证码/支付等敏感字段，已拒绝填写；请调用任务接管请求或由用户手动输入',
      reason: 'sensitive-field',
      ref,
    };
  }
  const boundary = checkInteractionBoundary(el, { action: 'type', ref });
  if (boundary) return boundary;
  if (!isEditableTarget(el)) {
    return {
      success: false,
      error: `${describeElement(el)} 不是可编辑的输入控件`,
      reason: 'not-editable',
      ref,
    };
  }
  return null;
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function dispatchInputEvents(el: Element, inputType: string): void {
  const InputCtor = typeof InputEvent === 'function' ? InputEvent : Event;
  el.dispatchEvent(
    new InputCtor('input', { bubbles: true, cancelable: false, composed: true, inputType }),
  );
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

export async function typeIntoElement(params: Record<string, unknown>): Promise<TypeActionResult> {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (!ref) {
    return {
      success: false,
      error: 'page_type 需要 page_snapshot 返回的 ref',
      reason: 'invalid-ref',
    };
  }
  const mode = (params.mode as TypeMode | undefined) ?? 'replace';
  if (mode !== 'replace' && mode !== 'append' && mode !== 'clear') {
    return {
      success: false,
      error: 'mode 必须是 replace / append / clear',
      reason: 'invalid-argument',
    };
  }
  if (mode !== 'clear' && typeof params.text !== 'string') {
    return {
      success: false,
      error: 'page_type 的 replace/append 模式需要 text 字符串',
      reason: 'invalid-argument',
    };
  }
  const text = typeof params.text === 'string' ? params.text : '';

  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) return { success: false, error: resolved.error, reason: resolved.reason };

  const initialFailure = validateTypeTarget(resolved.element, resolved.ref);
  if (initialFailure) return initialFailure;

  const waited = await waitForActionable({
    action: 'type',
    ref: resolved.ref,
    waitTimeoutMs: params.waitTimeoutMs,
    expectedIdentity: resolved.identity,
  });
  if (!waited.ok) {
    return {
      success: false,
      error: waited.error.replace('未执行操作', '未填写文本'),
      reason: waited.reason,
      ref: waited.ref ?? resolved.ref,
      ...(waited.timeout ? { timeout: true } : {}),
      ...(waited.elapsedMs !== undefined ? { elapsedMs: waited.elapsedMs } : {}),
    };
  }

  const final = resolveRefOrFailure(resolved.ref, resolved.identity);
  if (!final.ok) {
    return { success: false, error: final.error, reason: final.reason };
  }
  const finalFailure = validateTypeTarget(final.element, final.ref);
  if (finalFailure) return finalFailure;
  if (isReadOnlyEditable(final.element)) {
    return {
      success: false,
      error: `${describeElement(final.element)} 是只读控件，无法填写`,
      reason: 'not-editable',
      ref: final.ref,
    };
  }

  const el = final.element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    const control = el as HTMLInputElement | HTMLTextAreaElement;
    const current = control.value;
    const next = mode === 'clear' ? '' : mode === 'append' ? `${current}${text}` : text;
    setNativeValue(control, next);
    dispatchInputEvents(control, mode === 'clear' ? 'deleteContentBackward' : 'insertText');
  } else {
    const current = el.textContent ?? '';
    const next = mode === 'clear' ? '' : mode === 'append' ? `${current}${text}` : text;
    el.textContent = next;
    dispatchInputEvents(el, mode === 'clear' ? 'deleteContentBackward' : 'insertText');
  }

  return {
    success: true,
    ref: final.ref,
    data: {
      ref: final.ref,
      element: describeElement(el),
      mode,
      length: mode === 'clear' ? 0 : text.length,
    },
  };
}

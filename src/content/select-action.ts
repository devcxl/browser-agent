import { describeElement } from './click-safety';
import { resolveRefOrFailure } from './interaction-utils';
import { isFileInput, isSensitiveField } from './sensitive-fields';
import { checkInteractionBoundary } from './interaction-boundaries';
import { waitForActionable } from './actionability';

export interface SelectActionResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
  timeout?: boolean;
  elapsedMs?: number;
  data?: {
    ref: string;
    element: string;
    control: 'select' | 'checkbox' | 'radio';
    checked?: boolean;
  };
}

function dispatchSelectEvents(el: Element): void {
  const InputCtor = typeof InputEvent === 'function' ? InputEvent : Event;
  el.dispatchEvent(new InputCtor('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

function validateSelectTarget(
  el: Element,
  ref: string,
  params: Record<string, unknown>,
): SelectActionResult | null {
  if (isFileInput(el)) {
    return {
      success: false,
      error: '文件上传控件不支持由模型设置，请调用任务接管请求或由用户手动选择文件',
      reason: 'unsupported-control',
      ref,
    };
  }
  if (isSensitiveField(el)) {
    return {
      success: false,
      error: '目标是密码/验证码/支付等敏感字段，已拒绝选择；请调用任务接管请求或由用户手动操作',
      reason: 'sensitive-field',
      ref,
    };
  }
  const boundary = checkInteractionBoundary(el, {
    action: 'select',
    ref,
    fileReason: 'unsupported-control',
  });
  if (boundary) return boundary;

  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    const value = typeof params.value === 'string' ? params.value : undefined;
    const label = typeof params.label === 'string' ? params.label.trim() : undefined;
    if (value === undefined && !label) {
      return {
        success: false,
        error: 'page_select 对 select 需要提供 value 或 label',
        reason: 'invalid-argument',
        ref,
      };
    }
    return null;
  }
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || '').toLowerCase();
    if (type === 'checkbox' || type === 'radio') {
      if (typeof params.checked !== 'boolean') {
        return {
          success: false,
          error: 'page_select 对 checkbox/radio 需要提供布尔 checked',
          reason: 'invalid-argument',
          ref,
        };
      }
      return null;
    }
  }
  return {
    success: false,
    error:
      '目标不是原生 select / checkbox / radio；自定义 combobox/dropdown 请先 page_snapshot，' +
      '再 page_click 触发器、必要时 page_wait 或重新 page_snapshot，然后 page_click 选项 ref',
    reason: 'unsupported-control',
    ref,
  };
}

export async function selectElement(params: Record<string, unknown>): Promise<SelectActionResult> {
  const ref = typeof params.ref === 'string' ? params.ref.trim() : '';
  if (!ref) {
    return {
      success: false,
      error: 'page_select 需要 page_snapshot 返回的 ref',
      reason: 'invalid-ref',
    };
  }
  const resolved = resolveRefOrFailure(ref);
  if (!resolved.ok) return { success: false, error: resolved.error, reason: resolved.reason };

  const initialFailure = validateSelectTarget(resolved.element, resolved.ref, params);
  if (initialFailure) return initialFailure;

  const waited = await waitForActionable({
    action: 'select',
    ref: resolved.ref,
    waitTimeoutMs: params.waitTimeoutMs,
    expectedIdentity: resolved.identity,
  });
  if (!waited.ok) {
    return {
      success: false,
      error: waited.error.replace('未执行操作', '未设置选中状态'),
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
  const finalFailure = validateSelectTarget(final.element, final.ref, params);
  if (finalFailure) return finalFailure;

  const el = final.element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    const value = typeof params.value === 'string' ? params.value : undefined;
    const label = typeof params.label === 'string' ? params.label.trim() : undefined;
    const options = Array.from((el as HTMLSelectElement).options);
    const option =
      (value !== undefined ? options.find((item) => item.value === value) : undefined) ??
      (label ? options.find((item) => item.textContent?.trim() === label) : undefined);
    if (!option) {
      return {
        success: false,
        error: '未找到匹配的选项（请先 page_snapshot 检查 options 摘要）',
        reason: 'option-not-found',
        ref: final.ref,
      };
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    if (setter) setter.call(el, option.value);
    else (el as HTMLSelectElement).value = option.value;
    dispatchSelectEvents(el);
    return {
      success: true,
      ref: final.ref,
      data: { ref: final.ref, element: describeElement(el), control: 'select' },
    };
  }

  const type = (el as HTMLInputElement).type.toLowerCase() as 'checkbox' | 'radio';
  const checked = params.checked === true;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
  if (setter) setter.call(el, checked);
  else (el as HTMLInputElement).checked = checked;
  dispatchSelectEvents(el);
  return {
    success: true,
    ref: final.ref,
    data: {
      ref: final.ref,
      element: describeElement(el),
      control: type,
      checked: Boolean((el as HTMLInputElement).checked),
    },
  };
}

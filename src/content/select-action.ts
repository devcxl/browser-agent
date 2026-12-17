import { describeElement } from './click-safety';
import { resolveRefOrFailure, validateElementInteraction } from './interaction-utils';
import { isFileInput, isSensitiveField } from './sensitive-fields';
import { checkInteractionBoundary } from './interaction-boundaries';

export interface SelectActionResult {
  success: boolean;
  error?: string;
  reason?: string;
  ref?: string;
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

export function selectElement(params: Record<string, unknown>): SelectActionResult {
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
  const el = resolved.element;

  if (isFileInput(el)) {
    return {
      success: false,
      error: '文件上传控件不支持由模型设置，请调用任务接管请求或由用户手动选择文件',
      reason: 'unsupported-control',
      ref: resolved.ref,
    };
  }
  if (isSensitiveField(el)) {
    return {
      success: false,
      error: '目标是密码/验证码/支付等敏感字段，已拒绝选择；请调用任务接管请求或由用户手动操作',
      reason: 'sensitive-field',
      ref: resolved.ref,
    };
  }
  const boundary = checkInteractionBoundary(el, {
    action: 'select',
    ref: resolved.ref,
    fileReason: 'unsupported-control',
  });
  if (boundary) return boundary;
  const safety = validateElementInteraction(el, resolved.ref);
  if (!safety.ok) {
    return {
      success: false,
      error: safety.error.replace('未执行操作', '未设置选中状态'),
      reason: safety.reason,
      ref: resolved.ref,
    };
  }

  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    const value = typeof params.value === 'string' ? params.value : undefined;
    const label = typeof params.label === 'string' ? params.label.trim() : undefined;
    if (value === undefined && !label) {
      return {
        success: false,
        error: 'page_select 对 select 需要提供 value 或 label',
        reason: 'invalid-argument',
        ref: resolved.ref,
      };
    }
    const options = Array.from((el as HTMLSelectElement).options);
    const option =
      (value !== undefined ? options.find((item) => item.value === value) : undefined) ??
      (label ? options.find((item) => item.textContent?.trim() === label) : undefined);
    if (!option) {
      return {
        success: false,
        error: '未找到匹配的选项（请先 page_snapshot 检查 options 摘要）',
        reason: 'option-not-found',
        ref: resolved.ref,
      };
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    if (setter) setter.call(el, option.value);
    else (el as HTMLSelectElement).value = option.value;
    dispatchSelectEvents(el);
    return {
      success: true,
      ref: resolved.ref,
      data: { ref: resolved.ref, element: describeElement(el), control: 'select' },
    };
  }

  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || '').toLowerCase();
    if (type === 'checkbox' || type === 'radio') {
      if (typeof params.checked !== 'boolean') {
        return {
          success: false,
          error: 'page_select 对 checkbox/radio 需要提供布尔 checked',
          reason: 'invalid-argument',
          ref: resolved.ref,
        };
      }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
      if (setter) setter.call(el, params.checked);
      else (el as HTMLInputElement).checked = params.checked;
      dispatchSelectEvents(el);
      return {
        success: true,
        ref: resolved.ref,
        data: {
          ref: resolved.ref,
          element: describeElement(el),
          control: type,
          checked: Boolean((el as HTMLInputElement).checked),
        },
      };
    }
  }

  return {
    success: false,
    error:
      '目标不是原生 select / checkbox / radio；自定义 combobox/dropdown 请先 page_snapshot，' +
      '再 page_click 触发器、必要时 page_wait 或重新 page_snapshot，然后 page_click 选项 ref',
    reason: 'unsupported-control',
    ref: resolved.ref,
  };
}

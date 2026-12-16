/**
 * 敏感表单字段判定：密码、OTP、支付/证件等字段禁止由模型填写。
 * 仅基于元素类型、autocomplete 与可访问元数据判断，不读取输入框当前值。
 */

const SENSITIVE_AUTOCOMPLETE =
  /^(current-password|new-password|one-time-code|cc-number|cc-name|cc-exp|cc-exp-month|cc-exp-year|cc-csc|cc-type)$/;

const SENSITIVE_KEYWORD =
  /(password|passwd|passcode|otp|one[-\s_]?time|verification\s*code|security\s*code|card\s*number|credit\s*card|cc[-\s_]?(num|number)|cvv|cvc|支付密码|密码|验证码|动态码|短信码|银行卡|信用卡|卡号|有效期|身份证|社保号|ssn)/i;

function labelTexts(el: Element): string[] {
  const texts: string[] = [];
  const labels = (el as HTMLInputElement).labels;
  if (labels) {
    for (const label of Array.from(labels)) texts.push(label.textContent ?? '');
  }
  const ariaLabelledBy = el.getAttribute('aria-labelledby');
  if (ariaLabelledBy) {
    const root = el.getRootNode() as Document | ShadowRoot;
    const lookup = (id: string): Element | null => {
      if (typeof root.getElementById === 'function') return root.getElementById(id);
      return (el.ownerDocument ?? document).getElementById(id);
    };
    for (const id of ariaLabelledBy.trim().split(/\s+/)) {
      texts.push(lookup(id)?.textContent ?? '');
    }
  }
  const id = el.getAttribute('id');
  if (id) {
    const root = el.getRootNode() as Document | ShadowRoot;
    for (const label of Array.from(root.querySelectorAll('label[for]'))) {
      if (label.getAttribute('for') !== id) continue;
      const text = label.textContent ?? '';
      if (!texts.includes(text)) texts.push(text);
    }
  }
  const wrappingLabel = el.closest('label');
  if (wrappingLabel && !texts.includes(wrappingLabel.textContent ?? '')) {
    texts.push(wrappingLabel.textContent ?? '');
  }
  return texts;
}

export function isSensitiveField(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    if (type === 'password') return true;
  } else if (
    tag !== 'textarea' &&
    tag !== 'select' &&
    !(el.getAttribute('contenteditable') !== null && el.getAttribute('contenteditable') !== 'false')
  ) {
    return false;
  }

  const autocomplete = (el.getAttribute('autocomplete') ?? '').trim().toLowerCase();
  if (autocomplete) {
    for (const token of autocomplete.split(/\s+/)) {
      if (SENSITIVE_AUTOCOMPLETE.test(token) || token.startsWith('cc-')) return true;
    }
  }

  const metadata = [
    el.getAttribute('name') ?? '',
    el.getAttribute('id') ?? '',
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('placeholder') ?? '',
    ...labelTexts(el),
  ].join(' ');
  return SENSITIVE_KEYWORD.test(metadata);
}

export function isFileInput(el: Element): boolean {
  return (
    el.tagName.toLowerCase() === 'input' &&
    ((el as HTMLInputElement).type || '').toLowerCase() === 'file'
  );
}

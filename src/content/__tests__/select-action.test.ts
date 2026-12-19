import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';
import { selectElement } from '../select-action';

const RECT = {
  x: 10,
  y: 10,
  width: 100,
  height: 24,
  top: 10,
  left: 10,
  right: 110,
  bottom: 34,
  toJSON: () => ({}),
} as DOMRect;

describe('page_select content action', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('原生 select 按 value/label 选中并触发 input/change', async () => {
    document.body.innerHTML =
      '<select id="city"><option value="bj">北京</option><option value="sh">上海</option></select>';
    const select = document.querySelector('#city') as HTMLSelectElement;
    const events: string[] = [];
    select.addEventListener('input', () => events.push('input'));
    select.addEventListener('change', () => events.push('change'));
    const ref = captureElementSnapshot().items[0]!.ref;

    const byValue = await selectElement({ ref, value: 'sh' });
    expect(byValue.success).toBe(true);
    expect(select.value).toBe('sh');
    expect(byValue.data?.control).toBe('select');
    expect(JSON.stringify(byValue)).not.toContain('上海');

    const byLabel = await selectElement({ ref, label: '北京' });
    expect(byLabel.success).toBe(true);
    expect(select.value).toBe('bj');
    expect(events).toEqual(['input', 'change', 'input', 'change']);

    const missing = await selectElement({ ref, value: 'gz' });
    expect(missing.success).toBe(false);
    expect(missing.reason).toBe('option-not-found');
  });

  it('checkbox/radio 设置 checked 并触发事件；缺少 checked 返回 invalid-argument', async () => {
    document.body.innerHTML =
      '<input id="agree" type="checkbox" /><input id="radio" type="radio" />';
    const snapshot = captureElementSnapshot();
    const agree = document.querySelector('#agree') as HTMLInputElement;
    const checkboxItem = snapshot.items.find((item) => item.inputType === 'checkbox')!;
    const radioItem = snapshot.items.find((item) => item.inputType === 'radio')!;
    const change = vi.fn();
    agree.addEventListener('change', change);

    expect((await selectElement({ ref: checkboxItem.ref, checked: true })).success).toBe(true);
    expect(agree.checked).toBe(true);
    expect(change).toHaveBeenCalledOnce();
    expect((await selectElement({ ref: checkboxItem.ref, checked: false })).success).toBe(true);
    expect(agree.checked).toBe(false);
    expect((await selectElement({ ref: checkboxItem.ref })).reason).toBe('invalid-argument');
    expect((await selectElement({ ref: radioItem.ref, checked: true })).success).toBe(true);
    expect((document.querySelector('#radio') as HTMLInputElement).checked).toBe(true);
  });

  it('自定义 combobox/file input 返回 unsupported-control；敏感字段拒绝', async () => {
    document.body.innerHTML = `
      <div role="combobox" aria-label="城市"></div>
      <input id="file" type="file" />
      <input id="pw" type="password" />
    `;
    const snapshot = captureElementSnapshot();
    const combo = snapshot.items.find((item) => item.role === 'combobox')!;
    const file = snapshot.items.find((item) => item.inputType === 'file')!;
    const pw = snapshot.items.find((item) => item.inputType === 'password')!;

    const comboResult = await selectElement({ ref: combo.ref, value: 'x' });
    expect(comboResult.success).toBe(false);
    expect(comboResult.reason).toBe('unsupported-control');
    expect(comboResult.error).toContain('page_click');
    const fileResult = await selectElement({ ref: file.ref, value: 'x' });
    expect(fileResult.success).toBe(false);
    expect(fileResult.reason).toBe('unsupported-control');
    expect(fileResult.error).toContain('接管');
    const pwResult = await selectElement({ ref: pw.ref, value: 'x' });
    expect(pwResult.success).toBe(false);
    expect(pwResult.reason).toBe('sensitive-field');
  });

  it('参数缺失、未快照 ref、校验失败与 setter/InputEvent 回退路径', async () => {
    document.body.innerHTML = `
      <select id="city"><option value="bj">北京</option><option value="sh">上海</option></select>
      <input id="agree" type="checkbox" />
      <input id="off" type="checkbox" disabled />
    `;
    expect((await selectElement({ value: 'bj' })).reason).toBe('invalid-ref');
    expect((await selectElement({ ref: 's1:0', value: 'bj' })).reason).toBe('no-snapshot');
    const snapshot = captureElementSnapshot();
    const selectRef = snapshot.items.find((item) => item.tag === 'select')!.ref;
    const checkboxRef = snapshot.items.find(
      (item) => item.inputType === 'checkbox' && !item.disabled,
    )!.ref;
    const offRef = snapshot.items.find(
      (item) => item.inputType === 'checkbox' && item.disabled,
    )!.ref;

    expect((await selectElement({ ref: selectRef })).reason).toBe('invalid-argument');
    expect((await selectElement({ ref: selectRef, label: '不存在' })).reason).toBe(
      'option-not-found',
    );
    const off = await selectElement({ ref: offRef, checked: true, waitTimeoutMs: 20 });
    expect(off.reason).toBe('disabled');
    expect(off.error).toContain('未设置选中状态');

    vi.stubGlobal('InputEvent', undefined);
    const select = document.querySelector('#city') as HTMLSelectElement;
    expect((await selectElement({ ref: selectRef, value: 'sh' })).success).toBe(true);
    vi.unstubAllGlobals();
    expect(select.value).toBe('sh');

    // 原生 setter 不可用时回退直接赋值
    const original = Object.getOwnPropertyDescriptor;
    const descriptorSpy = vi
      .spyOn(Object, 'getOwnPropertyDescriptor')
      .mockImplementation((obj, prop) => {
        if (obj === HTMLSelectElement.prototype && prop === 'value') return undefined;
        if (obj === HTMLInputElement.prototype && prop === 'checked') return undefined;
        return original(obj, prop);
      });
    expect((await selectElement({ ref: selectRef, value: 'bj' })).success).toBe(true);
    expect(select.value).toBe('bj');
    const checkbox = document.querySelector('#agree') as HTMLInputElement;
    expect((await selectElement({ ref: checkboxRef, checked: true })).success).toBe(true);
    expect(checkbox.checked).toBe(true);
    descriptorSpy.mockRestore();
  });

  it('禁用控件缺少必要参数时立即返回 invalid-argument 而不是等待超时', async () => {
    document.body.innerHTML =
      '<input id="off" type="checkbox" disabled /><select id="sel" disabled><option value="a">A</option></select>';
    const snapshot = captureElementSnapshot();
    const offRef = snapshot.items.find((item) => item.tag === 'input')!.ref;
    const selRef = snapshot.items.find((item) => item.tag === 'select')!.ref;

    const missingChecked = await selectElement({ ref: offRef, waitTimeoutMs: 500 });
    expect(missingChecked.reason).toBe('invalid-argument');
    expect(missingChecked.timeout).toBeUndefined();

    const missingValue = await selectElement({ ref: selRef, waitTimeoutMs: 500 });
    expect(missingValue.reason).toBe('invalid-argument');
    expect(missingValue.timeout).toBeUndefined();
  });

  it('input type 为空时不识别为 checkbox/radio', async () => {
    document.body.innerHTML = '<input id="empty" />';
    const input = document.querySelector('#empty') as HTMLInputElement;
    Object.defineProperty(input, 'type', { value: '', configurable: true });
    const ref = captureElementSnapshot().items[0]!.ref;
    expect(await selectElement({ ref, checked: true })).toMatchObject({
      success: false,
      reason: 'unsupported-control',
    });
  });
});

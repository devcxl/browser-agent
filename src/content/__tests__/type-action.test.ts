import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';
import { typeIntoElement } from '../type-action';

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

function refOf(selector: string): string {
  const snapshot = captureElementSnapshot();
  const el = document.querySelector(selector)!;
  const item = snapshot.items.find((entry) => entry.tag === el.tagName.toLowerCase());
  if (!item) throw new Error(`no snapshot item for ${selector}`);
  return item.ref;
}

describe('page_type content action', () => {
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

  it('replace/append/clear 写入 input 并触发 input/change 事件', async () => {
    document.body.innerHTML = '<input id="name" type="text" />';
    const input = document.querySelector('#name') as HTMLInputElement;
    const events: string[] = [];
    input.addEventListener('input', () => events.push('input'));
    input.addEventListener('change', () => events.push('change'));
    const ref = refOf('#name');

    expect((await typeIntoElement({ ref, text: 'hello' })).success).toBe(true);
    expect(input.value).toBe('hello');
    expect(events).toEqual(['input', 'change']);

    expect((await typeIntoElement({ ref, text: ' world', mode: 'append' })).success).toBe(true);
    expect(input.value).toBe('hello world');

    expect((await typeIntoElement({ ref, mode: 'clear' })).success).toBe(true);
    expect(input.value).toBe('');
  });

  it('支持 textarea 与简单 contenteditable', async () => {
    document.body.innerHTML =
      '<textarea id="note"></textarea><div id="edit" contenteditable="true"></div>';
    const textarea = document.querySelector('#note') as HTMLTextAreaElement;
    const editable = document.querySelector('#edit') as HTMLElement;
    const snapshot = captureElementSnapshot();
    const textareaRef = snapshot.items.find((item) => item.tag === 'textarea')!.ref;
    const editRef = snapshot.items.find((item) => item.tag === 'div')!.ref;

    expect((await typeIntoElement({ ref: textareaRef, text: 'textarea text' })).success).toBe(true);
    expect(textarea.value).toBe('textarea text');
    expect((await typeIntoElement({ ref: editRef, text: '富文本', mode: 'replace' })).success).toBe(
      true,
    );
    expect(editable.textContent).toBe('富文本');
  });

  it('敏感字段硬拒绝且不修改值（password/autocomplete/label 关键词）', async () => {
    document.body.innerHTML = `
      <input id="pw" type="password" />
      <input id="otp" autocomplete="one-time-code" />
      <label for="card">信用卡卡号</label><input id="card" />
    `;
    const snapshot = captureElementSnapshot();
    const pw = document.querySelector('#pw') as HTMLInputElement;
    const pwRef = snapshot.items.find((item) => item.inputType === 'password')!.ref;
    const otpRef = snapshot.items.find((item) => item.name === '')!.ref;
    const cardRef = snapshot.items.find(
      (item) => item.tag === 'input' && item.inputType === 'text',
    )!.ref;
    for (const [ref, el] of [
      [pwRef, pw],
      [otpRef, document.querySelector('#otp') as HTMLInputElement],
      [cardRef, document.querySelector('#card') as HTMLInputElement],
    ] as const) {
      const result = await typeIntoElement({ ref, text: 'secret' });
      expect(result.success).toBe(false);
      expect(result.reason).toBe('sensitive-field');
      expect(el.value).toBe('');
    }
    expect(otpRef).toBeTruthy();
  });

  it('file input 返回 unsupported-control，不可编辑元素返回 not-editable', async () => {
    document.body.innerHTML = '<input id="file" type="file" /><button id="btn">Go</button>';
    const snapshot = captureElementSnapshot();
    const fileRef = snapshot.items.find((item) => item.inputType === 'file')!.ref;
    const file = await typeIntoElement({ ref: fileRef, text: 'x' });
    expect(file.success).toBe(false);
    expect(file.reason).toBe('unsupported-control');
    expect(file.error).toContain('接管');

    const btnRef = snapshot.items.find((item) => item.tag === 'button')!.ref;
    const btn = await typeIntoElement({ ref: btnRef, text: 'x' });
    expect(btn.success).toBe(false);
    expect(btn.reason).toBe('not-editable');
  });

  it('结果不回显输入文本，只返回摘要与长度', async () => {
    document.body.innerHTML = '<input id="name" type="text" />';
    const ref = captureElementSnapshot().items[0]!.ref;
    const result = await typeIntoElement({ ref, text: 'private query' });
    expect(result.success).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private query');
    expect(result.data?.length).toBe('private query'.length);
    expect(result.data?.mode).toBe('replace');
  });

  it('参数校验、未快照 ref 与禁用/可编辑性失败返回结构化原因', async () => {
    document.body.innerHTML =
      '<input id="name" type="text" /><input id="agree" type="checkbox" /><input id="off" type="text" disabled />';
    expect((await typeIntoElement({ text: 'x' })).reason).toBe('invalid-ref');
    expect((await typeIntoElement({ ref: 's1:0', text: 'x' })).reason).toBe('no-snapshot');
    const snapshot = captureElementSnapshot();
    const nameRef = snapshot.items.find((item) => item.inputType === 'text' && !item.disabled)!.ref;
    const checkboxRef = snapshot.items.find((item) => item.inputType === 'checkbox')!.ref;
    const offRef = snapshot.items.find((item) => item.disabled)!.ref;
    expect((await typeIntoElement({ ref: nameRef, text: 'x', mode: 'bad' })).reason).toBe(
      'invalid-argument',
    );
    expect((await typeIntoElement({ ref: nameRef, mode: 'replace' })).reason).toBe(
      'invalid-argument',
    );
    expect((await typeIntoElement({ ref: checkboxRef, text: 'x' })).reason).toBe('not-editable');
    const off = await typeIntoElement({ ref: offRef, text: 'x', waitTimeoutMs: 20 });
    expect(off.reason).toBe('disabled');
    expect(off.error).toContain('未填写文本');
  });

  it('contenteditable 支持追加与清空，并在缺少 InputEvent 时回退 Event、无原型 setter 时回退赋值', async () => {
    document.body.innerHTML =
      '<div id="edit" contenteditable="true">A</div><input id="name" type="text" />';
    const snapshot = captureElementSnapshot();
    const editRef = snapshot.items.find((item) => item.tag === 'div')!.ref;
    const nameRef = snapshot.items.find((item) => item.inputType === 'text')!.ref;
    expect((await typeIntoElement({ ref: editRef, text: 'B', mode: 'append' })).success).toBe(true);
    expect(document.querySelector('#edit')!.textContent).toBe('AB');
    expect((await typeIntoElement({ ref: editRef, mode: 'clear' })).success).toBe(true);
    expect(document.querySelector('#edit')!.textContent).toBe('');

    vi.stubGlobal('InputEvent', undefined);
    const noInputEvent = await typeIntoElement({ ref: nameRef, text: 'fallback' });
    vi.unstubAllGlobals();
    expect(noInputEvent.success).toBe(true);
    expect((document.querySelector('#name') as HTMLInputElement).value).toBe('fallback');

    vi.spyOn(Object, 'getOwnPropertyDescriptor').mockReturnValueOnce(undefined);
    expect((await typeIntoElement({ ref: nameRef, text: 'setter-fallback' })).success).toBe(true);
    expect((document.querySelector('#name') as HTMLInputElement).value).toBe('setter-fallback');
  });

  it('input type 为空时按文本控件处理', async () => {
    document.body.innerHTML = '<input id="empty" />';
    const input = document.querySelector('#empty') as HTMLInputElement;
    Object.defineProperty(input, 'type', { value: '', configurable: true });
    const ref = captureElementSnapshot().items[0]!.ref;
    expect((await typeIntoElement({ ref, text: 'ok' })).success).toBe(true);
    expect((input as HTMLInputElement).value).toBe('ok');
  });
});

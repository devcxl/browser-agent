import { beforeEach, describe, expect, it } from 'vitest';
import { isFileInput, isSensitiveField } from '../sensitive-fields';

describe('sensitive-fields', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('识别 password input、敏感 autocomplete 与 cc-* token', () => {
    document.body.innerHTML = `
      <input id="pw" type="password" />
      <input id="newpw" autocomplete="new-password" />
      <input id="otp" autocomplete="one-time-code" />
      <input id="cc" autocomplete="section-billing cc-extra" />
    `;
    for (const id of ['#pw', '#newpw', '#otp', '#cc']) {
      expect(isSensitiveField(document.querySelector(id)!)).toBe(true);
    }
  });

  it('按 metadata 关键词识别并覆盖关联 label、aria-labelledby 与包裹 label', () => {
    document.body.innerHTML = `
      <label for="card">信用卡卡号</label><input id="card" />
      <span id="lbl1">验证码</span><span id="lbl2">动态码</span>
      <input id="otp2" aria-labelledby="lbl1 lbl2" />
      <label>身份证号<input id="idcard" /></label>
      <input id="vn" type="text" name="otp" />
      <textarea id="note" aria-label="支付密码"></textarea>
      <div id="edit" contenteditable="true" placeholder="银行卡号"></div>
      <input id="plain" type="text" placeholder="昵称" />
    `;
    expect(isSensitiveField(document.querySelector('#card')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#otp2')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#idcard')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#vn')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#note')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#edit')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#plain')!)).toBe(false);
  });

  it('非可编辑元素直接返回 false，空元数据输入不误判', () => {
    document.body.innerHTML = `
      <div id="div" aria-label="password 密码"></div>
      <input id="empty" type="search" />
      <input id="cc" autocomplete="cc-exp-month" />
    `;
    expect(isSensitiveField(document.querySelector('#div')!)).toBe(false);
    expect(isSensitiveField(document.querySelector('#empty')!)).toBe(false);
    expect(isSensitiveField(document.querySelector('#cc')!)).toBe(true);
    // contenteditable="false" 按非可编辑处理
    const d = document.createElement('div');
    d.setAttribute('contenteditable', 'false');
    d.setAttribute('aria-label', '密码');
    expect(isSensitiveField(d)).toBe(false);
  });

  it('isFileInput 区分 file 与其他控件', () => {
    document.body.innerHTML = `<input id="file" type="file" /><input id="text" type="text" /><div id="div"></div>`;
    expect(isFileInput(document.querySelector('#file')!)).toBe(true);
    expect(isFileInput(document.querySelector('#text')!)).toBe(false);
    expect(isFileInput(document.querySelector('#div')!)).toBe(false);
  });

  it('labels 缺失、aria-labelledby 指向不存在 id、空 type 回退', () => {
    const input = document.createElement('input');
    input.setAttribute('aria-labelledby', 'missing-id');
    Object.defineProperty(input, 'labels', { value: undefined, configurable: true });
    Object.defineProperty(input, 'type', { value: '', configurable: true });
    document.body.appendChild(input);
    expect(isSensitiveField(input)).toBe(false);
    expect(isFileInput(input)).toBe(false);

    const file = document.createElement('input');
    Object.defineProperty(file, 'type', { value: '', configurable: true });
    expect(isFileInput(file)).toBe(false);
  });

  it('select 也按元数据识别敏感字段，普通 select 不误判', () => {
    document.body.innerHTML = `
      <label for="card-type">信用卡类型</label>
      <select id="card-type"><option value="visa">Visa</option></select>
      <select id="city" name="city"><option value="bj">北京</option></select>
    `;
    expect(isSensitiveField(document.querySelector('#card-type')!)).toBe(true);
    expect(isSensitiveField(document.querySelector('#city')!)).toBe(false);
  });

  it('游离元素 aria-labelledby 回退到 ownerDocument 查找', () => {
    const label = document.createElement('span');
    label.id = 'detached-label';
    label.textContent = '密码';
    document.body.appendChild(label);
    const input = document.createElement('input');
    input.setAttribute('aria-labelledby', 'detached-label');
    expect(isSensitiveField(input)).toBe(true);
  });
});

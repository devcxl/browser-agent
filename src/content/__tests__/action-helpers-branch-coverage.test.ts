import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accessibleName,
  captureElementSnapshot,
  resetElementSnapshotState,
} from '../element-snapshot';
import {
  dispatchSyntheticClick,
  scrollElementIntoView,
  validateElementInteraction,
} from '../interaction-utils';
import { isSensitiveField } from '../sensitive-fields';
import { typeIntoElement } from '../type-action';
import { hoverElement } from '../hover-action';
import { pressKeyOnElement } from '../press-key-action';
import { waitForCondition } from '../wait-action';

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

function setupLayout(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  Element.prototype.scrollIntoView = vi.fn();
}

/** 仅在测试内读取一次元素的 isConnected，随后返回 false，用于模拟等待期间元素失效 */
function failConnectedAfterFirstRead(el: Element): void {
  let reads = 0;
  Object.defineProperty(el, 'isConnected', {
    configurable: true,
    get() {
      reads += 1;
      return reads === 1;
    },
  });
}

/** 在动作等待最后一次几何读取后排队 DOM 变更，模拟等待返回后目标状态变化 */
function mutateAfterWait(el: Element, mutate: () => void): void {
  let calls = 0;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
    calls += 1;
    if (calls === 6) {
      queueMicrotask(mutate);
    }
    return RECT;
  });
}

describe('interaction-utils 分支补齐', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    setupLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it('元素没有 scrollIntoView 方法时跳过滚动；禁用元素按有无 ref 返回结构化失败', () => {
    const button = document.createElement('button');
    button.textContent = 'Go';
    document.body.appendChild(button);
    Object.defineProperty(button, 'scrollIntoView', { value: undefined, configurable: true });
    const ok = validateElementInteraction(button);
    expect(ok).toEqual({ ok: true });
    expect(typeof scrollElementIntoView).toBe('function');

    const disabled = document.createElement('button');
    disabled.disabled = true;
    document.body.appendChild(disabled);
    const withRef = validateElementInteraction(disabled, 's1:0');
    expect(withRef).toMatchObject({ ok: false, reason: 'disabled', ref: 's1:0' });
    const withoutRef = validateElementInteraction(disabled);
    expect(withoutRef).toMatchObject({ ok: false, reason: 'disabled' });
    expect((withoutRef as { ref?: string }).ref).toBeUndefined();
  });

  it('可见元素命中自身时成功；被其他元素遮挡时区分有无 occluder 与 ref', () => {
    document.body.innerHTML = '<button id="target">Target</button><div id="overlay">Overlay</div>';
    const target = document.querySelector('#target')!;
    const overlay = document.querySelector('#overlay')!;
    const doc = document as unknown as {
      elementFromPoint: (x: number, y: number) => Element | null;
    };
    doc.elementFromPoint = vi.fn(() => target);
    expect(validateElementInteraction(target)).toEqual({ ok: true });

    doc.elementFromPoint = vi.fn(() => overlay);
    const withRef = validateElementInteraction(target, 's1:1');
    expect(withRef).toMatchObject({ ok: false, reason: 'occluded', ref: 's1:1' });
    expect((withRef as { error: string }).error).toContain('遮挡');

    const withoutRef = validateElementInteraction(target);
    expect(withoutRef).toMatchObject({ ok: false, reason: 'occluded' });
    expect((withoutRef as { ref?: string }).ref).toBeUndefined();
  });

  it('PointerEvent 可用时派发 pointer 事件；SVG 元素跳过 focus', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.appendChild(svg);
    const types: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
      svg.addEventListener(type, () => types.push(type));
    }
    dispatchSyntheticClick(svg);
    expect(types).toEqual(['pointerdown', 'mousedown', 'mouseup', 'click']);
  });
});

describe('sensitive-fields 分支补齐', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('label 文本为空时按空字符串处理', () => {
    const label = document.createElement('label');
    label.setAttribute('for', 'empty-label-input');
    Object.defineProperty(label, 'textContent', { value: null, configurable: true });
    const input = document.createElement('input');
    input.id = 'empty-label-input';
    document.body.append(label, input);
    expect(isSensitiveField(input)).toBe(false);
  });

  it('游离元素 ownerDocument 缺失时回退全局 document；label[for] 去重与空文本', () => {
    const label = document.createElement('label');
    label.id = 'doc-secret-label';
    label.textContent = '密码';
    document.body.appendChild(label);

    const detached = document.createElement('input');
    detached.setAttribute('aria-labelledby', 'doc-secret-label');
    Object.defineProperty(detached, 'ownerDocument', { value: null, configurable: true });
    expect(isSensitiveField(detached)).toBe(true);

    document.body.innerHTML = '';
    const forLabel = document.createElement('label');
    forLabel.setAttribute('for', 'unique');
    Object.defineProperty(forLabel, 'textContent', { value: null, configurable: true });
    const unique = document.createElement('input');
    unique.id = 'unique';
    Object.defineProperty(unique, 'labels', { value: undefined, configurable: true });
    document.body.append(forLabel, unique);
    expect(isSensitiveField(unique)).toBe(false);
  });

  it('包裹 label 在 labels 缺失时按文本识别；空文本 label 走空串回退', () => {
    const wrapper = document.createElement('label');
    wrapper.textContent = '银行卡';
    const input = document.createElement('input');
    Object.defineProperty(input, 'labels', { value: undefined, configurable: true });
    wrapper.appendChild(input);
    document.body.appendChild(wrapper);
    expect(isSensitiveField(input)).toBe(true);

    document.body.innerHTML = '';
    const emptyWrapper = document.createElement('label');
    const emptyInput = document.createElement('input');
    Object.defineProperty(emptyInput, 'labels', { value: undefined, configurable: true });
    emptyWrapper.appendChild(emptyInput);
    Object.defineProperty(emptyWrapper, 'textContent', { value: null, configurable: true });
    document.body.appendChild(emptyWrapper);
    expect(isSensitiveField(emptyInput)).toBe(false);
  });
});

describe('type-action 分支补齐', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    setupLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('等待前目标失效：沿用初始 ref 且不附加 timeout/elapsedMs', async () => {
    document.body.innerHTML = '<input id="name" type="text" />';
    const input = document.querySelector('#name') as HTMLInputElement;
    const ref = captureElementSnapshot().items[0]!.ref;
    failConnectedAfterFirstRead(input);

    const result = await typeIntoElement({ ref, text: 'x' });
    expect(result).toMatchObject({ success: false, reason: 'detached', ref });
    expect(result.timeout).toBeUndefined();
    expect(result.elapsedMs).toBeUndefined();
  });

  it('等待后目标被移除返回 detached；变成敏感字段返回 sensitive-field；只读返回 not-editable', async () => {
    document.body.innerHTML =
      '<input id="a" type="text" /><input id="b" type="text" /><input id="c" type="text" />';
    const a = document.querySelector('#a') as HTMLInputElement;
    const b = document.querySelector('#b') as HTMLInputElement;
    const c = document.querySelector('#c') as HTMLInputElement;
    const refs = captureElementSnapshot().items.map((item) => item.ref);

    mutateAfterWait(a, () => a.remove());
    expect(await typeIntoElement({ ref: refs[0]!, text: 'x' })).toMatchObject({
      success: false,
      reason: 'detached',
    });

    mutateAfterWait(b, () => b.setAttribute('autocomplete', 'one-time-code'));
    expect(await typeIntoElement({ ref: refs[1]!, text: 'x' })).toMatchObject({
      success: false,
      reason: 'sensitive-field',
    });

    mutateAfterWait(c, () => {
      c.readOnly = true;
    });
    expect(await typeIntoElement({ ref: refs[2]!, text: 'x' })).toMatchObject({
      success: false,
      reason: 'not-editable',
    });
  });

  it('contenteditable 文本节点为空时按空串拼接', async () => {
    document.body.innerHTML = '<div id="edit" contenteditable="true">A</div>';
    const div = document.querySelector('#edit') as HTMLElement;
    const ref = captureElementSnapshot().items[0]!.ref;
    let stored = '';
    Object.defineProperty(div, 'textContent', {
      configurable: true,
      get: () => null,
      set: (value: string) => {
        stored = value;
      },
    });
    const result = await typeIntoElement({ ref, text: 'B', mode: 'append' });
    expect(result.success).toBe(true);
    expect(stored).toBe('B');
  });
});

describe('hover-action 分支补齐', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    setupLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('等待前目标失效沿用初始 ref 且无 timeout/elapsedMs；等待后移除/敏感化被拒绝', async () => {
    document.body.innerHTML =
      '<button id="a">A</button><input id="b" type="text" /><button id="c">C</button>';
    const a = document.querySelector('#a') as HTMLButtonElement;
    const b = document.querySelector('#b') as HTMLInputElement;
    const c = document.querySelector('#c') as HTMLButtonElement;
    const refs = captureElementSnapshot().items.map((item) => item.ref);

    failConnectedAfterFirstRead(a);
    const stale = await hoverElement({ ref: refs[0]! });
    expect(stale).toMatchObject({ success: false, reason: 'detached', ref: refs[0] });
    expect(stale.timeout).toBeUndefined();
    expect(stale.elapsedMs).toBeUndefined();

    mutateAfterWait(b, () => b.setAttribute('autocomplete', 'one-time-code'));
    expect(await hoverElement({ ref: refs[1]! })).toMatchObject({
      success: false,
      reason: 'sensitive-field',
    });

    mutateAfterWait(c, () => c.remove());
    expect(await hoverElement({ ref: refs[2]! })).toMatchObject({
      success: false,
      reason: 'detached',
    });
  });

  it('PointerEvent 不可用时仅派发 MouseEvent', async () => {
    document.body.innerHTML = '<button id="btn">菜单</button>';
    const button = document.querySelector('#btn') as HTMLButtonElement;
    const types: string[] = [];
    for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
      button.addEventListener(type, () => types.push(type));
    }
    const ref = captureElementSnapshot().items[0]!.ref;
    vi.stubGlobal('PointerEvent', undefined);
    const result = await hoverElement({ ref });
    expect(result.success).toBe(true);
    expect(types).toEqual(['mouseover', 'mouseenter', 'mousemove']);
  });
});

describe('press-key-action 分支补齐', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    setupLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('等待前目标失效沿用初始 ref；等待后移除或敏感化被拒绝', async () => {
    document.body.innerHTML =
      '<button id="a">A</button><input id="b" type="text" /><button id="c">C</button>';
    const a = document.querySelector('#a') as HTMLButtonElement;
    const b = document.querySelector('#b') as HTMLInputElement;
    const c = document.querySelector('#c') as HTMLButtonElement;
    const refs = captureElementSnapshot().items.map((item) => item.ref);

    failConnectedAfterFirstRead(a);
    const stale = await pressKeyOnElement({ ref: refs[0]!, key: 'a' });
    expect(stale).toMatchObject({ success: false, reason: 'detached', ref: refs[0] });
    expect(stale.timeout).toBeUndefined();
    expect(stale.elapsedMs).toBeUndefined();

    mutateAfterWait(b, () => b.setAttribute('autocomplete', 'one-time-code'));
    expect(await pressKeyOnElement({ ref: refs[1]!, key: 'a' })).toMatchObject({
      success: false,
      reason: 'sensitive-field',
    });

    mutateAfterWait(c, () => c.remove());
    expect(await pressKeyOnElement({ ref: refs[2]!, key: 'a' })).toMatchObject({
      success: false,
      reason: 'detached',
    });
  });
});

describe('wait-action 分支补齐', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    setupLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('enabled 条件在可见、未禁用且可接收指针时成功', async () => {
    document.body.innerHTML = '<button id="ok">OK</button>';
    const result = await waitForCondition({
      selector: '#ok',
      condition: 'enabled',
      timeoutMs: 200,
    });
    expect(result.success).toBe(true);
    expect(result.data?.condition).toBe('enabled');
  });

  it('稳定等待在 documentElement 缺失时回退 document.body', async () => {
    const original = Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement');
    Object.defineProperty(document, 'documentElement', {
      configurable: true,
      get: () => null,
    });
    try {
      const result = await waitForCondition({ condition: 'stable', timeoutMs: 500 });
      expect(result.success).toBe(true);
    } finally {
      if (original) {
        Object.defineProperty(Document.prototype, 'documentElement', original);
      }
      delete (document as unknown as { documentElement?: unknown }).documentElement;
    }
  });

  it('首次检查时已超过截止时间立即返回超时', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(1000).mockReturnValue(2000);
    const result = await waitForCondition({
      selector: '#never',
      condition: 'appear',
      timeoutMs: 50,
    });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('timeout');
  });
});

describe('element-snapshot 分支补齐', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    setupLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('accessibleName 忽略注释节点、空文本与缺失 alt', () => {
    const button = document.createElement('button');
    const comment = document.createComment('x');
    const text = document.createTextNode('hidden');
    Object.defineProperty(text, 'textContent', { value: null, configurable: true });
    const img = document.createElement('img');
    button.append(comment, text, img);
    document.body.appendChild(button);
    expect(accessibleName(button)).toBe('');
  });

  it('aria-labelledby 在无 getElementById 的 shadow root 中走树遍历', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<span id="lbl">影子标签</span><button id="btn" aria-labelledby="lbl">X</button>';
    Object.defineProperty(root, 'getElementById', { value: undefined, configurable: true });
    document.body.appendChild(host);
    const button = root.querySelector('#btn')!;
    expect(accessibleName(button)).toBe('影子标签');
  });

  it('shadow 内缺失 id 时遍历嵌套 shadow 并在文档中回退为空', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const nestedHost = document.createElement('div');
    const nested = nestedHost.attachShadow({ mode: 'open' });
    nested.innerHTML = '<span>无目标</span>';
    const button = document.createElement('button');
    button.setAttribute('aria-labelledby', 'missing-id');
    root.append(nestedHost, button);
    document.body.appendChild(host);
    expect(accessibleName(button)).toBe('');
  });

  it('游离元素与 ownerDocument 缺失时回退全局 document 解析 aria-labelledby', () => {
    document.body.innerHTML = '<span id="doc-lbl">文档标签</span>';
    const detached = document.createElement('button');
    detached.setAttribute('aria-labelledby', 'doc-lbl');
    expect(accessibleName(detached)).toBe('文档标签');

    const orphan = document.createElement('button');
    orphan.setAttribute('aria-labelledby', 'doc-lbl');
    Object.defineProperty(orphan, 'ownerDocument', { value: null, configurable: true });
    expect(accessibleName(orphan)).toBe('文档标签');
  });

  it('aria-labelledby 目标使用 alt 作为可访问名称', () => {
    document.body.innerHTML =
      '<img id="icon" alt="图标名" /><button id="btn" aria-labelledby="icon">X</button>';
    expect(accessibleName(document.querySelector('#btn')!)).toBe('图标名');
  });

  it('contenteditable 空文本与自定义 option 空文本快照安全处理', () => {
    document.body.innerHTML =
      '<div id="edit" contenteditable="true">x</div><div role="listbox" aria-label="列表"><div id="opt" role="option" data-value="a">选项</div></div>';
    const edit = document.querySelector('#edit') as HTMLElement;
    const option = document.querySelector('#opt') as HTMLElement;
    Object.defineProperty(edit, 'textContent', { value: null, configurable: true });
    Object.defineProperty(option, 'textContent', { value: null, configurable: true });

    const items = captureElementSnapshot().items;
    const editItem = items.find((item) => item.tag === 'div' && item.editable);
    expect(editItem?.hasValue).toBe(false);
    const listbox = items.find((item) => item.role === 'listbox');
    expect(listbox?.options?.[0]).toMatchObject({ value: 'a', label: '' });
  });
});

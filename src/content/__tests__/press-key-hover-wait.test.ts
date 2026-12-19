import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';
import { pressKeyOnElement } from '../press-key-action';
import { hoverElement } from '../hover-action';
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

describe('page_press_key content action', () => {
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

  it('聚焦目标并派发 keydown/keypress/keyup，Enter 标记 escalated', async () => {
    document.body.innerHTML = '<button id="btn">Go</button>';
    const button = document.querySelector('#btn') as HTMLButtonElement;
    const events: string[] = [];
    button.addEventListener('keydown', (e) => events.push(`down:${(e as KeyboardEvent).key}`));
    button.addEventListener('keypress', () => events.push('press'));
    button.addEventListener('keyup', () => events.push('up'));
    const ref = captureElementSnapshot().items[0]!.ref;

    expect((await pressKeyOnElement({ ref, key: 'a' })).success).toBe(true);
    expect(events).toEqual(['down:a', 'press', 'up']);
    expect(document.activeElement).toBe(button);

    events.length = 0;
    const enter = await pressKeyOnElement({ ref, key: 'Enter', modifiers: ['Shift'] });
    expect(enter.success).toBe(true);
    expect(enter.data?.escalated).toBe(true);
    expect(events).toEqual(['down:Enter', 'press', 'up']);
  });

  it('拒绝浏览器保留组合、非法按键与敏感字段、不可聚焦元素', async () => {
    document.body.innerHTML = `
      <input id="name" type="text" />
      <input id="pw" type="password" />
      <label id="plain">text</label>
    `;
    const snapshot = captureElementSnapshot();
    const nameRef = snapshot.items.find(
      (item) => item.tag === 'input' && item.inputType === 'text',
    )!.ref;
    const pwRef = snapshot.items.find((item) => item.inputType === 'password')!.ref;
    const plainRef = snapshot.items.find((item) => item.tag === 'label')!.ref;

    expect(
      (await pressKeyOnElement({ ref: nameRef, key: 'l', modifiers: ['Control'] })).reason,
    ).toBe('reserved-shortcut');
    expect((await pressKeyOnElement({ ref: nameRef, key: 'Q', modifiers: ['Meta'] })).reason).toBe(
      'reserved-shortcut',
    );
    expect((await pressKeyOnElement({ ref: nameRef, key: 'Tab', modifiers: ['Alt'] })).reason).toBe(
      'reserved-shortcut',
    );
    expect(
      (await pressKeyOnElement({ ref: nameRef, key: 'a', modifiers: 'bad' as never })).reason,
    ).toBe('invalid-modifier');
    expect((await pressKeyOnElement({ ref: nameRef, key: 'a', modifiers: ['Hyper'] })).reason).toBe(
      'invalid-modifier',
    );
    expect((await pressKeyOnElement({ ref: nameRef, key: 'NotAKey' })).reason).toBe('invalid-key');
    expect((await pressKeyOnElement({ ref: pwRef, key: 'Enter' })).reason).toBe('sensitive-field');
    expect(
      (await pressKeyOnElement({ ref: plainRef, key: 'Enter', waitTimeoutMs: 20 })).reason,
    ).toBe('not-focusable');
  });
});

describe('page_press_key 边界与可聚焦分支', () => {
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

  it('缺少 ref、未快照、非 HTMLElement、隐藏与禁用目标返回结构化原因', async () => {
    expect((await pressKeyOnElement({ key: 'a' })).reason).toBe('invalid-ref');
    expect((await pressKeyOnElement({ ref: 's1:0', key: 'a' })).reason).toBe('no-snapshot');

    document.body.innerHTML = `
      <svg id="svg" tabindex="0" onclick="void 0"></svg>
      <button id="hidden" style="display:none">H</button>
      <button id="disabled" disabled>D</button>
    `;
    const snapshot = captureElementSnapshot();
    const svgRef = snapshot.items.find((item) => item.tag === 'svg')!.ref;
    const hiddenRef = snapshot.items.find((item) => item.name === 'H')!.ref;
    const disabledRef = snapshot.items.find((item) => item.name === 'D')!.ref;

    expect((await pressKeyOnElement({ ref: svgRef, key: 'a', waitTimeoutMs: 20 })).reason).toBe(
      'not-focusable',
    );
    expect(await pressKeyOnElement({ ref: hiddenRef, key: 'a', waitTimeoutMs: 20 })).toMatchObject({
      success: false,
      reason: 'hidden',
    });
    const disabled = await pressKeyOnElement({ ref: disabledRef, key: 'a', waitTimeoutMs: 20 });
    expect(disabled.reason).toBe('disabled');
    expect(disabled.error).toContain('未发送键盘事件');
  });

  it('支持 Space/Escape、contenteditable 与 tabindex 元素，并记录事件序列', async () => {
    document.body.innerHTML = `
      <button id="btn">Go</button>
      <div id="edit" contenteditable="true" tabindex="0">Edit</div>
      <div id="plain" contenteditable="false" tabindex="0">Plain</div>
    `;
    const snapshot = captureElementSnapshot();
    const btnRef = snapshot.items.find((item) => item.tag === 'button')!.ref;
    const editRef = snapshot.items.find((item) => item.tag === 'div' && item.name !== 'Plain')!.ref;
    const plainRef = snapshot.items.find((item) => item.name === 'Plain')!.ref;

    const events: string[] = [];
    const btn = document.querySelector('#btn')!;
    btn.addEventListener('keydown', (e) =>
      events.push(`down:${(e as KeyboardEvent).key}:${(e as KeyboardEvent).code}`),
    );
    btn.addEventListener('keypress', () => events.push('press'));
    btn.addEventListener('keyup', () => events.push('up'));

    const space = await pressKeyOnElement({ ref: btnRef, key: 'Space' });
    expect(space.success).toBe(true);
    expect(space.data).toMatchObject({ key: ' ', modifiers: [], escalated: false });
    expect(events).toEqual(['down: :Space', 'press', 'up']);
    events.length = 0;
    expect((await pressKeyOnElement({ ref: btnRef, key: 'Escape' })).success).toBe(true);
    expect(events).toEqual(['down:Escape:Escape', 'up']);

    expect((await pressKeyOnElement({ ref: editRef, key: 'a' })).success).toBe(true);
    expect((await pressKeyOnElement({ ref: plainRef, key: 'Tab' })).success).toBe(true);
  });

  it('聚焦抛错或未获得焦点时返回 not-focusable', async () => {
    document.body.innerHTML = '<button id="btn">Go</button>';
    const btn = document.querySelector('#btn') as HTMLButtonElement;
    const ref = captureElementSnapshot().items[0]!.ref;

    vi.spyOn(btn, 'focus').mockImplementationOnce(() => {
      throw new Error('focus blocked');
    });
    const thrown = await pressKeyOnElement({ ref, key: 'a' });
    expect(thrown.reason).toBe('not-focusable');
    expect(thrown.error).toContain('聚焦失败');

    vi.spyOn(btn, 'focus').mockImplementationOnce(() => {});
    const notFocused = await pressKeyOnElement({ ref, key: 'a' });
    expect(notFocused.reason).toBe('not-focusable');
    expect(notFocused.error).toContain('未能获得焦点');
  });
});

describe('page_press_key 可聚焦特殊分支', () => {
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

  it('isContentEditable 为 true 与 open shadow root 内元素可聚焦发送按键', async () => {
    const edit = document.createElement('div');
    edit.setAttribute('contenteditable', 'true');
    edit.textContent = 'x';
    Object.defineProperty(edit, 'isContentEditable', { value: true, configurable: true });
    document.body.appendChild(edit);
    const editRef = captureElementSnapshot().items.find((item) => item.tag === 'div')!.ref;
    expect((await pressKeyOnElement({ ref: editRef, key: 'a' })).success).toBe(true);

    resetElementSnapshotState();
    document.body.innerHTML = '';
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button id="inner">Inner</button>';
    document.body.appendChild(host);
    const inner = shadow.querySelector('#inner') as HTMLButtonElement;
    const innerRef = captureElementSnapshot().items.find((item) => item.tag === 'button')!.ref;
    expect((await pressKeyOnElement({ ref: innerRef, key: 'Tab' })).success).toBe(true);
    expect(shadow.activeElement).toBe(inner);
  });
});

describe('page_hover content action', () => {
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

  it('触发悬停事件并返回 ref 摘要', async () => {
    document.body.innerHTML = '<button id="menu">菜单</button>';
    const button = document.querySelector('#menu')!;
    const types: string[] = [];
    for (const type of [
      'pointerover',
      'pointerenter',
      'pointermove',
      'mouseover',
      'mouseenter',
      'mousemove',
    ]) {
      button.addEventListener(type, () => types.push(type));
    }
    const ref = captureElementSnapshot().items[0]!.ref;
    const result = await hoverElement({ ref });
    expect(result.success).toBe(true);
    expect(result.data?.ref).toBe(ref);
    expect(types).toEqual(
      expect.arrayContaining([
        'pointerover',
        'pointerenter',
        'mouseover',
        'mouseenter',
        'mousemove',
      ]),
    );
  });

  it('ref 无对应元素/无效/隐藏返回结构化原因', async () => {
    expect((await hoverElement({})).reason).toBe('invalid-ref');
    expect((await hoverElement({ ref: 'bad' })).reason).toBe('no-snapshot');
    document.body.innerHTML = '<button id="hidden" style="display:none">Hidden</button>';
    const ref = captureElementSnapshot().items[0]!.ref;
    expect(await hoverElement({ ref, waitTimeoutMs: 20 })).toMatchObject({
      success: false,
      reason: 'hidden',
    });
  });
});

describe('page_wait content action', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
  });
  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('等待 selector 出现与可见，并在超时时返回 timeout', async () => {
    setTimeout(() => {
      document.body.innerHTML = '<button id="later">Later</button>';
    }, 20);
    const appeared = await waitForCondition({
      selector: '#later',
      condition: 'appear',
      timeoutMs: 500,
    });
    expect(appeared.success).toBe(true);
    expect(appeared.data?.condition).toBe('appear');
    const timedOut = await waitForCondition({
      selector: '#never',
      condition: 'appear',
      timeoutMs: 80,
    });
    expect(timedOut.success).toBe(false);
    expect(timedOut.reason).toBe('timeout');
  });

  it('支持 stable 条件与参数校验', async () => {
    const stable = await waitForCondition({ condition: 'stable', timeoutMs: 1000 });
    expect(stable.success).toBe(true);
    expect((await waitForCondition({ condition: 'bad' })).reason).toBe('invalid-argument');
    expect((await waitForCondition({ condition: 'visible' })).reason).toBe('invalid-argument');
  });

  it('支持 disappear/visible/enabled 与 ref 目标失效判定', async () => {
    document.body.innerHTML =
      '<button id="disabled" disabled>D</button><button id="hidden" style="display:none">H</button>';
    const snapshot = captureElementSnapshot();
    const disabledRef = snapshot.items.find((item) => item.name === 'D')!.ref;
    const hiddenRef = snapshot.items.find((item) => item.name === 'H')!.ref;

    const absent = await waitForCondition({
      selector: '#never',
      condition: 'disappear',
      timeoutMs: 200,
    });
    expect(absent.success).toBe(true);

    const hidden = await waitForCondition({
      selector: '#hidden',
      condition: 'visible',
      timeoutMs: 60,
    });
    expect(hidden.success).toBe(false);
    expect(hidden.reason).toBe('timeout');

    const disabled = await waitForCondition({
      ref: disabledRef,
      condition: 'enabled',
      timeoutMs: 60,
    });
    expect(disabled.success).toBe(false);
    expect(disabled.reason).toBe('timeout');

    const enabledDiv = await waitForCondition({
      ref: hiddenRef,
      condition: 'visible',
      timeoutMs: 60,
    });
    expect(enabledDiv.reason).toBe('timeout');

    document.querySelector('#hidden')!.remove();
    const disappeared = await waitForCondition({
      ref: hiddenRef,
      condition: 'disappear',
      timeoutMs: 200,
    });
    expect(disappeared.success).toBe(true);

    const stale = await waitForCondition({ ref: 's999:0', condition: 'appear', timeoutMs: 200 });
    expect(stale.success).toBe(false);
    expect(stale.reason).toBe('stale-ref');
  });

  it('默认超时 5 秒、上限 30 秒（fake timers）', async () => {
    vi.useFakeTimers();
    try {
      const defaultPromise = waitForCondition({ selector: '#never', condition: 'appear' });
      await vi.advanceTimersByTimeAsync(5100);
      const defaultResult = await defaultPromise;
      expect(defaultResult.success).toBe(false);
      expect(defaultResult.reason).toBe('timeout');
      expect(defaultResult.data?.elapsedMs).toBeGreaterThanOrEqual(5000);

      const cappedPromise = waitForCondition({
        selector: '#never',
        condition: 'appear',
        timeoutMs: 999999,
      });
      await vi.advanceTimersByTimeAsync(30100);
      const capped = await cappedPromise;
      expect(capped.reason).toBe('timeout');
      expect(capped.data?.elapsedMs).toBeLessThan(31000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('默认条件为 appear；enabled 检查 pointer-events', async () => {
    document.body.innerHTML =
      '<button id="ok">OK</button><button id="nope" style="pointer-events: none">No</button>';
    const ok = await waitForCondition({ selector: '#ok', timeoutMs: 200 });
    expect(ok.success).toBe(true);
    expect(ok.data?.condition).toBe('appear');
    const nope = await waitForCondition({ selector: '#nope', condition: 'enabled', timeoutMs: 60 });
    expect(nope.success).toBe(false);
    expect(nope.reason).toBe('timeout');
  });

  it('stable 在 DOM 变更后重新计平静期；MutationObserver 缺失时回退轮询', async () => {
    vi.useFakeTimers();
    try {
      const pending = waitForCondition({ condition: 'stable', timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(100);
      document.body.appendChild(document.createElement('div'));
      await vi.advanceTimersByTimeAsync(60);
      await vi.advanceTimersByTimeAsync(400);
      const result = await pending;
      expect(result.success).toBe(true);
      expect(result.data?.condition).toBe('stable');

      vi.stubGlobal('MutationObserver', undefined);
      const fallbackPromise = waitForCondition({ condition: 'stable', timeoutMs: 500 });
      await vi.advanceTimersByTimeAsync(300);
      const fallback = await fallbackPromise;
      vi.unstubAllGlobals();
      expect(fallback.success).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('page_wait 语义定位（只读）', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  });
  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('按 role + name 等待元素出现/可见', async () => {
    setTimeout(() => {
      document.body.innerHTML = '<button aria-label="稍后出现">x</button>';
    }, 20);
    const appeared = await waitForCondition({
      role: 'button',
      name: '稍后出现',
      condition: 'visible',
      timeoutMs: 500,
    });
    expect(appeared.success).toBe(true);
    expect(appeared.data).toMatchObject({ condition: 'visible' });
  });

  it('语义等待跳过 iframe，可命中 open shadow root 内唯一目标', async () => {
    document.body.innerHTML = '<iframe></iframe><div id="host"></div>';
    const iframe = document.querySelector('iframe')!;
    iframe.contentDocument!.body.innerHTML = '<button aria-label="影子按钮">X</button>';
    const host = document.querySelector('#host')!;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button aria-label="影子按钮">Y</button>';

    const result = await waitForCondition({
      role: 'button',
      name: '影子按钮',
      condition: 'visible',
      timeoutMs: 300,
    });
    expect(result.success).toBe(true);
  });

  it('多个匹配时明确返回 ambiguous-target，不猜测目标', async () => {
    document.body.innerHTML =
      '<button aria-label="保存">A</button><button aria-label="保存">B</button>';
    const result = await waitForCondition({
      role: 'button',
      name: '保存',
      condition: 'appear',
      timeoutMs: 300,
    });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('ambiguous-target');
    expect(result.error).toContain('多个');
  });

  it('零匹配时等待到超时；disappear 在零匹配时满足；参数不完整返回 invalid-argument', async () => {
    const timeout = await waitForCondition({
      role: 'button',
      name: '不存在',
      condition: 'appear',
      timeoutMs: 80,
    });
    expect(timeout.success).toBe(false);
    expect(timeout.reason).toBe('timeout');

    const absent = await waitForCondition({
      role: 'button',
      name: '不存在',
      condition: 'disappear',
      timeoutMs: 200,
    });
    expect(absent.success).toBe(true);

    document.body.innerHTML = '<button aria-label="稍后消失">x</button>';
    setTimeout(() => {
      document.body.innerHTML = '';
    }, 30);
    const disappeared = await waitForCondition({
      role: 'button',
      name: '稍后消失',
      condition: 'disappear',
      timeoutMs: 500,
    });
    expect(disappeared.success).toBe(true);

    expect(
      (await waitForCondition({ role: 'button', condition: 'appear', timeoutMs: 100 })).reason,
    ).toBe('invalid-argument');
    expect(
      (await waitForCondition({ name: '保存', condition: 'appear', timeoutMs: 100 })).reason,
    ).toBe('invalid-argument');
  });
});

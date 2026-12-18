import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';
import { simulateClick } from '../simulate-click';
import { typeIntoElement } from '../type-action';
import { selectElement } from '../select-action';
import { hoverElement } from '../hover-action';
import { pressKeyOnElement } from '../press-key-action';
import { waitForActionable } from '../actionability';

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('页面动作可操作性等待', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  it('等待禁用按钮在超时内变为可用后再点击', async () => {
    document.body.innerHTML = '<button disabled>保存</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    setTimeout(() => {
      (button as HTMLButtonElement).disabled = false;
    }, 40);

    const result = await simulateClick({ ref, waitTimeoutMs: 1000 });

    expect(result.success).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('一直禁用时超时返回 disabled + timeout/elapsedMs 且不点击', async () => {
    document.body.innerHTML = '<button disabled>保存</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    const result = await simulateClick({ ref, waitTimeoutMs: 60 });

    expect(result).toMatchObject({
      success: false,
      reason: 'disabled',
      timeout: true,
    });
    expect(result.elapsedMs).toBeGreaterThanOrEqual(60);
    expect(result.error).toContain('已禁用');
    expect(result.error).toContain('未执行点击');
    expect(click).not.toHaveBeenCalled();
  });

  it('临时遮挡消失后继续点击；永久遮挡超时返回 occluded 且不派发', async () => {
    document.body.innerHTML = '<button>保存</button><div class="mask">加载中</div>';
    const button = document.querySelector('button')!;
    const mask = document.querySelector('.mask')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    let overlayVisible = true;
    (
      document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
    ).elementFromPoint = vi.fn(() => (overlayVisible ? mask : button));
    const ref = captureElementSnapshot().items.find((item) => item.name === '保存')!.ref;

    setTimeout(() => {
      overlayVisible = false;
    }, 40);

    const result = await simulateClick({ ref, waitTimeoutMs: 1000 });
    expect(result.success).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);

    // 新页面 + 永久遮挡
    resetElementSnapshotState();
    document.body.innerHTML = '<button>提交</button><div class="mask">遮罩</div>';
    const button2 = document.querySelector('button')!;
    const mask2 = document.querySelector('.mask')!;
    const click2 = vi.fn();
    button2.addEventListener('click', click2);
    (
      document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
    ).elementFromPoint = vi.fn(() => mask2);
    const ref2 = captureElementSnapshot().items.find((item) => item.name === '提交')!.ref;

    const blocked = await simulateClick({ ref: ref2, waitTimeoutMs: 60 });
    expect(blocked).toMatchObject({ success: false, reason: 'occluded', timeout: true });
    expect(blocked.error).toContain('div.mask');
    expect(click2).not.toHaveBeenCalled();
  });

  it('元素移动期间等待 bbox 连续两帧稳定后再点击', async () => {
    document.body.innerHTML = '<button>移动按钮</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    let clickedAt = 0;
    button.addEventListener('click', () => {
      clickedAt = Date.now();
      click();
    });
    let left = 10;
    let lastMoveAt = 0;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          ...RECT,
          x: left,
          left,
          right: left + 100,
        }) as DOMRect,
    );
    const moves: Array<[number, number]> = [
      [20, 40],
      [50, 60],
      [90, 30],
    ];
    for (const [delay, nextLeft] of moves) {
      setTimeout(() => {
        left = nextLeft;
        lastMoveAt = Date.now();
      }, delay);
    }
    const ref = captureElementSnapshot().items[0]!.ref;

    const result = await simulateClick({ ref, waitTimeoutMs: 1000 });

    expect(result.success).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
    expect(clickedAt).toBeGreaterThanOrEqual(lastMoveAt);
    void button;
  });

  it('等待期间目标身份变化立即失败，不改用同名替代元素', async () => {
    document.body.innerHTML = '<button disabled>存档</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    setTimeout(() => {
      button.textContent = '删除';
    }, 20);

    const start = Date.now();
    const result = await simulateClick({ ref, waitTimeoutMs: 1000 });

    expect(result).toMatchObject({ success: false, reason: 'identity-changed' });
    expect(Date.now() - start).toBeLessThan(500);
    expect(click).not.toHaveBeenCalled();
  });

  it('等待期间原目标移除后返回 detached，不点击同名新元素', async () => {
    document.body.innerHTML = '<button disabled>提交</button>';
    const original = document.querySelector('button')!;
    const originalClick = vi.fn();
    original.addEventListener('click', originalClick);
    const ref = captureElementSnapshot().items[0]!.ref;

    const replacement = document.createElement('button');
    replacement.textContent = '提交';
    const replacementClick = vi.fn();
    replacement.addEventListener('click', replacementClick);

    setTimeout(() => {
      original.remove();
      document.body.append(replacement);
    }, 20);

    const result = await simulateClick({ ref, waitTimeoutMs: 1000 });

    expect(result).toMatchObject({ success: false, reason: 'detached' });
    expect(originalClick).not.toHaveBeenCalled();
    expect(replacementClick).not.toHaveBeenCalled();
  });

  it('后台标签页或缺少 rAF 时用定时器兜底完成等待', async () => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    vi.stubGlobal('requestAnimationFrame', undefined);
    document.body.innerHTML = '<button>后台按钮</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    const result = await simulateClick({ ref, waitTimeoutMs: 300 });

    expect(result.success).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
  });


  it('inert 子树目标等待超时返回 inert 且不派发', async () => {
    document.body.innerHTML = '<div inert><button>Inert 按钮</button></div>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result).toMatchObject({ success: false, reason: 'inert', timeout: true });
    expect(result.error).toContain('inert');
    expect(click).not.toHaveBeenCalled();
  });

  it('遗留点击目标等待期间被移除返回 detached 且标记 legacy', async () => {
    document.body.innerHTML = '<button disabled>遗留按钮</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);

    setTimeout(() => button.remove(), 15);
    const result = await simulateClick({ selector: 'button', waitTimeoutMs: 500 });

    expect(result).toMatchObject({ success: false, reason: 'detached', legacy: true });
    expect(click).not.toHaveBeenCalled();
  });

  it('填写/选择/悬停/按键复用等待超时结构：reason + timeout + elapsedMs 且不派发', async () => {
    document.body.innerHTML = `
      <input type="text" disabled />
      <select disabled><option value="a">A</option></select>
      <button style="pointer-events: none">悬停目标</button>
      <button disabled>按键目标</button>
    `;
    const items = captureElementSnapshot().items;
    const inputRef = items.find((item) => item.tag === 'input')!.ref;
    const selectRef = items.find((item) => item.tag === 'select')!.ref;
    const hoverRef = items.find((item) => item.name === '悬停目标')!.ref;
    const keyRef = items.find((item) => item.name === '按键目标')!.ref;

    const typed = await typeIntoElement({ ref: inputRef, text: 'x', waitTimeoutMs: 20 });
    expect(typed).toMatchObject({ success: false, reason: 'disabled', timeout: true });
    expect(typed.error).toContain('未填写文本');
    expect(typed.elapsedMs).toBeGreaterThanOrEqual(20);

    const selected = await selectElement({ ref: selectRef, value: 'a', waitTimeoutMs: 20 });
    expect(selected).toMatchObject({ success: false, reason: 'disabled', timeout: true });
    expect(selected.error).toContain('未设置选中状态');

    const hovered = await hoverElement({ ref: hoverRef, waitTimeoutMs: 20 });
    expect(hovered).toMatchObject({ success: false, reason: 'pointer-events', timeout: true });
    expect(hovered.error).toContain('未执行悬停');

    const pressed = await pressKeyOnElement({ ref: keyRef, key: 'Tab', waitTimeoutMs: 20 });
    expect(pressed).toMatchObject({ success: false, reason: 'disabled', timeout: true });
    expect(pressed.error).toContain('未发送键盘事件');
    expect(pressed.elapsedMs).toBeGreaterThanOrEqual(20);
  });


  it('密码等敏感字段点击与悬停均硬拒绝且不派发', async () => {
    document.body.innerHTML =
      '<input type="password" /><canvas tabindex="0" aria-label="画布"></canvas>';
    const password = document.querySelector('input')!;
    const canvas = document.querySelector('canvas')!;
    const click = vi.fn();
    password.addEventListener('click', click);
    const itemMap = new Map(captureElementSnapshot().items.map((i) => [i.tag, i.ref]));

    const clicked = await simulateClick({ ref: itemMap.get('input')!, waitTimeoutMs: 200 });
    expect(clicked).toMatchObject({ success: false, reason: 'sensitive-field' });
    expect(click).not.toHaveBeenCalled();

    const hoveredPassword = await hoverElement({ ref: itemMap.get('input')!, waitTimeoutMs: 200 });
    expect(hoveredPassword).toMatchObject({ success: false, reason: 'sensitive-field' });
    const hoveredCanvas = await hoverElement({ ref: itemMap.get('canvas')!, waitTimeoutMs: 200 });
    expect(hoveredCanvas).toMatchObject({ success: false, reason: 'unsupported-interaction' });
    void canvas;
  });

  it('临时只读输入在超时内恢复可编辑后完成填写', async () => {
    document.body.innerHTML = '<input type="text" readonly />';
    const input = document.querySelector('input') as HTMLInputElement;
    const ref = captureElementSnapshot().items[0]!.ref;
    setTimeout(() => {
      input.readOnly = false;
    }, 30);

    const result = await typeIntoElement({ ref, text: '恢复后可写', waitTimeoutMs: 500 });

    expect(result.success).toBe(true);
    expect(input.value).toBe('恢复后可写');
  });

  it('按键目标在超时内变为可聚焦后可发送按键', async () => {
    document.body.innerHTML = '<div role="button">动态聚焦</div>';
    const div = document.querySelector('div')!;
    const keydown = vi.fn();
    div.addEventListener('keydown', keydown);
    const ref = captureElementSnapshot().items[0]!.ref;
    setTimeout(() => {
      div.setAttribute('tabindex', '0');
    }, 30);

    const result = await pressKeyOnElement({ ref, key: 'a', waitTimeoutMs: 500 });

    expect(result.success).toBe(true);
    expect(keydown).toHaveBeenCalledTimes(1);
  });

  it('等待期间并发新快照更新身份不会覆盖动作开始时冻结的身份基线', async () => {
    document.body.innerHTML = '<button disabled>保存</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    setTimeout(() => {
      button.textContent = '删除';
      captureElementSnapshot();
    }, 20);

    const result = await simulateClick({ ref, waitTimeoutMs: 500 });

    expect(result).toMatchObject({ success: false, reason: 'identity-changed' });
    expect(click).not.toHaveBeenCalled();
  });

  it('超过截止时间后才恢复稳定不会派发点击', async () => {
    document.body.innerHTML = '<button>按钮</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = captureElementSnapshot().items[0]!.ref;

    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    setTimeout(() => {
      now = 5_000;
    }, 5);

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result).toMatchObject({ success: false, reason: 'unstable', timeout: true });
    expect(click).not.toHaveBeenCalled();
  });


  it('aria-readonly 控件同样等待并在超时后以 not-editable 失败', async () => {
    document.body.innerHTML = '<div role="textbox" contenteditable="true" aria-readonly="true">x</div>';
    const div = document.querySelector('div')!;
    const ref = captureElementSnapshot().items[0]!.ref;

    const result = await typeIntoElement({ ref, text: '新值', waitTimeoutMs: 20 });

    expect(result).toMatchObject({ success: false, reason: 'not-editable', timeout: true });
    expect(div.textContent).toBe('x');
  });

  it('遗留选择器点击敏感字段也硬拒绝并标记 legacy', async () => {
    document.body.innerHTML = '<input type="password" />';
    const input = document.querySelector('input')!;
    const click = vi.fn();
    input.addEventListener('click', click);

    const result = await simulateClick({ selector: 'input', waitTimeoutMs: 200 });

    expect(result).toMatchObject({ success: false, reason: 'sensitive-field', legacy: true });
    expect(click).not.toHaveBeenCalled();
  });


  it('选择动作等待期间身份变化立即失败且不带 timeout 标记', async () => {
    document.body.innerHTML =
      '<select disabled aria-label="城市"><option value="a">A</option></select>';
    const select = document.querySelector('select')!;
    const ref = captureElementSnapshot().items[0]!.ref;
    setTimeout(() => select.setAttribute('aria-label', '已改名'), 20);

    const result = await selectElement({ ref, value: 'a', waitTimeoutMs: 500 });

    expect(result).toMatchObject({ success: false, reason: 'identity-changed', ref });
    expect(result.timeout).toBeUndefined();
    expect(result.elapsedMs).toBeUndefined();
  });

  it('waitForActionable 缺少目标时返回 invalid-ref', async () => {
    const result = await waitForActionable({ action: 'click' });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result).toMatchObject({ success: false, reason: 'invalid-ref' });
  });

  it('只读输入控件拒绝填写且不修改值', async () => {
    document.body.innerHTML = '<input type="text" readonly value="原值" />';
    const input = document.querySelector('input') as HTMLInputElement;
    const ref = captureElementSnapshot().items[0]!.ref;

    const result = await typeIntoElement({ ref, text: '新值', waitTimeoutMs: 100 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('not-editable');
    expect(input.value).toBe('原值');
    await sleep(0);
  });
});

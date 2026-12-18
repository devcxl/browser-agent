import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';
import { simulateClick } from '../simulate-click';

const DEFAULT_RECT = {
  x: 10,
  y: 10,
  width: 80,
  height: 24,
  top: 10,
  left: 10,
  right: 90,
  bottom: 34,
  toJSON: () => ({}),
} as DOMRect;

function mockLayout(rect: DOMRect = DEFAULT_RECT): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect);
}

function setElementFromPoint(hit: Element | null): void {
  (
    document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
  ).elementFromPoint = vi.fn(() => hit);
}

function firstRef(): string {
  return captureElementSnapshot().items[0]!.ref;
}

describe('page_click by snapshot ref', async () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    mockLayout();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    window.history.replaceState({}, '', '/');
  });

  it('点击 ref 命中的元素并返回 ref 与元素标签', async () => {
    document.body.innerHTML = '<button id="save" class="primary">Save</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    setElementFromPoint(button);
    const ref = firstRef();

    const result = await simulateClick({ ref });

    expect(result).toEqual({
      success: true,
      element: 'button.#save.primary',
      ref,
    });
    expect(click).toHaveBeenCalledTimes(1);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'instant',
      block: 'center',
    });
  });

  it('ref 优先于 selector / text', async () => {
    document.body.innerHTML = `
      <button id="other">Other</button>
      <button id="target">Target</button>
    `;
    const target = document.querySelector('#target') as HTMLElement;
    const click = vi.fn();
    target.addEventListener('click', click);
    setElementFromPoint(target);
    const snapshot = captureElementSnapshot();
    const targetRef = snapshot.items.find((item) => item.name === 'Target')!.ref;

    const result = await simulateClick({ ref: targetRef, selector: '#other', text: 'Other' });

    expect(result.success).toBe(true);
    expect(result.ref).toBe(targetRef);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('环境不支持 elementFromPoint 时跳过遮挡判定（interface 降级）', async () => {
    document.body.innerHTML = '<button>Save</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = firstRef();

    const result = await simulateClick({ ref });

    expect(result.success).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('空白 ref 回退到 selector 定位', async () => {
    document.body.innerHTML = '<button>Save</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);

    const result = await simulateClick({ ref: '   ', selector: 'button' });

    expect(result.success).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('元素在滚动后变为不可见时仍拒绝点击', async () => {
    document.body.innerHTML = '<button>Save</button>';
    const button = document.querySelector('button')!;
    button.scrollIntoView = vi.fn(() => {
      button.style.display = 'none';
    });
    setElementFromPoint(button);
    const ref = firstRef();

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('hidden');
    expect(result.error).toContain('display: none');
  });

  it('没有任何定位参数时返回明确失败', async () => {
    const result = await simulateClick({});

    expect(result.success).toBe(false);
    expect(result.element).toContain('未提供 selector / xpath / text');
  });

  it('被其它元素遮挡时拒绝点击并给出 occluded', async () => {
    document.body.innerHTML = '<button>Save</button><div class="overlay">Mask</div>';
    const button = document.querySelector('button')!;
    const overlay = document.querySelector('.overlay')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    setElementFromPoint(overlay);
    const ref = firstRef();

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('occluded');
    expect(result.error).toContain('div.overlay');
    expect(result.error).toContain('未执行点击');
    expect(click).not.toHaveBeenCalled();
  });

  it('命中位置没有元素时按遮挡处理', async () => {
    document.body.innerHTML = '<button>Save</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    setElementFromPoint(null);
    const ref = firstRef();

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('occluded');
    expect(result.error).toContain('没有命中任何元素');
    expect(click).not.toHaveBeenCalled();
  });

  it('隐藏元素拒绝点击并给出 hidden', async () => {
    document.body.innerHTML = '<button style="display: none">Hidden</button>';
    const ref = firstRef();

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('hidden');
    expect(result.error).toContain('display: none');
  });

  it('禁用元素拒绝点击并给出 disabled', async () => {
    document.body.innerHTML = '<button disabled>Disabled</button>';
    const ref = firstRef();

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('disabled');
    expect(result.error).toContain('已禁用');
  });

  it('祖先 fieldset/aria-disabled 也会拒绝点击', async () => {
    document.body.innerHTML = `
      <fieldset disabled><button id="fieldset">In fieldset</button></fieldset>
      <div aria-disabled="true"><button id="aria">In aria</button></div>
    `;
    const snapshot = captureElementSnapshot();
    const fieldsetRef = snapshot.items.find((item) => item.name === 'In fieldset')!.ref;
    const ariaRef = snapshot.items.find((item) => item.name === 'In aria')!.ref;

    expect((await simulateClick({ ref: fieldsetRef, waitTimeoutMs: 20 })).reason).toBe('disabled');
    expect((await simulateClick({ ref: ariaRef, waitTimeoutMs: 20 })).reason).toBe('disabled');
  });

  it('元素身份原地变化后拒绝旧 ref，不点击替代目标', async () => {
    document.body.innerHTML = '<button>存档</button>';
    const button = document.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);
    const ref = firstRef();

    button.textContent = '删除';
    await new Promise((resolve) => setTimeout(resolve, 0));

    const result = await simulateClick({ ref });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('identity-changed');
    expect(result.error).toContain('请重新快照');
    expect(click).not.toHaveBeenCalled();
  });

  it('pointer-events: none 拒绝点击', async () => {
    document.body.innerHTML = '<button style="pointer-events: none">No pointer</button>';
    const ref = firstRef();

    const result = await simulateClick({ ref, waitTimeoutMs: 20 });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('pointer-events');
    expect(result.error).toContain('pointer-events');
  });

  it('元素被移除后旧 ref 返回 detached，不点击同名/新元素', async () => {
    document.body.innerHTML = '<button id="first">First</button>';
    const first = captureElementSnapshot().items[0]!.ref;
    document.body.innerHTML = '<button id="second">Second</button>';
    const secondClick = vi.fn();
    document.querySelector('button')!.addEventListener('click', secondClick);
    captureElementSnapshot();

    const result = await simulateClick({ ref: first });

    expect(result.success).toBe(false);
    expect(result.reason).toBe('detached');
    expect(result.error).toContain('请重新快照');
    expect(secondClick).not.toHaveBeenCalled();
  });

  it('open shadow root 内的元素可以点击（穿透 host 定位）', async () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button>Shadow button</button>';
    document.body.append(host);

    const button = root.querySelector('button')!;
    const click = vi.fn();
    button.addEventListener('click', click);

    const ref = firstRef();
    setElementFromPoint(host);
    (
      root as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
    ).elementFromPoint = vi.fn(() => button);

    const result = await simulateClick({ ref });

    expect(result.success).toBe(true);
    expect(result.ref).toBe(ref);
    expect(click).toHaveBeenCalledTimes(1);
  });
});

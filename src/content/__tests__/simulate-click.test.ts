import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { simulateClick } from '../simulate-click';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';

describe('simulateClick', async () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    // jsdom 未实现 scrollIntoView，用 spy 观察调用即可；补齐默认布局尺寸供安全检查使用
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 10,
      width: 80,
      height: 24,
      top: 10,
      left: 10,
      right: 90,
      bottom: 34,
      toJSON: () => ({}),
    } as DOMRect);
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('clicks element found by selector and returns its label', async () => {
    document.body.innerHTML = `
      <button id="save-btn" class="primary big">Save</button>
    `;
    const button = document.querySelector('#save-btn') as HTMLButtonElement;
    const mouseover = vi.fn();
    const mousedown = vi.fn();
    const mouseup = vi.fn();
    const click = vi.fn();
    button.addEventListener('mouseover', mouseover);
    button.addEventListener('mousedown', mousedown);
    button.addEventListener('mouseup', mouseup);
    button.addEventListener('click', click);

    const result = await simulateClick({ selector: '#save-btn' });

    expect(result.success).toBe(true);
    expect(result.element).toBe('button.#save-btn.primary.big');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'instant',
      block: 'center',
    });
    expect(mouseover).toHaveBeenCalledTimes(1);
    expect(mousedown).toHaveBeenCalledTimes(1);
    expect(mouseup).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('clicks element found by xpath', async () => {
    document.body.innerHTML = `
      <div class="menu"><a href="#">Settings</a></div>
    `;
    const anchor = document.querySelector('a') as HTMLAnchorElement;
    const click = vi.fn();
    anchor.addEventListener('click', click);

    const result = await simulateClick({ xpath: '//a[contains(text(), "Settings")]' });

    expect(result.success).toBe(true);
    expect(result.element).toBe('a');
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('clicks element matched by exact text among clickable candidates', async () => {
    document.body.innerHTML = `
      <button>Cancel</button>
      <button class="danger">Delete</button>
      <span>Delete all</span>
    `;
    const buttons = document.querySelectorAll('button');
    const click = vi.fn();
    buttons[1]!.addEventListener('click', click);

    const result = await simulateClick({ text: 'Delete' });

    expect(result.success).toBe(true);
    expect(result.element).toBe('button.danger');
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('returns failure with selector hint when selector not found', async () => {
    const result = await simulateClick({ selector: '#nope' });

    expect(result.success).toBe(false);
    expect(result.element).toBe('未找到元素: 选择器 "#nope"');
  });

  it('returns failure with xpath hint when xpath not found', async () => {
    const result = await simulateClick({ xpath: '//missing' });

    expect(result.success).toBe(false);
    expect(result.element).toBe('未找到元素: XPath "//missing"');
  });

  it('returns failure with text hint when text not matched', async () => {
    document.body.innerHTML = '<button>Cancel</button>';
    const result = await simulateClick({ text: 'Non-existent' });

    expect(result.success).toBe(false);
    expect(result.element).toBe('未找到元素: 文本 "Non-existent"');
  });

  it('returns failure hint with xpath when multiple params given but none matches', async () => {
    const result = await simulateClick({ selector: '', xpath: '//gone', text: 'x' });

    expect(result.success).toBe(false);
    expect(result.element).toBe('未找到元素: XPath "//gone"');
  });

  it('returns element label for element with id and no classes', async () => {
    document.body.innerHTML = '<div id="modal">content</div>';

    const result = await simulateClick({ selector: '#modal' });

    expect(result.success).toBe(true);
    expect(result.element).toBe('div.#modal');
  });

  it('遗留 selector 路径同样执行安全检查：禁用/隐藏/遮挡均拒绝', async () => {
    document.body.innerHTML = `
      <button disabled>Disabled</button>
      <button id="hidden" style="display: none">Hidden</button>
      <button id="overlayed">Overlayed</button>
      <div class="overlay">Mask</div>
    `;
    const hidden = await simulateClick({ selector: 'button[disabled]', waitTimeoutMs: 20 });
    expect(hidden.success).toBe(false);
    expect(hidden.reason).toBe('disabled');
    expect(hidden.legacy).toBe(true);

    const hiddenResult = await simulateClick({ selector: '#hidden', waitTimeoutMs: 20 });
    expect(hiddenResult.success).toBe(false);
    expect(hiddenResult.reason).toBe('hidden');

    const overlayed = document.querySelector('#overlayed')!;
    const overlay = document.querySelector('.overlay')!;
    (
      document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
    ).elementFromPoint = vi.fn(() => overlay);
    const occluded = await simulateClick({ selector: '#overlayed', waitTimeoutMs: 20 });
    expect(occluded.success).toBe(false);
    expect(occluded.reason).toBe('occluded');
    void overlayed;
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it('点击事件序列包含 pointer/mouse/focus 与元素中心坐标', async () => {
    document.body.innerHTML = '<button id="target">Go</button>';
    const button = document.querySelector('#target') as HTMLButtonElement;
    const events: Array<{ type: string; event: Event }> = [];
    for (const type of [
      'pointerover',
      'mouseover',
      'pointerenter',
      'mouseenter',
      'pointermove',
      'mousemove',
      'pointerdown',
      'mousedown',
      'focus',
      'pointerup',
      'mouseup',
      'click',
    ]) {
      button.addEventListener(type, (event) => events.push({ type, event }));
    }

    expect((await simulateClick({ selector: '#target' })).success).toBe(true);
    expect(events.map((entry) => entry.type)).toEqual([
      'pointerover',
      'mouseover',
      'pointerenter',
      'mouseenter',
      'pointermove',
      'mousemove',
      'pointerdown',
      'mousedown',
      'focus',
      'pointerup',
      'mouseup',
      'click',
    ]);
    const click = events.find((entry) => entry.type === 'click')!.event as MouseEvent;
    expect(click.clientX).toBe(50);
    expect(click.clientY).toBe(22);
    expect(click.bubbles).toBe(true);
    expect(click.composed).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('returns element label for element without id or classes', async () => {
    document.body.innerHTML = '<li>List item</li>';
    const li = document.querySelector('li') as HTMLLIElement;

    const result = await simulateClick({ text: 'List item' });

    expect(result.success).toBe(true);
    expect(li.tagName.toLowerCase()).toBe('li');
    expect(result.element).toBe('li');
  });

  it('ref 路径也执行高级边界检查；非法 XPath 返回未找到', async () => {
    document.body.innerHTML = '<input id="file" type="file" />';
    const snapshot = captureElementSnapshot();
    const fileRef = snapshot.items.find((item) => item.inputType === 'file')!.ref;
    const file = await simulateClick({ ref: fileRef });
    expect(file).toMatchObject({
      success: false,
      reason: 'file-upload-requires-handover',
      ref: fileRef,
    });
    const badXpath = await simulateClick({ xpath: '//[' });
    expect(badXpath.success).toBe(false);
    expect(badXpath.element).toContain('未找到元素: XPath "//["');
    expect(badXpath.legacy).toBe(true);
  });
});

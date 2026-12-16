import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetElementSnapshotState } from '../element-snapshot';
import {
  dispatchSyntheticClick,
  resolveRefOrFailure,
  validateElementInteraction,
} from '../interaction-utils';

const RECT = {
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

describe('interaction-utils', () => {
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
  });

  it('PointerEvent 不可用时回退 MouseEvent；focus 抛错仍完成点击序列', () => {
    document.body.innerHTML = '<button id="btn">Go</button>';
    const button = document.querySelector('#btn') as HTMLButtonElement;
    const seen: string[] = [];
    for (const type of ['mouseover', 'mousedown', 'mousemove', 'mouseup', 'click']) {
      button.addEventListener(type, () => seen.push(type));
    }
    vi.spyOn(button, 'focus').mockImplementation(() => {
      throw new Error('focus failed');
    });
    vi.stubGlobal('PointerEvent', undefined);
    dispatchSyntheticClick(button);
    expect(seen).toEqual(['mouseover', 'mousemove', 'mousedown', 'mouseup', 'click']);
  });

  it('scrollIntoView 导致元素被隐藏时返回 hidden；elementFromPoint 无命中返回 occluded', () => {
    document.body.innerHTML = '<button id="btn">Go</button>';
    const button = document.querySelector('#btn')!;
    Element.prototype.scrollIntoView = vi.fn(() => {
      button.setAttribute('style', 'display: none');
    });
    const hiddenWithRef = validateElementInteraction(button, 's1:0');
    expect(hiddenWithRef).toMatchObject({ ok: false, reason: 'hidden', ref: 's1:0' });
    button.removeAttribute('style');
    const hiddenNoRef = validateElementInteraction(button);
    expect(hiddenNoRef).toMatchObject({ ok: false, reason: 'hidden' });
    expect((hiddenNoRef as { ref?: string }).ref).toBeUndefined();

    const fresh = document.createElement('button');
    document.body.appendChild(fresh);
    Element.prototype.scrollIntoView = vi.fn();
    (
      document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
    ).elementFromPoint = vi.fn(() => null);
    const occluded = validateElementInteraction(fresh, 's1:1');
    expect(occluded).toMatchObject({ ok: false, reason: 'occluded', ref: 's1:1' });
    expect((occluded as { error: string }).error).toContain('没有命中');
  });

  it('resolveRefOrFailure 透传未快照失败原因', () => {
    const result = resolveRefOrFailure('s1:0');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no-snapshot');
  });
});

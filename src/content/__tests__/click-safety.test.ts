import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { checkOcclusion, getVisibilityIssue, isElementVisible } from '../click-safety';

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

describe('click safety helpers', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(DEFAULT_RECT);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it('脱离文档的元素被判为不可见', () => {
    const button = document.createElement('button');

    expect(getVisibilityIssue(button)).toBe('元素不在文档中');
    expect(isElementVisible(button)).toBe(false);
  });

  it('checkOcclusion 未传 rect 时自行取元素几何信息', () => {
    document.body.innerHTML = '<button>Save</button>';
    const button = document.querySelector('button')!;
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => button;

    expect(checkOcclusion(button)).toEqual({ status: 'clear' });
  });

  it('命中测试穿透 open shadow root，命中宿主内部元素也算通过', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button>Inner</button>';
    document.body.append(host);

    const inner = root.querySelector('button')!;
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => host;
    (root as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => inner;

    expect(checkOcclusion(host)).toEqual({ status: 'clear' });
  });

  it('shadowRoot.elementFromPoint 无结果时回退到宿主', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    document.body.append(host);

    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => host;
    (root as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;

    expect(checkOcclusion(host)).toEqual({ status: 'clear' });
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { scrollPage } from '../scroll-page';
import {
  captureElementSnapshot,
  resetElementSnapshotState,
  resolveSnapshotRef,
} from '../element-snapshot';

describe('scrollPage', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockViewport(scrollY: number, innerHeight: number, totalHeight: number) {
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(scrollY);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(innerHeight);
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: totalHeight,
    });
  }

  it('targetSelector 优先：把元素滚到视口中央', () => {
    document.body.innerHTML = '<div id="target">内容</div>';
    mockViewport(500, 800, 4000);

    const result = scrollPage({ targetSelector: '#target' });

    expect(result.success).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'instant',
      block: 'center',
    });
    expect(result.scrollY).toBe(500);
    expect(result.totalHeight).toBe(4000);
    expect(result.viewportHeight).toBe(800);
  });

  it('targetSelector 未命中时返回失败', () => {
    const result = scrollPage({ targetSelector: '#missing' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('#missing');
  });

  it('top/bottom 直达页顶/页底', () => {
    mockViewport(0, 800, 4000);
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);

    scrollPage({ direction: 'top' });
    expect(scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 0, behavior: 'instant' }),
    );

    scrollPage({ direction: 'bottom' });
    expect(scrollTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ top: 4000, behavior: 'instant' }),
    );

    vi.unstubAllGlobals();
  });

  it('缺省向下滚动一屏（视口高度）', () => {
    mockViewport(0, 800, 4000);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);

    const result = scrollPage({});

    expect(scrollBy).toHaveBeenCalledWith({ top: 800, behavior: 'instant' });
    expect(result.success).toBe(true);
    vi.unstubAllGlobals();
  });

  it('amount 优先于 pages', () => {
    mockViewport(0, 800, 4000);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);

    scrollPage({ direction: 'down', amount: 300, pages: 2 });
    expect(scrollBy).toHaveBeenCalledWith({ top: 300, behavior: 'instant' });

    scrollPage({ direction: 'down', pages: 2 });
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 1600, behavior: 'instant' });

    vi.unstubAllGlobals();
  });

  it('向上滚动为负位移', () => {
    mockViewport(1600, 800, 4000);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);

    scrollPage({ direction: 'up', pages: 1 });

    expect(scrollBy).toHaveBeenCalledWith({ top: -800, behavior: 'instant' });
    vi.unstubAllGlobals();
  });
});

describe('scrollPage 内部滚动容器（ref）', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('ref 指向可滚动元素或后代时选择容器并返回度量', () => {
    document.body.innerHTML = `
      <div id="list" style="overflow-y: auto">
        <button id="item">Item</button>
      </div>
    `;
    const list = document.querySelector('#list') as HTMLElement;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
    list.scrollTop = 0;
    const item = document.querySelector('#item') as HTMLButtonElement;
    Object.defineProperty(item, 'scrollHeight', { configurable: true, value: 20 });
    Object.defineProperty(item, 'clientHeight', { configurable: true, value: 20 });
    const snapshot = captureElementSnapshot();
    const itemRef = snapshot.items.find((entry) => entry.tag === 'button')!.ref;

    const down = scrollPage({ ref: itemRef, direction: 'down', amount: 150 });
    expect(down.success).toBe(true);
    expect(down.container).toContain('div.#list');
    expect(down.scrollTop).toBe(150);
    expect(down.atTop).toBe(false);
    expect(down.atBottom).toBe(false);

    const bottom = scrollPage({ ref: itemRef, direction: 'bottom' });
    expect(bottom.scrollTop).toBe(800);
    expect(bottom.atBottom).toBe(true);
    expect(bottom.scrollHeight).toBe(1000);
    expect(bottom.clientHeight).toBe(200);
  });

  it('ref 失效返回结构化原因；无滚动祖先时回退 window', () => {
    document.body.innerHTML = '<button id="only">Only</button>';
    const snapshot = captureElementSnapshot();
    const ref = snapshot.items[0]!.ref;
    expect(scrollPage({ ref: 's999:0' }).reason).toBe('stale-ref');
    vi.stubGlobal('scrollBy', vi.fn());
    const result = scrollPage({ ref, direction: 'down', amount: 100 });
    vi.unstubAllGlobals();
    expect(result.success).toBe(true);
    expect(result.container).toBeUndefined();
    expect(resolveSnapshotRef(ref).ok).toBe(true);
    Promise.resolve(captureElementSnapshot());
  });

  it('内部容器支持 pages/up/top 与底部度量；无容器时 ref 回退 window 顶/底', () => {
    document.body.innerHTML = `
      <div id="list" style="overflow-y: scroll"><button id="item">Item</button></div>
    `;
    const list = document.querySelector('#list') as HTMLElement;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
    const item = document.querySelector('#item') as HTMLButtonElement;
    Object.defineProperty(item, 'scrollHeight', { configurable: true, value: 20 });
    Object.defineProperty(item, 'clientHeight', { configurable: true, value: 20 });
    const ref = captureElementSnapshot().items.find((entry) => entry.tag === 'button')!.ref;

    const paged = scrollPage({ ref, direction: 'down', pages: 2 });
    expect(paged.scrollTop).toBe(400);
    const up = scrollPage({ ref, direction: 'up', amount: 300 });
    expect(up.scrollTop).toBe(100);
    const top = scrollPage({ ref, direction: 'top' });
    expect(top.scrollTop).toBe(0);
    expect(top.atTop).toBe(true);

    document.body.innerHTML = '<button id="plain">Plain</button>';
    resetElementSnapshotState();
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('scrollBy', vi.fn());
    const plainRef = captureElementSnapshot().items[0]!.ref;
    expect(scrollPage({ ref: plainRef, direction: 'bottom' }).success).toBe(true);
    expect(scrollPage({ ref: plainRef, direction: 'top' }).success).toBe(true);
    expect(scrollPage({ ref: plainRef, direction: 'down', pages: 2 }).success).toBe(true);
    vi.unstubAllGlobals();
  });

  it('scrollTo 可用时调用并同步 scrollTop；Shadow DOM 后代可找到可滚动 host；fallback window 支持 up', () => {
    const host = document.createElement('div');
    host.id = 'host';
    host.setAttribute('style', 'overflow-y: scroll');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button id="inside">Inside</button>';
    document.body.appendChild(host);
    Object.defineProperty(host, 'scrollHeight', { configurable: true, value: 600 });
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 100 });
    const originalScrollTo = (host as unknown as { scrollTo?: unknown }).scrollTo;
    (host as unknown as { scrollTo: (opts: { top: number }) => void }).scrollTo = vi.fn(
      (opts: { top: number }) => {
        host.scrollTop = opts.top;
      },
    );
    const ref = captureElementSnapshot().items.find((item) => item.tag === 'button')!.ref;
    const down = scrollPage({ ref, direction: 'down', amount: 80 });
    expect(down.success).toBe(true);
    expect(down.container).toContain('div.#host');
    expect(down.scrollTop).toBe(80);
    expect((host as unknown as { scrollTo: unknown }).scrollTo).toHaveBeenCalled();
    if (originalScrollTo === undefined) delete (host as unknown as { scrollTo?: unknown }).scrollTo;
    else (host as unknown as { scrollTo?: unknown }).scrollTo = originalScrollTo;

    document.body.innerHTML = '<button id="plain">Plain</button>';
    resetElementSnapshotState();
    vi.stubGlobal('scrollBy', vi.fn());
    vi.stubGlobal('scrollTo', vi.fn());
    const plainRef = captureElementSnapshot().items[0]!.ref;
    expect(scrollPage({ ref: plainRef, direction: 'up', amount: 30 }).success).toBe(true);
    expect(scrollPage({ ref: plainRef, direction: 'down' }).success).toBe(true);
    vi.unstubAllGlobals();

    const missing = scrollPage({ targetSelector: '#nope' });
    expect(missing.reason).toBe('not-found');
  });

  it('无参数调用回退 window 默认向下滚动', () => {
    vi.stubGlobal('scrollBy', vi.fn());
    const result = scrollPage(undefined as never);
    vi.unstubAllGlobals();
    expect(result.success).toBe(true);
    expect(result.scrollTop).toBeGreaterThanOrEqual(0);
  });
});

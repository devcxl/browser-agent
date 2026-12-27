import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatPanel, type ChatPanelOptions } from '../panel';
import { createI18nMock } from '@/test/i18n-mock';
import { extensionOrigin } from '@/shared/extension-url';

vi.stubGlobal('browser', {
  runtime: {
    getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
  },
  i18n: createI18nMock(),
});

const EXTENSION_ORIGIN = extensionOrigin('chrome-extension://test/sidepanel.html');

function setupPanel(
  side: 'left' | 'right' = 'right',
  onStatus?: (state: string, reason?: 'complete' | 'error' | 'abort') => void,
  onClose?: () => void,
  options: ChatPanelOptions = {},
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const panel = new ChatPanel(container, side, onStatus, onClose, options);
  return { container, panel };
}

function dispatchFromIframe(
  iframe: HTMLIFrameElement,
  data: unknown,
  source: Window = iframe.contentWindow as unknown as Window,
  origin: string = EXTENSION_ORIGIN,
) {
  window.dispatchEvent(new MessageEvent('message', { data, source, origin }));
}

function handle(container: HTMLElement, edge: string): HTMLElement {
  return container.querySelector(`.resize-handle[data-edge="${edge}"]`) as HTMLElement;
}

describe('ChatPanel 分支补齐', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('setAnchor 相同锚点提前返回；关闭态换边只更新状态，打开后按新侧定位', () => {
    const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 0 });
    expect(() => panel.setAnchor('right', 0)).not.toThrow();
    expect(container.dataset.ballSide).toBe('right');

    panel.setAnchor('left', 120);
    expect(container.dataset.ballSide).toBe('left');
    expect(container.style.left).toBe('');

    panel.open();
    expect(container.style.left).toBe('86px');
    expect(container.style.top).toBe('116px');
  });

  it('setSize 相同尺寸不生效；同宽不同高生效；关闭后仍按 iframe 存在更新几何', () => {
    const { container, panel } = setupPanel();
    panel.open();
    panel.setSize({ width: 380, height: 640 });
    expect(container.style.width).toBe('380px');
    expect(container.style.height).toBe('640px');

    panel.setSize({ width: 380, height: 500 });
    expect(container.style.width).toBe('380px');
    expect(container.style.height).toBe('500px');

    panel.close();
    container.dispatchEvent(new Event('transitionend'));
    panel.setSize({ width: 420, height: 520 });
    expect(container.style.width).toBe('420px');
    expect(container.style.height).toBe('520px');
    expect(container.style.display).toBe('none');
  });

  it('resetLayout 在未创建 iframe 与关闭但已有 iframe 时均安全', () => {
    const fresh = setupPanel('right', undefined, undefined, {
      panelSize: { width: 500, height: 500 },
    });
    expect(() => fresh.panel.resetLayout()).not.toThrow();
    expect(fresh.container.style.width).toBe('');

    const { container, panel } = setupPanel('right', undefined, undefined, {
      panelSize: { width: 500, height: 500 },
    });
    panel.open();
    panel.close();
    container.dispatchEvent(new Event('transitionend'));
    panel.resetLayout();
    expect(container.style.width).toBe('380px');
    expect(container.style.height).toBe('640px');
  });

  it('未打开时 destroy 安全清理', () => {
    const { container, panel } = setupPanel();
    expect(() => panel.destroy()).not.toThrow();
    expect(panel.isOpen).toBe(false);
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('来自合法来源的消息仍校验 data 形态与 source 字段', () => {
    const { container, panel } = setupPanel();
    panel.open();
    const iframe = container.querySelector('iframe') as HTMLIFrameElement;
    dispatchFromIframe(iframe, null);
    dispatchFromIframe(iframe, 'raw-string');
    dispatchFromIframe(iframe, { source: 'other-source', type: 'close-request' });
    dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'unknown-type' });
    expect(panel.isOpen).toBe(true);
  });

  it('窄视口且球下方空间为 0 时仍安全返回布局', () => {
    const wSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(360);
    const hSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(100);
    const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 20 });
    panel.open();
    expect(container.style.width).toBe('336px');
    expect(container.style.display).toBe('block');
    wSpy.mockRestore();
    hSpy.mockRestore();
  });

  it('极端视口下几何尺寸为 0 时回退解析尺寸，缩放仍可收敛', () => {
    const wSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(0);
    const hSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(10);
    const onSizeChange = vi.fn();
    const { container, panel } = setupPanel('right', undefined, undefined, {
      ballTop: 0,
      onSizeChange,
    });
    panel.open();

    const left = handle(container, 'left');
    left.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 12,
        clientY: 12,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 2, clientY: 12 }),
    );
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    expect(container.style.width).toBe('380px');
    expect(onSizeChange).toHaveBeenCalledWith({ width: 380, height: 420 });
    wSpy.mockRestore();
    hSpy.mockRestore();
  });

  it('缩放守卫：关闭态/非主键/缩放中重复按下均忽略；指针不匹配的 move/up 忽略', () => {
    const onSizeChange = vi.fn();
    const closed = setupPanel('right', undefined, undefined, { onSizeChange });
    handle(closed.container, 'left').dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 558,
        clientY: 300,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 458, clientY: 300 }),
    );
    expect(closed.container.style.width).toBe('');
    expect(onSizeChange).not.toHaveBeenCalled();

    const { container, panel } = setupPanel('right', undefined, undefined, { onSizeChange });
    panel.open();
    const left = handle(container, 'left');

    left.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 2,
        clientX: 558,
        clientY: 300,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 458, clientY: 300 }),
    );
    expect(container.style.width).toBe('380px');

    left.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 558,
        clientY: 300,
      }),
    );
    left.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 558,
        clientY: 300,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 99, clientX: 458, clientY: 300 }),
    );
    expect(container.style.width).toBe('380px');

    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 458, clientY: 300 }),
    );
    expect(container.style.width).toBe('480px');

    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 99 }));
    expect(container.style.width).toBe('480px');

    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    expect(onSizeChange).toHaveBeenCalledTimes(1);
    expect(onSizeChange).toHaveBeenCalledWith({ width: 480, height: 640 });
  });

  it('缩放无尺寸变化时不触发 onSizeChange', () => {
    const onSizeChange = vi.fn();
    const { container, panel } = setupPanel('right', undefined, undefined, { onSizeChange });
    panel.open();
    const left = handle(container, 'left');
    left.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 558,
        clientY: 300,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 558, clientY: 300 }),
    );
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
    expect(onSizeChange).not.toHaveBeenCalled();
    expect(container.style.width).toBe('380px');
  });

  it('pointerId 缺失时缩放收尾仍使用默认 0 释放捕获', () => {
    const onSizeChange = vi.fn();
    const { container, panel } = setupPanel('right', undefined, undefined, { onSizeChange });
    panel.open();
    const left = handle(container, 'left');
    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 558,
      clientY: 300,
    });
    Object.defineProperty(down, 'pointerId', { value: undefined });
    left.dispatchEvent(down);
    const move = new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: undefined,
      clientX: 458,
      clientY: 300,
    });
    Object.defineProperty(move, 'pointerId', { value: undefined });
    window.dispatchEvent(move);
    const up = new PointerEvent('pointerup', { bubbles: true });
    Object.defineProperty(up, 'pointerId', { value: undefined });
    window.dispatchEvent(up);
    expect(container.style.width).toBe('480px');
    expect(onSizeChange).toHaveBeenCalledWith({ width: 480, height: 640 });
  });

  it('缩放中关闭面板会取消缩放并恢复原尺寸', () => {
    const onSizeChange = vi.fn();
    const { container, panel } = setupPanel('right', undefined, undefined, { onSizeChange });
    panel.open();
    const left = handle(container, 'left');
    left.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        button: 0,
        clientX: 558,
        clientY: 300,
      }),
    );
    window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 458, clientY: 300 }),
    );
    expect(container.style.width).toBe('480px');

    panel.close();
    expect(container.style.width).toBe('380px');
    expect(container.style.left).toBe('558px');
    expect(panel.isOpen).toBe(false);
    expect(onSizeChange).not.toHaveBeenCalled();
  });
});

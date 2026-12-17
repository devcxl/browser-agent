import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatPanel, type ChatPanelOptions } from '../panel';
import { createI18nMock } from '@/test/i18n-mock';
import { extensionOrigin } from '@/shared/extension-url';

// browser.runtime.getURL 需要在模块首次加载前准备好。
// widget.ts 通过 vi.mock 隔离并自行 stub browser，panel.ts 直接使用真实全局 browser。
vi.stubGlobal('browser', {
  runtime: {
    getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
  },
  i18n: createI18nMock(),
});

const EXTENSION_ORIGIN = extensionOrigin('chrome-extension://test/sidepanel.html');

/** 创建容器并实例化 ChatPanel（默认右侧） */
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

/** 派发来自 iframe 的协议消息（默认扩展 origin） */
function dispatchFromIframe(
  iframe: HTMLIFrameElement,
  data: Record<string, unknown> | string,
  source: Window = iframe.contentWindow as unknown as Window,
  origin: string = EXTENSION_ORIGIN,
) {
  window.dispatchEvent(new MessageEvent('message', { data, source, origin }));
}

describe('ChatPanel', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('状态与幂等', () => {
    it('初始 isOpen 为 false', () => {
      const { panel } = setupPanel();
      expect(panel.isOpen).toBe(false);
    });

    it('open() 打开面板：isOpen=true、display=block、生成 iframe 并设置浮卡定位', () => {
      const { container, panel } = setupPanel();
      panel.open();

      expect(panel.isOpen).toBe(true);
      expect(container.style.display).toBe('block');
      expect(container.querySelector('iframe')).not.toBeNull();

      // 浮卡：固定定位、圆角阴影由 CSS 提供，JS 只负责位置与尺寸
      expect(container.style.position).toBe('fixed');
      // 必须低于 .float-btn（2147483647），否则悬浮球无法作为收起入口
      expect(container.style.zIndex).toBe('2147483646');
      expect(container.style.width).toBe('380px');
      expect(container.style.height).toBe('640px');
      // 默认球在右（top=0）：浮窗贴球左侧（1024 - 12 - 60 - 14 - 380 = 558），顶部夹在 12px 边距
      expect(container.style.left).toBe('558px');
      expect(container.style.top).toBe('12px');
      expect(container.style.right).toBe('auto');
      expect(container.style.bottom).toBe('auto');
      expect(container.classList.contains('open')).toBe(true);
    });

    it('open() 幂等：重复调用不会创建多个 iframe，也不会覆盖滑入动画状态', () => {
      const { container, panel } = setupPanel();
      panel.open();
      panel.open();
      panel.open();

      expect(panel.isOpen).toBe(true);
      expect(container.querySelectorAll('iframe').length).toBe(1);
    });

    it('toggle()：关闭态打开，打开态关闭', () => {
      const { panel } = setupPanel();
      panel.toggle();
      expect(panel.isOpen).toBe(true);

      panel.toggle();
      expect(panel.isOpen).toBe(false);
    });

    it('close() 幂等：未打开时 close 无副作用', () => {
      const { container, panel } = setupPanel();
      panel.close();
      expect(panel.isOpen).toBe(false);
      expect(container.style.display).toBe('');
      expect(container.style.transform).toBe('');

      panel.close();
      expect(panel.isOpen).toBe(false);
    });

    it('close() 移除打开态，动画结束后隐藏 display=none', () => {
      const { container, panel } = setupPanel('left');
      panel.open();
      expect(container.classList.contains('open')).toBe(true);

      panel.close();
      expect(panel.isOpen).toBe(false);
      expect(container.classList.contains('open')).toBe(false);
      // 尚未触发 transitionend，面板仍可见
      expect(container.style.display).toBe('block');

      // 触发动画结束 → 隐藏
      container.dispatchEvent(new Event('transitionend'));
      expect(container.style.display).toBe('none');
    });

    it('close() 关闭后 isOpen=false，重复 close 保持无副作用', () => {
      const { container, panel } = setupPanel('right');
      panel.open();

      panel.close();
      expect(panel.isOpen).toBe(false);
      expect(container.classList.contains('open')).toBe(false);

      // 重复 close 不再改变样式
      panel.close();
      expect(container.classList.contains('open')).toBe(false);
      expect(container.style.display).toBe('block');
    });

    it('close() 在 transitionend 缺席时仍靠兑底定时器隐藏面板', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();

      panel.close();
      expect(container.style.display).toBe('block');

      // 无头环境/无合成帧时不会派发 transitionend；不能因此卡在可见状态
      vi.advanceTimersByTime(400);
      expect(container.style.display).toBe('none');
    });

    it('close() 后紧接 open() 不被待触发的兑底隐藏（快速开合）', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();

      panel.close();
      panel.open();

      // 券底定时器应已被取消，面板保持可见
      vi.advanceTimersByTime(400);
      expect(container.style.display).toBe('block');
      expect(panel.isOpen).toBe(true);
    });

    it('close() 后紧接 open()，上一轮的 transitionend 不会隐藏新打开的面板', () => {
      const { container, panel } = setupPanel();
      panel.open();

      panel.close();
      panel.open();
      // 上一轮 close 的 transitionend 监听必须已移除
      container.dispatchEvent(new Event('transitionend'));

      expect(container.style.display).toBe('block');
      expect(panel.isOpen).toBe(true);
    });

    it('prefers-reduced-motion: reduce 时关闭立即隐藏，不等待过渡', () => {
      const original = window.matchMedia;
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn((query: string) => ({
          matches: query.includes('prefers-reduced-motion: reduce'),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(() => false),
        })),
      });

      try {
        const { container, panel } = setupPanel();
        panel.open();
        panel.close();

        expect(panel.isOpen).toBe(false);
        expect(container.style.display).toBe('none');
      } finally {
        if (original === undefined) {
          Reflect.deleteProperty(window, 'matchMedia');
        } else {
          window.matchMedia = original;
        }
      }
    });

    it('destroy() 清理待触发的兑底定时器', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();
      panel.close();

      panel.destroy();
      vi.advanceTimersByTime(400);

      // destroy 后定时器不应再操作已销毁的容器
      expect(panel.isOpen).toBe(false);
      expect(container.querySelector('iframe')).toBeNull();
    });
  });

  describe('面板尺寸与边框缩放', () => {
    it('未传尺寸时默认 380×640', () => {
      const { container, panel } = setupPanel();
      panel.open();
      expect(container.style.width).toBe('380px');
      expect(container.style.height).toBe('640px');
    });

    it('构造传入 panelSize → open 时应用该尺寸', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, {
        panelSize: { width: 500, height: 600 },
      });
      panel.open();
      expect(container.style.width).toBe('500px');
      expect(container.style.height).toBe('600px');
    });

    it('尺寸归一化：宽 340–560，高不低于 420；非法值回退默认', () => {
      const low = setupPanel('right', undefined, undefined, {
        panelSize: { width: 100, height: 100 },
      });
      low.panel.open();
      expect(low.container.style.width).toBe('340px');
      expect(low.container.style.height).toBe('420px');

      const high = setupPanel('right', undefined, undefined, {
        panelSize: { width: 1000, height: 1000 },
      });
      high.panel.open();
      expect(high.container.style.width).toBe('560px');
      // 1024×768 下高度上限为 768 - 24 = 744
      expect(high.container.style.height).toBe('744px');

      const invalid = setupPanel('right', undefined, undefined, {
        panelSize: { width: Number.NaN, height: 600 },
      });
      invalid.panel.open();
      expect(invalid.container.style.width).toBe('380px');
      expect(invalid.container.style.height).toBe('640px');
    });

    it('视口宽度不足时按视口减去两侧 12px 收敛', () => {
      const spy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400);
      const { container, panel } = setupPanel('right', undefined, undefined, {
        panelSize: { width: 560, height: 640 },
      });
      panel.open();
      expect(container.style.width).toBe('376px');
      spy.mockRestore();
    });

    it('setSize() 只更新容器样式，不重建 iframe', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe');

      panel.setSize({ width: 480, height: 500 });

      expect(container.style.width).toBe('480px');
      expect(container.style.height).toBe('500px');
      expect(container.querySelector('iframe')).toBe(iframe);
      expect(container.querySelectorAll('iframe').length).toBe(1);
    });

    it('setSize() 在面板首次打开前生效', () => {
      const { container, panel } = setupPanel();
      panel.setSize({ width: 460, height: 520 });
      // 尚未创建 iframe，不触碰 DOM
      expect(container.style.width).toBe('');

      panel.open();
      expect(container.style.width).toBe('460px');
      expect(container.style.height).toBe('520px');
    });

    it('setSize() 经过归一化与视口上限；传 undefined 恢复默认', () => {
      const { container, panel } = setupPanel();
      panel.open();

      panel.setSize({ width: 2000, height: 1000 });
      expect(container.style.width).toBe('560px');
      expect(container.style.height).toBe('744px');

      panel.setSize(undefined);
      expect(container.style.width).toBe('380px');
      expect(container.style.height).toBe('640px');

      const spy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(500);
      panel.setSize({ width: 560, height: 640 });
      // 视口 500 放不下 560+球：优先压缩到并排上限 500-24-60-14=402（不低于 340）
      expect(container.style.width).toBe('402px');
      spy.mockRestore();
    });

    it('球在右时仅允许左/上/下及左侧角缩放；向右拖左边界扩大宽度且右缘固定', () => {
      const onSizeChange = vi.fn();
      const { container, panel } = setupPanel('right', undefined, undefined, {
        ballTop: 0,
        onSizeChange,
      });
      panel.open();
      const leftHandle = container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;
      const rightHandle = container.querySelector(
        '.resize-handle[data-edge="right"]',
      ) as HTMLElement;

      // 右侧（贴球侧）handle 不响应
      rightHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          clientX: 1012,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 900, clientY: 300 }),
      );
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      expect(container.style.width).toBe('380px');

      // 左边界向左拖 100px：宽度 480，右缘保持 938 → left=458
      leftHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          button: 0,
          clientX: 558,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: 458, clientY: 300 }),
      );
      expect(container.style.width).toBe('480px');
      expect(container.style.left).toBe('458px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));

      expect(onSizeChange).toHaveBeenCalledWith({ width: 480, height: 640 });
    });

    it('球在左时仅允许右/上/下及右侧角缩放；向右拖右边界扩大宽度且左缘固定', () => {
      const onSizeChange = vi.fn();
      const { container, panel } = setupPanel('left', undefined, undefined, {
        ballTop: 0,
        onSizeChange,
      });
      panel.open();
      expect(container.dataset.ballSide).toBe('left');
      // 球贴左边距 12–72，浮窗在球右侧留 14px 间距 → left=86
      expect(container.style.left).toBe('86px');

      const leftHandle = container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;
      const rightHandle = container.querySelector(
        '.resize-handle[data-edge="right"]',
      ) as HTMLElement;

      // 左侧（贴球侧）handle 不响应
      leftHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          clientX: 12,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 120, clientY: 300 }),
      );
      expect(container.style.width).toBe('380px');

      rightHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          button: 0,
          clientX: 466,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: 516, clientY: 300 }),
      );
      expect(container.style.width).toBe('430px');
      expect(container.style.left).toBe('86px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));
      expect(onSizeChange).toHaveBeenCalledWith({ width: 430, height: 640 });
    });

    it('缩放遵守宽 340–560、高 420–viewportHeight-24 边界', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 0 });
      panel.open();

      const leftHandle = container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;
      const topHandle = container.querySelector(
        '.resize-handle[data-edge="top"]',
      ) as HTMLElement;
      const bottomHandle = container.querySelector(
        '.resize-handle[data-edge="bottom"]',
      ) as HTMLElement;

      // 左边界向右缩到最小 340
      leftHandle.dispatchEvent(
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
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 900, clientY: 300 }),
      );
      expect(container.style.width).toBe('340px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));

      // 左边界向左拖超过最大 560
      leftHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          button: 0,
          clientX: 598,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: -500, clientY: 300 }),
      );
      expect(container.style.width).toBe('560px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));

      // 下边界向下拖到视口上限 744，再从上边界压回最小高度 420
      bottomHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 3,
          button: 0,
          clientX: 800,
          clientY: 652,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 3, clientX: 800, clientY: 900 }),
      );
      expect(container.style.height).toBe('744px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }));

      topHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 4,
          button: 0,
          clientX: 800,
          clientY: 12,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 4, clientX: 800, clientY: 900 }),
      );
      expect(container.style.height).toBe('420px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 4 }));
    });

    it('pointercancel 与 lostpointercapture 取消本次缩放并恢复原尺寸', () => {
      const onSizeChange = vi.fn();
      const { container, panel } = setupPanel('right', undefined, undefined, {
        ballTop: 0,
        onSizeChange,
      });
      panel.open();
      const leftHandle = container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;

      leftHandle.dispatchEvent(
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
      window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 }));
      expect(container.style.width).toBe('380px');
      expect(container.style.left).toBe('558px');
      expect(onSizeChange).not.toHaveBeenCalled();

      leftHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          button: 0,
          clientX: 558,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: 458, clientY: 300 }),
      );
      leftHandle.dispatchEvent(new Event('lostpointercapture'));
      expect(container.style.width).toBe('380px');
      expect(onSizeChange).not.toHaveBeenCalled();
    });

    it('双击边框触发重置布局回调；未提供回调时自行恢复默认尺寸', () => {
      const onResetLayout = vi.fn();
      const first = setupPanel('right', undefined, undefined, {
        panelSize: { width: 500, height: 500 },
        onResetLayout,
      });
      first.panel.open();
      const handle = first.container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      expect(onResetLayout).toHaveBeenCalledOnce();

      const second = setupPanel('right', undefined, undefined, {
        panelSize: { width: 500, height: 500 },
      });
      second.panel.open();
      const border = second.container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;
      border.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      expect(second.container.style.width).toBe('380px');
      expect(second.container.style.height).toBe('640px');
    });

    it('球换边后 handle 方向随之切换', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 0 });
      panel.open();
      expect(container.dataset.ballSide).toBe('right');

      panel.setAnchor('left', 0);
      expect(container.dataset.ballSide).toBe('left');

      // 换边后原左边界（贴球侧）不再响应，右边界可向外扩
      const leftHandle = container.querySelector(
        '.resize-handle[data-edge="left"]',
      ) as HTMLElement;
      const rightHandle = container.querySelector(
        '.resize-handle[data-edge="right"]',
      ) as HTMLElement;
      const widthBefore = container.style.width;
      leftHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          button: 0,
          clientX: 12,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 120, clientY: 300 }),
      );
      expect(container.style.width).toBe(widthBefore);
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));

      rightHandle.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 2,
          button: 0,
          clientX: 466,
          clientY: 300,
        }),
      );
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 2, clientX: 494, clientY: 300 }),
      );
      expect(container.style.width).toBe('408px');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));
    });
  });

  describe('球窗定位与窄屏避让', () => {
    it('球在右 top=200：浮窗贴球左侧并保持 380×640，顶部受 12px 边距收敛', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 200 });
      panel.open();

      // 球 952–1012；浮窗右缘 938（间距 14），左 558；球中心 230 在上半区对齐球顶 200，再夹到最大 top 116
      expect(container.style.left).toBe('558px');
      expect(container.style.top).toBe('116px');
      expect(container.style.width).toBe('380px');
      expect(container.style.height).toBe('640px');
    });

    it('球在左时浮窗贴在球右侧并保持完整尺寸', () => {
      const { container, panel } = setupPanel('left', undefined, undefined, { ballTop: 200 });
      panel.open();

      expect(container.style.left).toBe('86px');
      expect(container.style.top).toBe('116px');
      expect(container.style.height).toBe('640px');
    });

    it('窄屏且球靠近顶部时缩小卡片并下移，保留完整头部', () => {
      const widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(360);
      const heightSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(480);
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 20 });
      panel.open();

      // 球 20–80；标题栏整体在球下方
      expect(container.style.top).toBe('92px');
      expect(container.style.height).toBe('376px');
      expect(container.style.width).toBe('336px');

      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });

    it('窄屏球在中部时保留完整高度，只让球覆盖消息区而非标题栏', () => {
      const widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(360);
      const heightSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(480);
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 200 });
      panel.open();

      expect(container.style.top).toBe('12px');
      expect(container.style.height).toBe('456px');

      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });

    it('已打开时悬浮球换边，卡片随即贴到另一侧且不重建会话', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 0 });
      panel.open();
      const iframe = container.querySelector('iframe');
      expect(container.style.left).toBe('558px');
      panel.setAnchor('left', 0);
      expect(container.style.left).toBe('86px');
      expect(container.querySelector('iframe')).toBe(iframe);
    });

    it('加宽后重新贴球收敛位置，避免右缘越出视口', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 0 });
      panel.open();

      panel.setSize({ width: 560, height: 640 });

      // 球 952–1012；浮窗右缘保持 938 → 左 378
      expect(container.style.width).toBe('560px');
      expect(container.style.left).toBe('378px');
    });
  });

  describe('懒加载 iframe', () => {
    it('首次 open 注入 iframe，src 指向 sidepanel.html?embedded=1，含 sandbox/allow 属性', () => {
      const { container, panel } = setupPanel();
      // 构造前不应存在 iframe
      expect(container.querySelector('iframe')).toBeNull();

      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      expect(iframe).not.toBeNull();
      expect(iframe.src).toBe('chrome-extension://test/sidepanel.html?embedded=1');
      expect(iframe.getAttribute('title')).toBe('AI 助手');
      expect(iframe.getAttribute('sandbox')).toContain('allow-scripts');
      expect(iframe.getAttribute('allow')).toContain('clipboard-read');
      expect(iframe.getAttribute('allow')).toContain('microphone');
      expect(iframe.getAttribute('allow')).toContain('on-device-speech-recognition');
    });

    it('携带标签令牌时把令牌拼进地址，供 iframe 跨站后认领同一标签会话', () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const panel = new ChatPanel(container, 'right', undefined, undefined, {
        sessionToken: 'tab-token',
      });

      panel.open();

      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      expect(iframe.src).toBe('chrome-extension://test/sidepanel.html?embedded=1&ws=tab-token');
      expect(new URL(iframe.src).searchParams.get('embedded')).toBe('1');
    });

    it('token 变更后 markReloadOnNextOpen：下次打开重建 iframe 从存储重载', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const first = container.querySelector('iframe') as HTMLIFrameElement;
      panel.markReloadOnNextOpen();
      panel.close();
      container.dispatchEvent(new Event('transitionend'));
      panel.open();
      const second = container.querySelector('iframe') as HTMLIFrameElement;
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      expect(container.querySelectorAll('iframe')).toHaveLength(1);
      // 旧消息监听已移除：旧 iframe 的 source 伪造 close-request 不再影响新面板
      panel.destroy();
    });

    it('未打开时 markReloadOnNextOpen 不影响首次创建 iframe', () => {
      const { container, panel } = setupPanel();
      panel.markReloadOnNextOpen();
      panel.open();
      expect(container.querySelectorAll('iframe')).toHaveLength(1);
      panel.destroy();
    });

    it('iframe 填满容器样式（width/height/border）', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      expect(iframe.style.width).toBe('100%');
      expect(iframe.style.height).toBe('100%');
      // jsdom 无法按 shorthandle 序列化 border:none，回退断言 border-style
      expect(iframe.style.borderStyle).toBe('none');
    });
  });

  describe('宿主信息同步', () => {
    it('iframe load 后向 iframe 发送 host-info（仅主机名与能力位）', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const post = vi.spyOn(iframe.contentWindow!, 'postMessage');

      iframe.dispatchEvent(new Event('load'));

      expect(post).toHaveBeenCalledWith(
        {
          source: 'ba-floating-widget',
          type: 'host-info',
          hostname: window.location.hostname,
        },
        EXTENSION_ORIGIN,
      );
    });

    it('打开已加载的面板时重新同步 host-info（页面可能在关闭期间导航）', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      iframe.dispatchEvent(new Event('load'));
      panel.close();
      container.dispatchEvent(new Event('transitionend'));

      const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
      panel.open();

      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'host-info' }),
        EXTENSION_ORIGIN,
      );
    });

    it('收到 host-info-request 时回复 host-info（避免 iframe 挂载晚于 load 消息）', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const post = vi.spyOn(iframe.contentWindow!, 'postMessage');

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'host-info-request',
      });

      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'host-info',
          hostname: window.location.hostname,
        }),
        EXTENSION_ORIGIN,
      );
    });

    it('伪造 origin 的 host-info-request 不会收到宿主信息（frame 被导航后防护）', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const post = vi.spyOn(iframe.contentWindow!, 'postMessage');

      dispatchFromIframe(
        iframe,
        { source: 'ba-floating-widget', type: 'host-info-request' },
        iframe.contentWindow as unknown as Window,
        'https://evil.example',
      );

      expect(post).not.toHaveBeenCalled();
    });
  });

  describe('标题栏拖动', () => {
    it('start/move 按屏幕坐标移动卡片，end 只做收敛', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 200 });
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'start',
        screenX: 800,
        screenY: 300,
      });
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'move',
        screenX: 700,
        screenY: 250,
      });

      expect(container.style.left).toBe('458px');
      expect(container.style.top).toBe('66px');

      // end 只收敛，不使用坐标
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'end',
        screenX: 0,
        screenY: 0,
      });
      expect(container.style.left).toBe('458px');
      expect(container.style.top).toBe('66px');
    });

    it('拖动被视口边界收敛，标题栏不会移出视口', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 200 });
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'start',
        screenX: 800,
        screenY: 300,
      });
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'move',
        screenX: -5000,
        screenY: -5000,
      });
      expect(container.style.left).toBe('12px');
      expect(container.style.top).toBe('12px');

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'move',
        screenX: 5000,
        screenY: 5000,
      });
      // 1024 - 380 - 12 = 632；768 - 640 - 12 = 116
      expect(container.style.left).toBe('632px');
      expect(container.style.top).toBe('116px');
    });

    it('没有 start 的 move 被忽略', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const beforeLeft = container.style.left;

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'move',
        screenX: 100,
        screenY: 100,
      });

      expect(container.style.left).toBe(beforeLeft);
    });

    it('非有限坐标/未知阶段/伪造来源被忽略', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const before = { left: container.style.left, top: container.style.top };

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'start',
        screenX: 1,
        screenY: 1,
      });
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'move',
        screenX: Number.NaN,
        screenY: 2,
      });
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'explode',
        screenX: 2,
        screenY: 2,
      });
      dispatchFromIframe(
        iframe,
        { source: 'ba-floating-widget', type: 'panel-drag', phase: 'move', screenX: 2, screenY: 2 },
        window as unknown as Window,
      );

      expect(container.style.left).toBe(before.left);
      expect(container.style.top).toBe(before.top);
    });

    it('窗口缩小时 resize 重新收敛尺寸与位置', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, { ballTop: 200 });
      panel.open();
      const widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(360);
      const heightSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(480);

      window.dispatchEvent(new Event('resize'));

      // 360 - 24 = 336；480 - 24 = 456
      expect(container.style.width).toBe('336px');
      expect(container.style.height).toBe('456px');
      expect(container.style.left).toBe('12px');
      expect(container.style.top).toBe('12px');

      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });
  });

  describe('load 事件与超时降级', () => {
    it('iframe load 事件清除超时：之后不再触发降级提示', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      // load 到达 → 清除超时定时器
      iframe.dispatchEvent(new Event('load'));
      vi.advanceTimersByTime(6000);
      expect(container.textContent).not.toContain('加载失败，请稍后重试');
      expect(container.querySelectorAll('div:not(.resize-handle)').length).toBe(0);
    });

    it('超时未加载时降级：插入错误提示并标记 loaded，仅一次', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();

      // 仅推进 4999ms：尚未到超时，无降级提示
      vi.advanceTimersByTime(4999);
      expect(container.querySelectorAll('div:not(.resize-handle)').length).toBe(0);

      vi.advanceTimersByTime(1);
      expect(container.textContent).toContain('加载失败，请稍后重试');

      // 再次推进不会重复插入（loaded 已被标记）
      vi.advanceTimersByTime(LOAD_TIMEOUT_GUARD);
      expect(container.querySelectorAll('div:not(.resize-handle)').length).toBe(1);
    });

    it('destroy 清除超时定时器：destroy 后超时不再降级', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();
      panel.destroy();

      vi.advanceTimersByTime(6000);
      expect(container.querySelector('div')).toBeNull();
    });
  });

  describe('window message 处理', () => {
    it('收到合法 close-request（source=iframe.contentWindow）时关闭面板', () => {
      const { container, panel } = setupPanel();
      panel.open();
      expect(panel.isOpen).toBe(true);

      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const cw = iframe.contentWindow as unknown;
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'ba-floating-widget', type: 'close-request' },
          source: cw as Window,
          origin: EXTENSION_ORIGIN,
        }),
      );
      expect(panel.isOpen).toBe(false);
    });

    it('忽略伪造 origin 的协议消息（iframe 被导航到非扩展页面后防护）', () => {
      const onStatus = vi.fn();
      const { container, panel } = setupPanel('right', onStatus);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const cw = iframe.contentWindow as unknown;
      const before = { left: container.style.left, top: container.style.top };

      // 同一个 contentWindow，但文档 origin 已不是扩展页面
      const dispatchForged = (data: Record<string, unknown>) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: cw as Window,
            origin: 'https://evil.example',
          }),
        );

      dispatchForged({ source: 'ba-floating-widget', type: 'close-request' });
      dispatchForged({ source: 'ba-floating-widget', type: 'status', state: 'running' });
      dispatchForged({
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'start',
        screenX: 10,
        screenY: 10,
      });
      dispatchForged({ source: 'ba-floating-widget', type: 'host-info-request' });

      expect(panel.isOpen).toBe(true);
      expect(onStatus).not.toHaveBeenCalled();
      expect(container.style.left).toBe(before.left);
      expect(container.style.top).toBe(before.top);
    });

    it('收到合法 status 消息时用 state 调用 onStatus，且不关闭面板', () => {
      const onStatus = vi.fn();
      const { container, panel } = setupPanel('right', onStatus);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'status',
        state: 'running',
      });

      expect(onStatus).toHaveBeenCalledOnce();
      expect(onStatus).toHaveBeenCalledWith('running', undefined);
      expect(panel.isOpen).toBe(true);
    });

    it('status 消息携带的合法 reason 透传给 onStatus', () => {
      const onStatus = vi.fn();
      const { container, panel } = setupPanel('right', onStatus);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'status',
        state: 'idle',
        reason: 'error',
      });
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'status',
        state: 'idle',
        reason: 'complete',
      });

      expect(onStatus).toHaveBeenNthCalledWith(1, 'idle', 'error');
      expect(onStatus).toHaveBeenNthCalledWith(2, 'idle', 'complete');
    });

    it('未知 reason 被忽略，按缺省（complete）处理', () => {
      const onStatus = vi.fn();
      const { container, panel } = setupPanel('right', onStatus);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'status',
        state: 'idle',
        reason: 'exploded',
      });

      expect(onStatus).toHaveBeenCalledWith('idle', undefined);
    });

    it('close-request 关闭面板时触发 onClose', () => {
      const onClose = vi.fn();
      const { container, panel } = setupPanel('right', undefined, onClose);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'close-request' });

      expect(onClose).toHaveBeenCalledOnce();
      expect(panel.isOpen).toBe(false);
    });

    it('close() 触发 onClose；open() 与重复 close 不触发', () => {
      const onClose = vi.fn();
      const { panel } = setupPanel('right', undefined, onClose);

      panel.open();
      expect(onClose).not.toHaveBeenCalled();

      panel.close();
      expect(onClose).toHaveBeenCalledOnce();

      panel.close();
      expect(onClose).toHaveBeenCalledOnce();
    });

    it('忽略伪造来源的 status 消息', () => {
      const onStatus = vi.fn();
      const { container, panel } = setupPanel('right', onStatus);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      // event.source 不是我们的 iframe.contentWindow
      dispatchFromIframe(
        iframe,
        { source: 'ba-floating-widget', type: 'status', state: 'running' },
        window as unknown as Window,
      );

      expect(onStatus).not.toHaveBeenCalled();
    });

    it('忽略未知 type、非字符串/空 state 的 status 消息', () => {
      const onStatus = vi.fn();
      const { container, panel } = setupPanel('right', onStatus);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'other', state: 'running' });
      dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'status', state: 42 });
      dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'status', state: '' });
      dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'status' });

      expect(onStatus).not.toHaveBeenCalled();
    });

    it('未注入 onStatus 时 status 消息被安全忽略', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      expect(() =>
        dispatchFromIframe(iframe, { source: 'ba-floating-widget', type: 'status', state: 'idle' }),
      ).not.toThrow();
      expect(panel.isOpen).toBe(true);
    });

    it('忽略非 iframe source 的消息', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const cw = iframe.contentWindow as unknown;

      // source 不匹配（真实 window 而非 iframe.contentWindow）
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'ba-floating-widget', type: 'close-request' },
          source: window as unknown as Window,
        }),
      );
      expect(panel.isOpen).toBe(true);

      // data 非对象 / source 字段不匹配
      window.dispatchEvent(new MessageEvent('message', { data: 'foo', source: cw as Window }));
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'other-source', type: 'close-request' },
          source: cw as Window,
        }),
      );
      expect(panel.isOpen).toBe(true);
    });

    it('message 事件透传：非 close-request 类型不触发关闭', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;
      const cw = iframe.contentWindow as unknown;

      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'ba-floating-widget', type: 'other' },
          source: cw as Window,
        }),
      );
      expect(panel.isOpen).toBe(true);
    });
  });

  describe('destroy / cleanup', () => {
    it('destroy 移除 iframe 并清理 window message 监听', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');

      const { container, panel } = setupPanel();
      panel.open();
      const messageAdds = addSpy.mock.calls.filter((c) => c[0] === 'message').length;
      expect(messageAdds).toBe(1);

      panel.destroy();
      expect(container.querySelector('iframe')).toBeNull();
      expect(panel.isOpen).toBe(false);

      const messageRemoves = removeSpy.mock.calls.filter((c) => c[0] === 'message').length;
      expect(messageRemoves).toBe(messageAdds);

      // destroy 后再触发消息（无任何监听）不会抛错
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { source: 'ba-floating-widget', type: 'close-request' },
          source: window as unknown as Window,
        }),
      );
      addSpy.mockRestore();
      removeSpy.mockRestore();
    });

    it('destroy 后再次 open 可重新初始化（新 iframe）', () => {
      const { container, panel } = setupPanel();
      panel.open();
      expect(container.querySelectorAll('iframe').length).toBe(1);

      panel.destroy();
      panel.open();
      expect(container.querySelectorAll('iframe').length).toBe(1);
      expect(panel.isOpen).toBe(true);
    });
  });
});

// 测试中用到的超时兜底常量（与 panel.ts 的 LOAD_TIMEOUT 保持一致）
const LOAD_TIMEOUT_GUARD = 5000;

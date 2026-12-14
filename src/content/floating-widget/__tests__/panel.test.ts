import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatPanel } from '../panel';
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
  width?: number,
  ballTop?: number,
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const panel = new ChatPanel(container, side, onStatus, onClose, width, ballTop);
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
      expect(container.style.width).toBe('420px');
      expect(container.style.height).toBe('548px');
      // 默认右下角，与视口边缘留 12px
      expect(container.style.left).toBe('592px');
      expect(container.style.top).toBe('208px');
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

  describe('面板宽度', () => {
    it('未传宽度时使用默认 420px', () => {
      const { container, panel } = setupPanel();
      panel.open();
      expect(container.style.width).toBe('420px');
    });

    it('构造时传入宽度 → open 时应用该宽度', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, 620);
      panel.open();
      expect(container.style.width).toBe('620px');
    });

    it('构造宽度被钳制到 320–720 且按 10 步进', () => {
      const low = setupPanel('right', undefined, undefined, 100);
      low.panel.open();
      expect(low.container.style.width).toBe('320px');

      const high = setupPanel('right', undefined, undefined, 1000);
      high.panel.open();
      expect(high.container.style.width).toBe('720px');

      const stepped = setupPanel('right', undefined, undefined, 424);
      stepped.panel.open();
      expect(stepped.container.style.width).toBe('420px');
    });

    it('视口宽度小于配置宽度时收敛到视口减去两侧间距', () => {
      const spy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400);
      const { container, panel } = setupPanel('right', undefined, undefined, 620);
      panel.open();
      expect(container.style.width).toBe('376px');
      spy.mockRestore();
    });

    it('setWidth() 只更新容器样式，不重建 iframe', () => {
      const { container, panel } = setupPanel();
      panel.open();
      const iframe = container.querySelector('iframe');

      panel.setWidth(600);

      expect(container.style.width).toBe('600px');
      expect(container.querySelector('iframe')).toBe(iframe);
      expect(container.querySelectorAll('iframe').length).toBe(1);
    });

    it('setWidth() 在面板首次打开前生效', () => {
      const { container, panel } = setupPanel();
      panel.setWidth(560);
      // 尚未创建 iframe，不触碰 DOM
      expect(container.style.width).toBe('');

      panel.open();
      expect(container.style.width).toBe('560px');
    });

    it('setWidth() 同样经过钳制与视口上限', () => {
      const { container, panel } = setupPanel();
      panel.open();

      panel.setWidth(2000);
      expect(container.style.width).toBe('720px');

      const spy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(500);
      panel.setWidth(700);
      expect(container.style.width).toBe('476px');
      spy.mockRestore();
    });
  });

  describe('避开悬浮球', () => {
    it('右侧停靠且球在默认 top=200 时，卡片下移避免压住标题栏', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, undefined, 200);
      panel.open();

      // 1024×768：默认底部 top=208 会与球 200–260 重叠；移到球下方
      expect(container.style.left).toBe('592px');
      expect(container.style.top).toBe('272px');
      expect(container.style.height).toBe('484px');
    });

    it('左侧停靠时同样避开标题栏', () => {
      const { container, panel } = setupPanel('left', undefined, undefined, undefined, 200);
      panel.open();

      expect(container.style.left).toBe('12px');
      expect(container.style.top).toBe('272px');
      expect(container.style.height).toBe('484px');
    });

    it('窄屏且球靠近顶部时缩小卡片，但仍保留完整标题栏', () => {
      const widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(360);
      const heightSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(480);
      const { container, panel } = setupPanel('right', undefined, undefined, undefined, 20);
      panel.open();

      // 球 20–80；标题栏必须整体在球下方
      expect(container.style.top).toBe('92px');
      expect(container.style.height).toBe('376px');
      expect(container.style.width).toBe('336px');

      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });

    it('窄屏球在中部时保留完整高度，只让球覆盖消息区而非标题栏', () => {
      const widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(360);
      const heightSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(480);
      const { container, panel } = setupPanel('right', undefined, undefined, undefined, 200);
      panel.open();

      expect(container.style.top).toBe('12px');
      expect(container.style.height).toBe('456px');

      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });

    it('已打开时悬浮球换边并移到标题栏高度，卡片随即避让且不重建会话', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, undefined, 0);
      panel.open();
      const iframe = container.querySelector('iframe');
      const top = parseFloat(container.style.top);
      panel.setAnchor('left', top);
      expect(container.style.left).toBe('12px');
      expect(parseFloat(container.style.top)).toBeGreaterThanOrEqual(top + 60);
      expect(container.querySelector('iframe')).toBe(iframe);
    });

    it('加宽后重新收敛卡片位置，避免右缘越出视口', () => {
      const { container, panel } = setupPanel('right', undefined, undefined, undefined, 0);
      panel.open();
      const iframe = container.querySelector('iframe') as HTMLIFrameElement;

      // 模拟用户把卡片拖到最右侧
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'start',
        screenX: 100,
        screenY: 100,
      });
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'move',
        screenX: 1000,
        screenY: 100,
      });
      expect(container.style.left).toBe('592px');

      panel.setWidth(720);

      // 1024 - 720 - 12 = 292
      expect(container.style.width).toBe('720px');
      expect(container.style.left).toBe('292px');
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
      const panel = new ChatPanel(container, 'right', undefined, undefined, 420, 0, 'tab-token');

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
      const { container, panel } = setupPanel();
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

      expect(container.style.left).toBe('492px');
      expect(container.style.top).toBe('158px');

      // end 只收敛，不使用坐标
      dispatchFromIframe(iframe, {
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'end',
        screenX: 0,
        screenY: 0,
      });
      expect(container.style.left).toBe('492px');
      expect(container.style.top).toBe('158px');
    });

    it('拖动被视口边界收敛，标题栏不会移出视口', () => {
      const { container, panel } = setupPanel();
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
      // 1024 - 420 - 12 = 592；768 - 548 - 12 = 208
      expect(container.style.left).toBe('592px');
      expect(container.style.top).toBe('208px');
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
      const { container, panel } = setupPanel('right', undefined, undefined, undefined, 200);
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
      expect(container.querySelectorAll('div').length).toBe(0);
    });

    it('超时未加载时降级：插入错误提示并标记 loaded，仅一次', () => {
      vi.useFakeTimers();
      const { container, panel } = setupPanel();
      panel.open();

      // 仅推进 4999ms：尚未到超时，无降级提示
      vi.advanceTimersByTime(4999);
      expect(container.querySelectorAll('div').length).toBe(0);

      vi.advanceTimersByTime(1);
      expect(container.textContent).toContain('加载失败，请稍后重试');

      // 再次推进不会重复插入（loaded 已被标记）
      vi.advanceTimersByTime(LOAD_TIMEOUT_GUARD);
      expect(container.querySelectorAll('div').length).toBe(1);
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

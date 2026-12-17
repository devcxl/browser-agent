import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FloatingWidget } from '../widget';
import { GrokBot } from '../grokbot';
import { ConfigStore } from '@/shared/storage/config-store';
import type { FloatingButtonSettings } from '@/shared/types/storage';
import {
  HOSTNAME,
  baseSettings,
  createBrowserStub,
  createCanvasContextStub,
  firePointer,
  mountWidget,
  patchPointerCapture,
} from './helpers/widget-harness';

// ChatPanel 通过动态 import 延迟加载；用 mock 隔离 iframe 依赖并记录调用。
const { toggleMock, ctorMock, destroyMock, setSizeMock, resetLayoutMock, markReloadMock, setAnchorMock } =
  vi.hoisted(() => ({
    toggleMock: vi.fn(),
    ctorMock: vi.fn(),
    destroyMock: vi.fn(),
    setSizeMock: vi.fn(),
    resetLayoutMock: vi.fn(),
    markReloadMock: vi.fn(),
    setAnchorMock: vi.fn(),
  }));

let panelIsOpen = false;
let panelCloseCallback: (() => void) | null = null;

interface PanelOptionsStub {
  panelSize?: { width: number; height: number };
  ballTop?: number;
  sessionToken?: string;
  onSizeChange?: (size: { width: number; height: number }) => void;
  onResetLayout?: () => void;
}

let panelOptions: PanelOptionsStub | null = null;

vi.mock('../panel', () => ({
  ChatPanel: class {
    constructor(
      container: HTMLElement,
      side: 'left' | 'right',
      _onStatus?: unknown,
      onClose?: () => void,
      options: PanelOptionsStub = {},
    ) {
      panelIsOpen = false;
      panelCloseCallback = onClose ?? null;
      panelOptions = options;
      ctorMock(container, side, options);
    }
    get isOpen(): boolean {
      return panelIsOpen;
    }
    setAnchor(side: 'left' | 'right', top: number, ballLeft?: number | null): void {
      if (ballLeft === undefined) setAnchorMock(side, top);
      else setAnchorMock(side, top, ballLeft);
    }
    markReloadOnNextOpen(): void {
      markReloadMock();
    }
    toggle(): void {
      toggleMock();
      panelIsOpen = !panelIsOpen;
    }
    setSize(size?: { width: number; height: number }): void {
      setSizeMock(size);
    }
    resetLayout(): void {
      resetLayoutMock();
    }
    destroy(): void {
      panelIsOpen = false;
      destroyMock();
    }
  },
}));

let currentBrowser: ReturnType<typeof createBrowserStub>;
let widget: FloatingWidget | null = null;

patchPointerCapture();

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** 兼容既有调用点：挂载后更新模块级 widget，便于 afterEach 统一销毁 */
function mountWithShadow(settings: FloatingButtonSettings = baseSettings): ShadowRoot {
  const mounted = mountWidget(settings);
  widget = mounted.widget;
  return mounted.shadow;
}

describe('FloatingWidget', () => {
  beforeEach(() => {
    toggleMock.mockClear();
    ctorMock.mockClear();
    destroyMock.mockClear();
    setSizeMock.mockClear();
    resetLayoutMock.mockClear();
    markReloadMock.mockClear();
    setAnchorMock.mockClear();
    widget = null;
    panelIsOpen = false;
    panelCloseCallback = null;
    panelOptions = null;
    currentBrowser = createBrowserStub();
    vi.stubGlobal('browser', currentBrowser.browser);
    ConfigStore.resetInstance();
    document.documentElement.innerHTML = '';
    document.body.innerHTML = '';
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createCanvasContextStub());
  });

  afterEach(() => {
    widget?.destroy();
    widget = null;
    ConfigStore.resetInstance();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('mount / DOM 构建', () => {
    it('mount 建立 shadow host 并渲染按钮/菜单/面板容器', () => {
      const shadow = mountWithShadow();

      const host = document.getElementById('ba-floating-host');
      expect(host).not.toBeNull();
      expect(host?.shadowRoot).toBeNull(); // closed shadow

      expect(shadow.querySelector('style')).not.toBeNull();
      expect(shadow.querySelector('button.float-btn')).not.toBeNull();
      expect(shadow.querySelector('div.context-menu')).not.toBeNull();
      expect(shadow.querySelector('div.panel-container')).not.toBeNull();
    });

    it('按钮 z-index 严格大于面板，保证「再点按钮关闭面板」可达', () => {
      const shadow = mountWithShadow();

      // 面板全高且与按钮同侧；若同级或更高会覆盖按钮区域，
      // 使第二次点击落在面板上（spec §7.3 要求再点按钮可关闭）
      const css = shadow.querySelector('style')?.textContent ?? '';
      const btnZ = Number(/\.float-btn\s*\{[^}]*z-index:\s*(\d+)/s.exec(css)?.[1]);
      const panelZ = Number(/\.panel-container\s*\{[^}]*z-index:\s*(\d+)/s.exec(css)?.[1]);

      expect(Number.isFinite(btnZ)).toBe(true);
      expect(Number.isFinite(panelZ)).toBe(true);
      expect(btnZ).toBeGreaterThan(panelZ);
    });

    it('mount 幂等：重复调用不重复注入 host', () => {
      mountWithShadow();
      widget?.mount();

      expect(document.querySelectorAll('#ba-floating-host').length).toBe(1);
    });

    it('按钮包含 aria-label / title 与 60px canvas 头像', () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      expect(btn.getAttribute('aria-label')).toBe('打开聊天');
      expect(btn.getAttribute('title')).toBe('打开聊天');

      // 不再使用 logo 图片，头像由 canvas 上的 GrokBot 引擎绘制
      expect(btn.querySelector('img')).toBeNull();
      const canvas = btn.querySelector('canvas') as HTMLCanvasElement;
      expect(canvas).not.toBeNull();
      expect(canvas.getAttribute('aria-label')).toBe('打开聊天');
      expect(canvas.width).toBe(60);
      expect(canvas.height).toBe(60);
      expect(canvas.style.width).toBe('60px');
      expect(canvas.style.height).toBe('60px');
    });

    it('CSS 中按钮与 canvas 的尺寸均为 60px', () => {
      const shadow = mountWithShadow();
      const css = shadow.querySelector('style')?.textContent ?? '';
      const btnRule = /\.float-btn\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
      const canvasRule = /\.float-btn canvas\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';

      expect(btnRule).toMatch(/width:\s*60px/);
      expect(btnRule).toMatch(/height:\s*60px/);
      expect(canvasRule).toMatch(/width:\s*60px/);
      expect(canvasRule).toMatch(/height:\s*60px/);
    });

    it('浮窗 CSS 尊重 prefers-reduced-motion，不强制播放缩放/位移过渡', () => {
      const shadow = mountWithShadow();
      const css = shadow.querySelector('style')?.textContent ?? '';
      const reduceBlock =
        /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';

      expect(reduceBlock).toContain('.panel-container');
      expect(reduceBlock).toContain('transition: none');
      expect(reduceBlock).toContain('transform: none');
    });

    it('浮窗按球侧滑入：28px 位移 + 淡入，球在左时方向相反', () => {
      const shadow = mountWithShadow();
      const css = shadow.querySelector('style')?.textContent ?? '';
      const panelRule = /\.panel-container\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
      const leftRule =
        /\.panel-container\[data-ball-side="left"\]\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';

      expect(panelRule).toMatch(/--panel-enter-x:\s*28px/);
      expect(panelRule).toMatch(/transform:\s*translateX\(var\(--panel-enter-x\)\)/);
      expect(panelRule).toMatch(/opacity:\s*0/);
      expect(leftRule).toMatch(/--panel-enter-x:\s*-28px/);
    });

    it('Canvas 2D 不可用时安全降级：按钮仍可点击', async () => {
      // 覆盖无 Canvas 实现的宿主环境（引擎构造函数会抛错）
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      expect(btn.querySelector('canvas')).not.toBeNull();
      // 兜底样式保证按钮仍然可见
      expect(btn.classList.contains('avatar-unavailable')).toBe(true);
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(toggleMock).toHaveBeenCalledTimes(1);
    });

    it('阻止按钮 dragstart 默认行为', () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const notPrevented = btn.dispatchEvent(new Event('dragstart', { cancelable: true }));
      expect(notPrevented).toBe(false);
    });
  });

  describe('初始定位 / apply', () => {
    it('settings.position 为 null 时使用默认值（右侧、top=200）', () => {
      const shadow = mountWithShadow(baseSettings);
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      expect(btn.style.right).toBe('12px'); // 球停靠边缘基准统一 12px
      expect(btn.style.left).toBe('auto');
      expect(btn.style.top).toBe('200px');
    });

    it('settings.position 指定时应用保存的位置', () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 120 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      expect(btn.style.left).toBe('12px');
      expect(btn.style.right).toBe('auto');
      expect(btn.style.top).toBe('120px');
    });

    it('apply 更新位置并返回 true', () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      const alive = widget?.apply({
        ...baseSettings,
        position: { side: 'left', top: 88 },
      });
      expect(alive).toBe(true);
      expect(btn.style.left).toBe('12px');
      expect(btn.style.top).toBe('88px');
    });

    // 回归：保存位置来自更高视口或异常配置，窗口变矮/刷新后可能越界，
    // 直接渲染会让按钮落在视口外、无法点击。
    it('保存的 top 超出视口时 mount 后仍位于视口内，且不回写配置', () => {
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'right', top: 2000 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      // 720 - 60（按钮高）- 12（边距）
      expect(btn.style.top).toBe('648px');
      expect(btn.style.right).toBe('12px');
      // 仅修正渲染位置，不静默改写持久化设置
      expect(currentBrowser.local.set).not.toHaveBeenCalled();
    });

    it('apply 传入超出视口的 top 时渲染位置被 clamp 到视口内', () => {
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 120 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      const alive = widget?.apply({
        ...baseSettings,
        position: { side: 'left', top: 2000 },
      });

      expect(alive).toBe(true);
      expect(btn.style.top).toBe('648px');
      expect(currentBrowser.local.set).not.toHaveBeenCalled();
    });

    it('保存位置越界时拖拽基准仍为 clamp 后的可见位置', () => {
      vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'right', top: 2000 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointermove', 120, 130);

      // 基准 top 不得回落到越界的 2000，否则拖拽中按钮会跳出视口
      expect(btn.style.top).toBe('648px');
      expect(btn.style.transform).toBe('translate(20px, 30px)');
    });

    it('apply 位置为 null（设置页重置位置与大小）时恢复默认定位', () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 120 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      const alive = widget?.apply(baseSettings);
      expect(alive).toBe(true);
      expect(btn.style.left).toBe('auto');
      expect(btn.style.right).toBe('12px');
      expect(btn.style.top).toBe('200px');
    });

    it('apply 禁用/命中黑名单时销毁 widget 并返回 false', () => {
      mountWithShadow();
      expect(document.getElementById('ba-floating-host')).not.toBeNull();

      const alive = widget?.apply({ ...baseSettings, enabled: false });
      expect(alive).toBe(false);
      expect(document.getElementById('ba-floating-host')).toBeNull();
    });
  });

  describe('destroy', () => {
    it('destroy 停止头像引擎', () => {
      const engineDestroy = vi.spyOn(GrokBot.prototype, 'destroy');
      mountWithShadow();
      expect(engineDestroy).not.toHaveBeenCalled();

      widget?.destroy();
      expect(engineDestroy).toHaveBeenCalledTimes(1);
    });

    it('destroy 移除 host 并清理已创建的 ChatPanel', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      // 先创建面板（handleTogglePanel 内部动态 import，需等待微任务）
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      widget?.destroy();
      expect(document.getElementById('ba-floating-host')).toBeNull();
      expect(destroyMock).toHaveBeenCalledTimes(1);

      // 可重复调用
      widget?.destroy();
    });

    it('destroy 清除进行中的长按定时器', () => {
      vi.useFakeTimers();
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      widget?.destroy();
      // 若定时器未清理，此处会执行 showMenuAtButton（menu 已随 host 移除）
      expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    });
  });

  describe('点击切换面板', () => {
    it('单击按钮切换面板：懒创建 ChatPanel 并 toggle', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      expect(ctorMock).toHaveBeenCalledTimes(1);
      const [container, side] = ctorMock.mock.calls[0] as [HTMLDivElement, 'left' | 'right'];
      expect(container.className).toBe('panel-container');
      expect(side).toBe('right');
      expect(toggleMock).toHaveBeenCalledTimes(1);

      // 再次单击 → 关闭
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(ctorMock).toHaveBeenCalledTimes(1); // 复用实例
      expect(toggleMock).toHaveBeenCalledTimes(2);
    });

    it('打开后悬浮球变为收起入口，关闭后恢复打开入口', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      expect(btn.getAttribute('aria-label')).toBe('打开聊天');
      expect(btn.classList.contains('is-open')).toBe(false);

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      expect(btn.getAttribute('aria-label')).toBe('收起聊天');
      expect(btn.getAttribute('title')).toBe('收起聊天');
      expect(btn.classList.contains('is-open')).toBe(true);

      // iframe 侧 close-request 关闭 → onClose 回调恢复入口外观
      panelCloseCallback?.();
      expect(btn.getAttribute('aria-label')).toBe('打开聊天');
      expect(btn.classList.contains('is-open')).toBe(false);
    });

    it('再次点击悬浮球只收起，不销毁面板（会话与草稿保留）', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(btn.getAttribute('aria-label')).toBe('收起聊天');

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      expect(toggleMock).toHaveBeenCalledTimes(2);
      expect(destroyMock).not.toHaveBeenCalled();
      expect(btn.getAttribute('aria-label')).toBe('打开聊天');
    });

    it('按钮包含对读屏隐藏的收起符号', () => {
      const shadow = mountWithShadow();
      const glyph = shadow.querySelector('.float-btn-close') as HTMLSpanElement;
      expect(glyph).not.toBeNull();
      expect(glyph.textContent).toBe('×');
      expect(glyph.getAttribute('aria-hidden')).toBe('true');
    });

    it('悬浮球通过 data-bot-state 暴露当前头像状态', () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      expect(btn.getAttribute('data-bot-state')).toBe('idle');
    });

    it('面板按当前吸附侧创建（左侧）', async () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 100 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      const [, side] = ctorMock.mock.calls[0] as [HTMLDivElement, 'left' | 'right'];
      expect(side).toBe('left');
    });

    it('创建面板时传入当前 panelSize；旧 panelWidth 被忽略', async () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        panelSize: { width: 500, height: 560 },
        panelWidth: 600,
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      expect(ctorMock).toHaveBeenCalledTimes(1);
      const [, side, options] = ctorMock.mock.calls[0] as [
        HTMLDivElement,
        'left' | 'right',
        PanelOptionsStub,
      ];
      expect(side).toBe('right');
      expect(options.panelSize).toEqual({ width: 500, height: 560 });
      expect(options).not.toHaveProperty('width', 600);
    });

    it('未配置 panelSize 时向 ChatPanel 传入 undefined（由其使用默认 380×640）', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      const [, , options] = ctorMock.mock.calls[0] as [
        HTMLDivElement,
        'left' | 'right',
        PanelOptionsStub,
      ];
      expect(options.panelSize).toBeUndefined();
    });

    it('面板 onSizeChange 回调转发给 widget 的监听者（用于持久化尺寸）', async () => {
      const onSizeChange = vi.fn();
      const shadow = mountWithShadow();
      widget?.setOnSizeChange(onSizeChange);
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      panelOptions?.onSizeChange?.({ width: 480, height: 520 });
      expect(onSizeChange).toHaveBeenCalledWith({ width: 480, height: 520 });
    });

    it('面板 onResetLayout 回调恢复默认位置并通知外部重置布局', async () => {
      const onLayoutReset = vi.fn();
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 120 },
      });
      widget?.setOnLayoutReset(onLayoutReset);
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      panelOptions?.onResetLayout?.();
      expect(resetLayoutMock).toHaveBeenCalledTimes(1);
      expect(btn.style.right).toBe('12px');
      expect(btn.style.left).toBe('auto');
      expect(btn.style.top).toBe('200px');
      expect(onLayoutReset).toHaveBeenCalledTimes(1);
    });

    it('apply() panelSize 变化且面板已创建 → 调用 setSize 热更新', async () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        panelSize: { width: 380, height: 640 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(ctorMock).toHaveBeenCalledTimes(1);

      const alive = widget?.apply({
        ...baseSettings,
        panelSize: { width: 500, height: 600 },
      });

      expect(alive).toBe(true);
      expect(setSizeMock).toHaveBeenCalledWith({ width: 500, height: 600 });
      expect(ctorMock).toHaveBeenCalledTimes(1); // 不重建面板
    });

    it('apply() panelSize 被移除（重置）时回退默认尺寸', async () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        panelSize: { width: 500, height: 600 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      widget?.apply({ ...baseSettings, panelSize: undefined });

      expect(setSizeMock).toHaveBeenCalledWith(undefined);
    });

    it('apply() panelSize 未变化时不调用 setSize', () => {
      mountWithShadow({ ...baseSettings, panelSize: { width: 500, height: 600 } });

      widget?.apply({ ...baseSettings, panelSize: { width: 500, height: 600 } });

      expect(setSizeMock).not.toHaveBeenCalled();
    });

    it('apply() 旧 panelWidth 变化不触发任何面板尺寸调用', () => {
      mountWithShadow({ ...baseSettings, panelWidth: 420 });

      widget?.apply({ ...baseSettings, panelWidth: 620 });

      expect(setSizeMock).not.toHaveBeenCalled();
    });

    it('apply() panelSize 变化但面板尚未创建时不调用 setSize（下次创建生效）', () => {
      mountWithShadow({ ...baseSettings, panelSize: { width: 380, height: 640 } });

      widget?.apply({ ...baseSettings, panelSize: { width: 500, height: 600 } });

      expect(setSizeMock).not.toHaveBeenCalled();
    });

    it('销毁后再次挂载可重新创建面板', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(ctorMock).toHaveBeenCalledTimes(1);

      widget?.destroy();
      toggleMock.mockClear();
      ctorMock.mockClear();
      destroyMock.mockClear();

      const shadow2 = mountWithShadow();
      const btn2 = shadow2.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn2, 'pointerdown', 100, 100);
      firePointer(btn2, 'pointerup', 100, 100);
      await flush();
      expect(ctorMock).toHaveBeenCalledTimes(1);
      expect(toggleMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('拖拽吸附', () => {
    it('拖拽到右侧松手 → 计算吸附位置并触发 onPositionChange', async () => {
      const onPositionChange = vi.fn();
      const shadow = mountWithShadow();
      widget?.setOnPositionChange(onPositionChange);
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 200, 100);
      // 未超过 5px 阈值前不进入拖拽态
      expect(btn.classList.contains('dragging')).toBe(false);
      // 移动超过点击阈值 → 取消长按，进入拖拽
      firePointer(btn, 'pointermove', 900, 400);
      expect(btn.classList.contains('dragging')).toBe(true);
      firePointer(btn, 'pointerup', 900, 400);
      await flush();

      expect(onPositionChange).toHaveBeenCalledWith({ side: 'right', top: 370 });
      expect(btn.style.right).toBe('12px');
      expect(btn.style.top).toBe('370px');
      expect(btn.classList.contains('dragging')).toBe(false);
      expect(toggleMock).not.toHaveBeenCalled();
    });

    it('拖拽到左侧松手 → 吸附左侧并触发 onPositionChange', () => {
      const onPositionChange = vi.fn();
      const shadow = mountWithShadow();
      widget?.setOnPositionChange(onPositionChange);
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 900, 100);
      firePointer(btn, 'pointermove', 100, 400);
      firePointer(btn, 'pointerup', 100, 400);

      expect(onPositionChange).toHaveBeenCalledWith({ side: 'left', top: 370 });
      expect(btn.style.left).toBe('12px');
      expect(btn.style.top).toBe('370px');
      expect(btn.classList.contains('dragging')).toBe(false);
      expect(toggleMock).not.toHaveBeenCalled();
    });

    it('左侧吸附时拖拽过程应用瞬时 translate（transform 含偏移量）', () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 200 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointermove', 150, 130);
      expect(btn.style.left).toBe('12px');
      expect(btn.style.top).toBe('200px');
      expect(btn.style.transform).toBe('translate(50px, 30px)');

      // 拖拽结束切回吸附态（左侧 → left=12px）
      firePointer(btn, 'pointerup', 150, 130);
      expect(btn.style.left).toBe('12px');
      expect(btn.style.transform).toBe('none');
    });

    it('位移未超过 5px 时视为点击：不驱动浮窗跟随、不产生瞬时位移', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const onPositionChange = vi.fn();
      widget?.setOnPositionChange(onPositionChange);

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointermove', 104, 100);
      expect(btn.classList.contains('dragging')).toBe(false);
      expect(btn.style.transform).toBe('none');
      firePointer(btn, 'pointerup', 104, 100);
      await flush();

      // 仍按点击处理（首次点击打开面板），不算拖拽
      expect(toggleMock).toHaveBeenCalledTimes(1);
      expect(onPositionChange).not.toHaveBeenCalled();
    });

    it('拖拽时已打开浮窗实时跟随，并在跨中线时带 ±16px 迟滞换边', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      // 打开面板（mock 实例）
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(panelIsOpen).toBe(true);
      setAnchorMock.mockClear();

      // jsdom 视口 1024×768，中线 512，迟滞带 496–528；球在右中心 x=1024-12-30=982
      firePointer(btn, 'pointerdown', 982, 230);
      // 位移 200px：球中心 782 仍在右半区 → 保持右侧，浮窗跟随纵向/横向进度
      firePointer(btn, 'pointermove', 782, 280);
      expect(setAnchorMock).toHaveBeenLastCalledWith('right', 250, 752);

      // 球中心到 512（中线，但未越过 496）→ 保持右侧
      firePointer(btn, 'pointermove', 512, 230);
      expect(setAnchorMock).toHaveBeenLastCalledWith('right', 200, 482);

      // 球中心 490 < 496 → 切到左侧
      firePointer(btn, 'pointermove', 490, 230);
      expect(setAnchorMock).toHaveBeenLastCalledWith('left', 200, 460);

      // 回到 515（在中线右侧但未超过 528）→ 保持左侧（迟滞）
      firePointer(btn, 'pointermove', 515, 230);
      expect(setAnchorMock).toHaveBeenLastCalledWith('left', 200, 485);

      // 535 > 528 → 切回右侧
      firePointer(btn, 'pointermove', 535, 230);
      expect(setAnchorMock).toHaveBeenLastCalledWith('right', 200, 505);
      firePointer(btn, 'pointerup', 535, 230);
    });

    it('pointercancel 取消拖拽并恢复按钮与浮窗锚点，不触发吸附', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      setAnchorMock.mockClear();
      const onPositionChange = vi.fn();
      widget?.setOnPositionChange(onPositionChange);

      firePointer(btn, 'pointerdown', 982, 230);
      firePointer(btn, 'pointermove', 700, 300);
      expect(btn.style.transform).toBe('translate(-282px, 70px)');
      expect(btn.classList.contains('dragging')).toBe(true);

      btn.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, composed: true, pointerId: 1 }));
      expect(btn.style.transform).toBe('none');
      expect(btn.classList.contains('dragging')).toBe(false);
      expect(setAnchorMock).toHaveBeenLastCalledWith('right', 200);
      expect(onPositionChange).not.toHaveBeenCalled();
      // 取消后不触发点击开合
      expect(toggleMock).toHaveBeenCalledTimes(1);
    });

    it('lostpointercapture 同样收尾恢复，不卡在拖拽态', async () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointermove', 700, 300);
      expect(btn.classList.contains('dragging')).toBe(true);

      btn.dispatchEvent(new Event('lostpointercapture'));
      expect(btn.style.transform).toBe('none');
      expect(btn.classList.contains('dragging')).toBe(false);
      expect(toggleMock).not.toHaveBeenCalled();
    });
  });

  describe('长按 / 右键菜单', () => {
    it('长按 500ms 弹出菜单（未超过位移阈值）', () => {
      vi.useFakeTimers();
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const menu = shadow.querySelector('div.context-menu') as HTMLDivElement;

      firePointer(btn, 'pointerdown', 100, 100);
      expect(menu.classList.contains('visible')).toBe(false);

      vi.advanceTimersByTime(499);
      expect(menu.classList.contains('visible')).toBe(false);

      vi.advanceTimersByTime(1);
      expect(menu.classList.contains('visible')).toBe(true);
    });

    it('移动超过阈值后长按被取消', () => {
      vi.useFakeTimers();
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const menu = shadow.querySelector('div.context-menu') as HTMLDivElement;

      firePointer(btn, 'pointerdown', 100, 100);
      // 500ms 内产生位移 → isClick=false 取消长按定时器
      firePointer(btn, 'pointermove', 200, 100);
      vi.advanceTimersByTime(1000);
      expect(menu.classList.contains('visible')).toBe(false);
    });

    it('右键 contextmenu 弹出菜单并 preventDefault', () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const menu = shadow.querySelector('div.context-menu') as HTMLDivElement;

      const ev = new MouseEvent('contextmenu', { cancelable: true, bubbles: true });
      btn.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(menu.classList.contains('visible')).toBe(true);
    });

    it('菜单位置：左侧吸附时显示在按钮右侧', () => {
      const shadow = mountWithShadow({
        ...baseSettings,
        position: { side: 'left', top: 200 },
      });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const menu = shadow.querySelector('div.context-menu') as HTMLDivElement;

      btn.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }));
      // getBoundingClientRect 在 jsdom 返回全 0 → left = 0 + 8
      expect(menu.style.left).toBe('8px');
      expect(menu.style.right).toBe('auto');
      expect(menu.style.top).toBe('8px');
    });

    it('点击菜单外部（document capture click）隐藏菜单', () => {
      const outside = document.createElement('div');
      document.body.appendChild(outside);

      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const menu = shadow.querySelector('div.context-menu') as HTMLDivElement;

      btn.dispatchEvent(new MouseEvent('contextmenu', { cancelable: true }));
      expect(menu.classList.contains('visible')).toBe(true);

      outside.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      expect(menu.classList.contains('visible')).toBe(false);
    });
  });

  describe('在此站点隐藏（handleHide）', () => {
    it('点击菜单项 → 写入黑名单并销毁 widget', async () => {
      // 预置存储，验证 read-modify-write 不被覆盖（直接写 backing store，绕开 mock 的 1 参 API）
      currentBrowser.storage.floatingButtonSettings = {
        enabled: true,
        position: { side: 'right', top: 100 },
        blacklist: ['already.com'],
      };

      const shadow = mountWithShadow();
      const item = shadow.querySelector('button.context-menu-item') as HTMLButtonElement;
      item.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }),
      );
      await flush();

      expect(currentBrowser.local.set).toHaveBeenLastCalledWith({
        floatingButtonSettings: {
          enabled: true,
          position: { side: 'right', top: 100 },
          blacklist: ['already.com', HOSTNAME],
        },
      });
      expect(document.getElementById('ba-floating-host')).toBeNull();
    });
  });

  describe('标签页会话恢复', () => {
    const SESSION = { token: 'tab-token', open: true, conversationId: 'conv-1' };

    it('恢复开合状态时不回写后台，也不误报为用户操作', async () => {
      mountWithShadow();
      const toggleSpy = vi.fn();
      widget!.setOnPanelToggle(toggleSpy);

      widget!.applyTabSession(SESSION);
      await flush();

      expect(panelIsOpen).toBe(true);
      expect(toggleSpy).not.toHaveBeenCalled();
    });

    it('用户再次点球收起后按用户操作上报 false', async () => {
      const shadow = mountWithShadow();
      const toggleSpy = vi.fn();
      widget!.setOnPanelToggle(toggleSpy);

      widget!.applyTabSession(SESSION);
      await flush();

      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();

      expect(panelIsOpen).toBe(false);
      expect(toggleSpy).toHaveBeenCalledTimes(1);
      expect(toggleSpy).toHaveBeenCalledWith(false);
    });

    it('恢复为收起状态时关闭已打开的浮窗，且不重复上报', async () => {
      mountWithShadow();
      const toggleSpy = vi.fn();
      widget!.setOnPanelToggle(toggleSpy);

      widget!.applyTabSession({ ...SESSION, open: true });
      await flush();
      widget!.applyTabSession({ ...SESSION, open: false });
      await flush();

      expect(panelIsOpen).toBe(false);
      expect(toggleSpy).not.toHaveBeenCalled();
    });

    it('回调关闭浮窗（标题栏/close-request）也按用户操作上报', async () => {
      const shadow = mountWithShadow();
      const toggleSpy = vi.fn();
      widget!.setOnPanelToggle(toggleSpy);

      // 首次打开面板并拿到 panel.onClose 回调
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      toggleSpy.mockClear();

      panelCloseCallback?.();
      await flush();

      expect(toggleSpy).toHaveBeenCalledWith(false);
    });

    it('未挂载时恢复会话只记录状态，不创建面板', () => {
      widget = new FloatingWidget(baseSettings, HOSTNAME);
      const toggleSpy = vi.fn();
      widget.setOnPanelToggle(toggleSpy);

      expect(() => widget!.applyTabSession(SESSION)).not.toThrow();
      expect(document.getElementById('ba-floating-host')).toBeNull();
      expect(panelIsOpen).toBe(false);
      expect(toggleSpy).not.toHaveBeenCalled();
    });

    it('恢复收起状态且面板本来未打开时只同步按钮外观', async () => {
      const shadow = mountWithShadow();
      const toggleSpy = vi.fn();
      widget!.setOnPanelToggle(toggleSpy);
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      widget!.applyTabSession({ token: 't', open: false, conversationId: null });
      await flush();

      expect(panelIsOpen).toBe(false);
      expect(ctorMock).not.toHaveBeenCalled();
      expect(toggleSpy).not.toHaveBeenCalled();
      expect(btn.classList.contains('is-open')).toBe(false);
      expect(btn.getAttribute('aria-label')).toBe('打开聊天');
    });

    it('面板加载完成前被销毁时不残留浮窗，也不抛错', async () => {
      mountWithShadow();
      const toggleSpy = vi.fn();
      widget!.setOnPanelToggle(toggleSpy);

      widget!.applyTabSession(SESSION);
      widget!.destroy();
      widget = null;
      await flush();

      expect(document.getElementById('ba-floating-host')).toBeNull();
      expect(toggleSpy).not.toHaveBeenCalled();
    });

    it('展示被迁移/收起（reload）时标记已有面板下次打开重载；未创建面板则稍后应用', async () => {
      mountWithShadow();
      widget!.applyTabSession(SESSION);
      await flush();
      expect(ctorMock).toHaveBeenCalledTimes(1);

      widget!.applyTabSession({ ...SESSION, open: false }, { reload: true });
      await flush();
      expect(markReloadMock).toHaveBeenCalledTimes(1);

      // 面板尚未创建时收到 reload：创建后立即标记
      const fresh = mountWithShadow();
      widget!.applyTabSession({ ...SESSION, open: false }, { reload: true });
      expect(markReloadMock).toHaveBeenCalledTimes(1);
      const btn = fresh.querySelector('button.float-btn') as HTMLButtonElement;
      firePointer(btn, 'pointerdown', 100, 100);
      firePointer(btn, 'pointerup', 100, 100);
      await flush();
      expect(markReloadMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('视口变化', () => {
    it('面板未创建时窗口 resize 也收敛按钮位置', () => {
      const shadow = mountWithShadow({ ...baseSettings, position: { side: 'left', top: 50 } });
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;

      expect(() => window.dispatchEvent(new Event('resize'))).not.toThrow();
      expect(btn.style.transform).not.toBe('');
    });
  });

  describe('健壮性分支', () => {
    it('未按下拖拽时 pointermove / pointerup 不移动按钮', () => {
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      const before = btn.style.transform;

      firePointer(btn, 'pointermove', 400, 300);
      firePointer(btn, 'pointerup', 400, 300);

      expect(btn.style.transform).toBe(before);
    });

    it('Canvas 不可用时按钮兜底底色跟随主色变更', () => {
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
      const shadow = mountWithShadow();
      const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
      // 降级时立即写入主色，避免透明按钮不可见
      expect(btn.style.background).toBe('rgb(194, 65, 12)');

      const calls = currentBrowser.browser.storage.onChanged.addListener.mock.calls;
      const handler = calls[calls.length - 1]![0] as (
        changes: Record<string, { newValue?: unknown }>,
      ) => void;
      handler({ preferences: { newValue: { accentColor: '#2563eb' } } });

      expect(btn.style.background).toBe('rgb(37, 99, 235)');
    });

    it('storage 监听注册失败时仍能挂载', () => {
      vi.spyOn(ConfigStore.prototype, 'onChange').mockImplementation(() => {
        throw new Error('storage unavailable');
      });

      expect(() => mountWithShadow()).not.toThrow();
    });
  });
});

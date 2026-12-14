/**
 * ChatPanel — 浮动聊天卡片与 iframe 管理器。
 *
 * 管理卡片的打开/关闭生命周期：
 * - 首次 toggle() 时懒加载 iframe（src 指向 sidepanel.html?embedded=1）
 * - 卡片浮在网页右下/左下角，不改变页面可用宽度
 * - 监听 iframe 的 close-request / status / panel-drag 消息
 * - 向 iframe 同步宿主页面信息与主界面展开能力
 * - iframe load 超时降级处理
 */

import { translate } from '@/shared/i18n';
import { extensionUrl } from '@/shared/extension-url';
import { PANEL_WIDTH_DEFAULT, clampPanelWidth } from '@/shared/panel-width';
import type { WidgetStatusReason } from '@/shared/types';
import {
  WIDGET_MESSAGE_SOURCE,
  isHostInfoRequestMessage,
  isPanelDragMessage,
  type HostInfoMessage,
  type PanelDragMessage,
} from '@/shared/widget-protocol';

/** iframe 加载超时时间（ms） */
const LOAD_TIMEOUT = 5000;

/** 卡片与视口边缘的间距（px） */
const VIEWPORT_MARGIN = 12;
/** 卡片默认高度（px），窄视口下会按视口收敛 */
const PANEL_HEIGHT = 548;
/** 关闭动画兜底时长（ms） */
const CLOSE_ANIMATION_MS = 200;

/** 主界面展开能力；当前版本尚不可用，入口保持禁用并解释原因 */
const MAIN_VIEW_EXPANSION_AVAILABLE = false;

/** 协议允许的结束原因；其他值一律视为缺省（complete），保持向后兼容 */
const STATUS_REASONS: ReadonlySet<string> = new Set(['complete', 'error', 'abort']);

function normalizeStatusReason(value: unknown): WidgetStatusReason | undefined {
  return typeof value === 'string' && STATUS_REASONS.has(value)
    ? (value as WidgetStatusReason)
    : undefined;
}

interface DragOrigin {
  startLeft: number;
  startTop: number;
  screenX: number;
  screenY: number;
}

export class ChatPanel {
  private containerEl: HTMLElement;
  private iframe: HTMLIFrameElement | null = null;
  private side: 'left' | 'right';
  /** 嵌入页 agent 状态变化回调（由外层注入，用于驱动头像） */
  private onStatus?: (state: string, reason?: WidgetStatusReason) => void;
  /** 面板实际关闭后的回调（按钮关闭 / close-request），用于复位头像状态 */
  private onClose?: () => void;
  private _isOpen = false;
  private loaded = false;
  /** 配置的面板宽度；渲染时经 clampPanelWidth + 视口上限收敛 */
  private width: number;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  /** close() 的隐藏兜底定时器（transitionend 缺席时使用） */
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  /** close() 挂载的 transitionend 监听；快速重新打开时必须移除 */
  private pendingHideListener: (() => void) | null = null;
  /** 当前卡片左上角；拖动期间作为增量基准 */
  private left = 0;
  private top = 0;
  /** 是否已计算过初始位置；重新打开时沿用上次拖动结果 */
  private positioned = false;
  private dragOrigin: DragOrigin | null = null;

  /** 清理函数引用 */
  private cleanupFns: Array<() => void> = [];
  private readonly handleResize = () => {
    if (!this._isOpen) return;
    this.applyGeometry();
    this.setCardPosition(this.left, this.top);
  };

  constructor(
    containerEl: HTMLElement,
    side: 'left' | 'right' = 'right',
    onStatus?: (state: string, reason?: WidgetStatusReason) => void,
    onClose?: () => void,
    width: number = PANEL_WIDTH_DEFAULT,
  ) {
    this.containerEl = containerEl;
    this.side = side;
    this.onStatus = onStatus;
    this.onClose = onClose;
    this.width = clampPanelWidth(width);
    window.addEventListener('resize', this.handleResize);
  }

  get isOpen(): boolean {
    return this._isOpen;
  }

  /** 更新面板宽度：只改卡片样式，不重建 iframe（已打开面板实时生效） */
  setWidth(width: number): void {
    this.width = clampPanelWidth(width);
    // 面板尚未创建时仅记录，open() → applyGeometry() 时统一应用
    if (this.iframe) {
      this.applyGeometry();
    }
  }

  /** 切换打开/关闭状态 */
  toggle(): void {
    if (this._isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  /** 打开面板 */
  open(): void {
    if (this._isOpen) return;
    this._isOpen = true;

    // 取消上轮 close() 可能尚未触发的隐藏兜底，避免刚打开又被隐藏
    this.clearHideTimer();

    // 首次打开 → 懒加载 iframe
    if (!this.iframe) {
      this.createIframe();
    }

    this.applyGeometry();
    this.positionContainer();
    this.containerEl.style.display = 'block';
    // 强制一次样式计算，让 display 生效后再触发打开过渡
    void this.containerEl.offsetWidth;
    this.containerEl.classList.add('open');

    // 页面可能已在关闭期间导航/滚动，打开时重新同步宿主信息
    this.postHostInfo();
  }

  /** 关闭面板 */
  close(): void {
    if (!this._isOpen) return;

    this.containerEl.classList.remove('open');
    this.dragOrigin = null;

    // 动画结束后隐藏；不能只依赖 transitionend：
    // 元素不可见/无合成帧（如无头浏览器）时该事件不触发，面板会卡在 display: block。
    const hide = () => {
      this.clearHideTimer();
      this.containerEl.style.display = 'none';
    };
    const onTransitionEnd = () => hide();
    this.pendingHideListener = onTransitionEnd;
    this.containerEl.addEventListener('transitionend', onTransitionEnd, { once: true });
    // 兜底：略长于动画时长，确保 transitionend 缺席时仍能隐藏
    this.hideTimer = setTimeout(hide, CLOSE_ANIMATION_MS + 100);

    this._isOpen = false;
    this.onClose?.();
  }

  /** 销毁：移除 iframe，清理事件 */
  destroy(): void {
    this.clearLoadTimer();
    this.clearHideTimer();
    window.removeEventListener('resize', this.handleResize);

    // 清理 message listener
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];

    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.loaded = false;
    this._isOpen = false;
    this.dragOrigin = null;
  }

  // ── 内部方法 ───────────────────────────────────────────

  private createIframe(): void {
    const iframe = document.createElement('iframe');
    iframe.src = extensionUrl('sidepanel.html') + '?embedded=1';
    iframe.setAttribute('title', translate('widget.panelTitle'));
    iframe.setAttribute(
      'allow',
      'clipboard-read; clipboard-write; microphone; on-device-speech-recognition',
    );
    // 沙箱：允许脚本、表单，不允许顶层导航和弹窗
    iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-popups');

    this.containerEl.appendChild(iframe);
    this.iframe = iframe;

    // 监听 iframe load 事件（带超时）
    this.setupLoadHandler(iframe);

    // 监听 window.message（sidepanel 发送的 close-request / status / 拖动）
    this.setupMessageListener(iframe);
  }

  private setupLoadHandler(iframe: HTMLIFrameElement): void {
    this.clearLoadTimer();

    const onLoad = () => {
      this.clearLoadTimer();
      this.loaded = true;
      this.postHostInfo();
    };

    iframe.addEventListener('load', onLoad, { once: true });

    // 超时降级
    this.loadTimer = setTimeout(() => {
      if (!this.loaded) {
        // 显示降级提示
        const errorDiv = document.createElement('div');
        errorDiv.style.cssText = `
          display: flex;
          align-items: center;
          justify-content: center;
          width: 100%;
          height: 100%;
          color: #999;
          font-family: system-ui, -apple-system, sans-serif;
          font-size: 14px;
          text-align: center;
          padding: 24px;
          background: #fafafa;
        `;
        errorDiv.textContent = translate('widget.loadError');
        this.containerEl.appendChild(errorDiv);

        // 标记为已加载（避免重复插入）
        this.loaded = true;
      }
    }, LOAD_TIMEOUT);
  }

  private setupMessageListener(iframe: HTMLIFrameElement): void {
    const handler = (event: MessageEvent) => {
      // 安全校验：来源必须是我们的 iframe
      if (event.source !== iframe.contentWindow) return;
      if (!event.data || typeof event.data !== 'object') return;

      const data = event.data as Record<string, unknown>;

      // 校验消息白名单
      if (data.source !== WIDGET_MESSAGE_SOURCE) return;

      if (data.type === 'close-request') {
        this.close();
        return;
      }

      if (data.type === 'status') {
        // 空串/非字符串对其他协议实现没有意义，外层据此切换视觉状态，
        // 因此宁可不回调，避免把脏数据传给头像渲染。
        const state = data.state;
        if (typeof state !== 'string' || state.length === 0) return;
        this.onStatus?.(state, normalizeStatusReason(data.reason));
        return;
      }

      if (isPanelDragMessage(data)) {
        this.handlePanelDrag(data);
        return;
      }

      if (isHostInfoRequestMessage(data)) {
        this.postHostInfo();
      }
    };

    window.addEventListener('message', handler);
    this.cleanupFns.push(() => window.removeEventListener('message', handler));
  }

  private handlePanelDrag(message: PanelDragMessage): void {
    if (message.phase === 'start') {
      this.dragOrigin = {
        startLeft: this.left,
        startTop: this.top,
        screenX: message.screenX,
        screenY: message.screenY,
      };
      return;
    }

    if (!this.dragOrigin) return;

    if (message.phase === 'move') {
      const nextLeft = this.dragOrigin.startLeft + (message.screenX - this.dragOrigin.screenX);
      const nextTop = this.dragOrigin.startTop + (message.screenY - this.dragOrigin.screenY);
      this.setCardPosition(nextLeft, nextTop);
      return;
    }

    // end：以最后一次 move 的结果为准，再做一次边界收敛
    this.dragOrigin = null;
    this.setCardPosition(this.left, this.top);
  }

  private postHostInfo(): void {
    const target = this.iframe?.contentWindow;
    if (!target) return;

    const message: HostInfoMessage = {
      source: WIDGET_MESSAGE_SOURCE,
      type: 'host-info',
      hostname: window.location.hostname,
      canExpand: MAIN_VIEW_EXPANSION_AVAILABLE,
    };

    try {
      // 宿主页面 origin 任意，targetOrigin 只能是 '*'；消息不含会话内容或凭据。
      target.postMessage(message, '*');
    } catch {
      // iframe 尚未建立 browsing context（如加载前）时忽略，load 后会重发
    }
  }

  /** 计算并应用卡片尺寸；随视口收敛，避免窄窗口下溢出 */
  private applyGeometry(): void {
    const width = this.cardWidth();
    const height = this.cardHeight();
    this.containerEl.style.width = `${width}px`;
    this.containerEl.style.height = `${height}px`;
    this.containerEl.style.maxWidth = `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`;
  }

  private cardWidth(): number {
    const available = window.innerWidth - VIEWPORT_MARGIN * 2;
    if (available <= 0) return Math.max(0, window.innerWidth);
    return Math.min(clampPanelWidth(this.width, available), available);
  }

  private cardHeight(): number {
    const available = window.innerHeight - VIEWPORT_MARGIN * 2;
    if (available <= 0) return Math.max(0, window.innerHeight);
    return Math.min(PANEL_HEIGHT, available);
  }

  private positionContainer(): void {
    const style = this.containerEl.style;
    style.position = 'fixed';
    style.right = 'auto';
    style.bottom = 'auto';
    // 必须低于 .float-btn（2147483647）：否则悬浮球无法作为收起入口。
    style.zIndex = '2147483646';

    if (!this.positioned) {
      const width = this.cardWidth();
      const height = this.cardHeight();
      this.left =
        this.side === 'left' ? VIEWPORT_MARGIN : window.innerWidth - width - VIEWPORT_MARGIN;
      this.top = window.innerHeight - height - VIEWPORT_MARGIN;
      this.positioned = true;
    }

    this.setCardPosition(this.left, this.top);

    // 确保 iframe 填满卡片
    if (this.iframe) {
      this.iframe.style.width = '100%';
      this.iframe.style.height = '100%';
      this.iframe.style.border = 'none';
    }
  }

  /** 应用卡片位置并做视口收敛；记录收敛后的坐标供拖动使用 */
  private setCardPosition(left: number, top: number): void {
    const width = this.cardWidth();
    const height = this.cardHeight();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);

    this.left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);
    this.top = Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop);

    this.containerEl.style.left = `${this.left}px`;
    this.containerEl.style.top = `${this.top}px`;
  }

  private clearLoadTimer(): void {
    if (this.loadTimer) {
      clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.pendingHideListener) {
      this.containerEl.removeEventListener('transitionend', this.pendingHideListener);
      this.pendingHideListener = null;
    }
  }
}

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
import { extensionOrigin, extensionUrl } from '@/shared/extension-url';
import { PANEL_WIDTH_DEFAULT, clampPanelWidth } from '@/shared/panel-width';
import type { WidgetStatusReason } from '@/shared/types';
import { BUTTON_SIZE } from './widget-geometry';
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
/** 标题栏高度（px），用于避开悬浮球，避免遮住标题/操作按钮 */
const HEADER_HEIGHT = 44;
/** 为避开悬浮球而缩小卡片时仍保留的最小可用高度（px） */
const MIN_AVOID_HEIGHT = 320;
/** 关闭动画兜底时长（ms） */
const CLOSE_ANIMATION_MS = 200;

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
  /** sidepanel iframe 的扩展 origin（chrome-extension:// 或 moz-extension://） */
  private iframeOrigin: string | null = null;
  /** 悬浮球当前停靠侧与可视 top，用于避免浮窗标题栏被球遮挡 */
  private ballSide: 'left' | 'right';
  private ballTop: number;
  /** 嵌入页 agent 状态变化回调（由外层注入，用于驱动头像） */
  private onStatus?: (state: string, reason?: WidgetStatusReason) => void;
  /** 面板实际关闭后的回调（按钮关闭 / close-request），用于复位头像状态 */
  private onClose?: () => void;
  private _isOpen = false;
  private loaded = false;
  /** 配置的面板宽度；渲染时经 clampPanelWidth + 视口上限收敛 */
  private width: number;
  /** 用户手动拖动过卡片后，不再按悬浮球位置自动重排 */
  private userPositioned = false;
  private loadTimer: ReturnType<typeof setTimeout> | null = null;
  /** close() 的隐藏兜底定时器（transitionend 缺席时使用） */
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  /** close() 挂载的 transitionend 监听；快速重新打开时必须移除 */
  private pendingHideListener: (() => void) | null = null;
  /** 当前卡片左上角；拖动期间作为增量基准 */
  private left = 0;
  private top = 0;
  /** 当前实际应用的高度（避让悬浮球时可能小于默认高度） */
  private currentHeight = 0;
  /** 是否已计算过初始位置；重新打开时沿用上次拖动结果 */
  private positioned = false;
  private dragOrigin: DragOrigin | null = null;
  /** 后台签发的标签令牌：拼进 iframe 地址，供内嵌页跨站后继续认领同一标签会话 */
  private readonly sessionToken?: string;

  /** 展示被迁移/互斥收起后，下次打开需重建 iframe 从存储重载 */
  private reloadOnNextOpen = false;
  /** 当前 iframe 专属清理（重载 iframe 时只移除旧消息监听） */
  private iframeCleanupFns: Array<() => void> = [];
  private readonly handleResize = () => {
    if (!this._isOpen) return;
    if (!this.userPositioned) {
      // 自动布局：视口变化后重新计算尺寸与避让位置
      this.positioned = false;
      this.positionContainer();
      return;
    }
    this.applyGeometry();
    this.setCardPosition(this.left, this.top);
  };

  constructor(
    containerEl: HTMLElement,
    side: 'left' | 'right' = 'right',
    onStatus?: (state: string, reason?: WidgetStatusReason) => void,
    onClose?: () => void,
    width: number = PANEL_WIDTH_DEFAULT,
    ballTop: number = 0,
    sessionToken?: string,
  ) {
    this.containerEl = containerEl;
    this.ballSide = side;
    this.ballTop = ballTop;
    this.onStatus = onStatus;
    this.onClose = onClose;
    this.width = clampPanelWidth(width);
    this.sessionToken = sessionToken;
    window.addEventListener('resize', this.handleResize);
  }

  get isOpen(): boolean {
    return this._isOpen;
  }

  /** 更新悬浮球位置；未手动拖动过卡片时，下次打开/尺寸变化会重新避让 */
  setAnchor(side: 'left' | 'right', top: number): void {
    if (side === this.ballSide && top === this.ballTop) return;
    this.ballSide = side;
    this.ballTop = top;
    if (!this.userPositioned) {
      this.positioned = false;
      if (this._isOpen) this.positionContainer();
    }
  }

  /** 更新面板宽度：只改卡片样式，不重建 iframe（已打开面板实时生效） */
  setWidth(width: number): void {
    this.width = clampPanelWidth(width);
    // 面板尚未创建时仅记录，open() → applyGeometry() 时统一应用
    if (this.iframe) {
      if (!this.userPositioned && this.positioned) {
        // 自动布局下宽度变化可能改变避让结果，重新排版
        this.positioned = false;
        this.positionContainer();
      } else {
        this.applyGeometry();
        // 加宽后左侧不变可能让右缘越出视口，需同步收敛位置
        this.setCardPosition(this.left, this.top);
      }
    }
  }

  /** 标记下次打开时重建 iframe，确保从会话存储重载而不是保留旧草稿 */
  markReloadOnNextOpen(): void {
    this.reloadOnNextOpen = true;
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

    // 首次打开或展示迁移后 → 懒加载/重建 iframe
    if (this.reloadOnNextOpen) {
      this.reloadOnNextOpen = false;
      if (this.iframe) this.disposeIframe();
    }
    if (!this.iframe) {
      this.createIframe();
    }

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

    if (this.prefersReducedMotion()) {
      // 无动效偏好：立即隐藏，避免不可见但可点击的浮层残留到兜底定时器
      this.clearHideTimer();
      this.containerEl.style.display = 'none';
    } else {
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
    }

    this._isOpen = false;
    this.onClose?.();
  }

  /** 销毁：移除 iframe，清理事件 */
  destroy(): void {
    this.clearLoadTimer();
    this.clearHideTimer();
    window.removeEventListener('resize', this.handleResize);

    // 清理 message listener
    for (const fn of this.iframeCleanupFns) fn();
    this.iframeCleanupFns = [];

    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.loaded = false;
    this._isOpen = false;
    this.dragOrigin = null;
  }

  /** 只销毁当前 iframe 与其消息监听，保留 resize/close 状态，供下次打开重建 */
  private disposeIframe(): void {
    this.clearLoadTimer();
    for (const fn of this.iframeCleanupFns) fn();
    this.iframeCleanupFns = [];
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.iframeOrigin = null;
    this.loaded = false;
  }

  // ── 内部方法 ───────────────────────────────────────────

  private createIframe(): void {
    const iframe = document.createElement('iframe');
    // 令牌只标识标签的展示状态（会话 ID/开合），随地址传递以便 iframe
    // 在跨站重建后认领同一记录；不含消息、草稿或页面内容。
    const query = new URLSearchParams({ embedded: '1' });
    if (this.sessionToken) query.set('ws', this.sessionToken);
    const src = extensionUrl('sidepanel.html') + '?' + query.toString();
    this.iframeOrigin = extensionOrigin(src);
    iframe.src = src;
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
      // 再校验 origin：frame 被导航到非扩展文档（外链/重定向）后，
      // 页面脚本可以复用相同 source 字段伪造协议消息，但无法获得扩展 origin。
      if (!this.iframeOrigin || event.origin !== this.iframeOrigin) return;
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
    this.iframeCleanupFns.push(() => window.removeEventListener('message', handler));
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
      this.userPositioned = true;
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
    if (!target || !this.iframeOrigin) return;

    const message: HostInfoMessage = {
      source: WIDGET_MESSAGE_SOURCE,
      type: 'host-info',
      hostname: window.location.hostname,
    };

    try {
      // 目标恒为扩展页面：使用精确 origin，避免 iframe 被导航到非扩展文档后
      // 仍能接收宿主主机名。消息不含会话内容或凭据。
      target.postMessage(message, this.iframeOrigin);
    } catch {
      // iframe 尚未建立 browsing context（如加载前）时忽略，load 后会重发
    }
  }

  /** 计算并应用卡片尺寸；随视口收敛，避免窄窗口下溢出 */
  private applyGeometry(): void {
    const width = this.cardWidth();
    const height = this.cardHeight();
    this.currentHeight = height;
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

    this.applyGeometry();

    if (!this.positioned) {
      const placement = this.computePlacement(this.cardWidth(), this.cardHeight());
      this.left = placement.left;
      this.top = placement.top;
      this.currentHeight = placement.height;
      this.containerEl.style.height = `${placement.height}px`;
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

  /**
   * 计算卡片初始位置：默认贴当前悬浮球一侧的底部；若会压住悬浮球
   * （尤其是标题栏与展开/收起按钮），优先移到球上方，其次移到球下方。
   *
   * 窄视口无法完整避让时，至少保证标题栏不与球重叠；球可以覆盖部分
   * 消息区，但球本身始终位于更高层，仍可作为收起入口。
   */
  private computePlacement(
    width: number,
    preferredHeight: number,
  ): { left: number; top: number; height: number } {
    const margin = VIEWPORT_MARGIN;
    const left = this.ballSide === 'left' ? margin : window.innerWidth - width - margin;
    let top = window.innerHeight - preferredHeight - margin;
    let height = preferredHeight;

    const ballStart = this.ballSide === 'left' ? 0 : window.innerWidth - BUTTON_SIZE;
    const ballEnd = ballStart + BUTTON_SIZE;
    const ballBottom = this.ballTop + BUTTON_SIZE;

    const horizontallyOverlaps = ballEnd + 4 > left && ballStart - 4 < left + width;
    const intersects = (cardTop: number, cardHeight: number) =>
      horizontallyOverlaps && ballBottom + 4 > cardTop && this.ballTop - 4 < cardTop + cardHeight;
    const headerIntersectsBall = () =>
      horizontallyOverlaps && ballBottom + 4 > top && this.ballTop - 4 < top + HEADER_HEIGHT;

    if (intersects(top, height)) {
      const aboveTop = this.ballTop - height - margin;
      if (aboveTop >= margin) {
        top = aboveTop;
      } else {
        const belowTop = ballBottom + margin;
        const belowHeight = window.innerHeight - margin - belowTop;
        // 整卡避让优先；若空间不足但标题栏会被遮挡，则宁可缩小也先保证操作可达。
        if (belowHeight >= MIN_AVOID_HEIGHT || (headerIntersectsBall() && belowHeight > 0)) {
          top = belowTop;
          height = Math.min(height, Math.max(0, belowHeight));
        }
      }
    }

    return { left, top, height };
  }

  /** 应用卡片位置并做视口收敛；记录收敛后的坐标供拖动使用 */
  private setCardPosition(left: number, top: number): void {
    const width = this.cardWidth();
    const height = this.currentHeight || this.cardHeight();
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

  /** 尊重系统「减少动效」偏好：CSS 已去掉过渡，关闭时也立即隐藏 */
  private prefersReducedMotion(): boolean {
    return (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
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

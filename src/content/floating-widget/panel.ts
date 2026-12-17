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
import {
  PANEL_DEFAULT_SIZE,
  PANEL_MAX_WIDTH,
  PANEL_MIN_HEIGHT,
  PANEL_MIN_WIDTH,
  PANEL_VIEWPORT_MARGIN,
  clampResizedPanelSize,
  normalizePanelSize,
  resolvePanelSize,
  type PanelSize,
} from '@/shared/panel-size';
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
const VIEWPORT_MARGIN = PANEL_VIEWPORT_MARGIN;
/** 标题栏高度（px），用于避开悬浮球，避免遮住标题/操作按钮 */
const HEADER_HEIGHT = 44;
/** 为避开悬浮球而缩小卡片时仍保留的最小可用高度（px） */
const MIN_AVOID_HEIGHT = PANEL_MIN_HEIGHT;
/** 悬浮球停靠边缘的基准边距（px）；与 widget-position 保持一致 */
const BALL_VIEWPORT_MARGIN = 12;
/** 浮窗与悬浮球之间的水平间距（px） */
const BALL_PANEL_GAP = 14;
/** 关闭动画兜底时长（ms） */
const CLOSE_ANIMATION_MS = 200;

export interface ChatPanelOptions {
  panelSize?: PanelSize;
  ballTop?: number;
  sessionToken?: string;
  /** 拖拽缩放结束时回调（用于持久化 panelSize） */
  onSizeChange?: (size: PanelSize) => void;
  /** 双击边框请求重置位置与大小（由 FloatingWidget 处理持久化与锚点重置） */
  onResetLayout?: () => void;
}

type ResizeEdge = 'left' | 'right' | 'top' | 'bottom' | 'nw' | 'ne' | 'sw' | 'se';

const RESIZE_EDGES: ResizeEdge[] = ['left', 'right', 'top', 'bottom', 'nw', 'ne', 'sw', 'se'];

interface ResizeStart {
  edge: ResizeEdge;
  pointerId?: number;
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
  startWidth: number;
  startHeight: number;
}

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
  /** 面板请求尺寸；渲染时按视口收敛 */
  private panelSize: PanelSize;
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
  /** 当前实际应用的宽高（视口收敛/窄屏避让后可能与请求尺寸不同） */
  private currentWidth = 0;
  private currentHeight = 0;
  /** 是否已计算过初始位置；重新打开时沿用上次拖动结果 */
  private positioned = false;
  private dragOrigin: DragOrigin | null = null;
  /** 后台签发的标签令牌：拼进 iframe 地址，供内嵌页跨站后继续认领同一标签会话 */
  private readonly sessionToken?: string;
  private readonly onSizeChange?: (size: PanelSize) => void;
  private readonly onResetLayout?: () => void;
  private resizeHandles: HTMLElement[] = [];
  private resizeCleanup: (() => void) | null = null;
  private resizing = false;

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
    options: ChatPanelOptions = {},
  ) {
    this.containerEl = containerEl;
    this.ballSide = side;
    this.containerEl.dataset.ballSide = side;
    this.ballTop = options.ballTop ?? 0;
    this.onStatus = onStatus;
    this.onClose = onClose;
    this.panelSize = normalizePanelSize(options.panelSize) ?? { ...PANEL_DEFAULT_SIZE };
    this.sessionToken = options.sessionToken;
    this.onSizeChange = options.onSizeChange;
    this.onResetLayout = options.onResetLayout;
    this.createResizeHandles();
    window.addEventListener('resize', this.handleResize);
  }

  get isOpen(): boolean {
    return this._isOpen;
  }

  /** 更新悬浮球位置；未手动拖动过卡片时，下次打开/尺寸变化会重新避让 */
  setAnchor(side: 'left' | 'right', top: number): void {
    if (side === this.ballSide && top === this.ballTop) return;
    if (side !== this.ballSide) this.cancelResize();
    this.ballSide = side;
    this.containerEl.dataset.ballSide = side;
    this.ballTop = top;
    if (!this.userPositioned) {
      this.positioned = false;
      if (this._isOpen) this.positionContainer();
    }
  }

  /** 更新面板请求尺寸：只改卡片样式，不重建 iframe（已打开面板实时生效） */
  setSize(panelSize?: PanelSize): void {
    const next = normalizePanelSize(panelSize) ?? { ...PANEL_DEFAULT_SIZE };
    if (
      next.width === this.panelSize.width &&
      next.height === this.panelSize.height
    ) {
      return;
    }
    this.panelSize = next;
    if (this.iframe) {
      this.positioned = false;
      if (this._isOpen) this.positionContainer();
      else {
        this.applyGeometry();
        this.setCardPosition(this.left, this.top);
      }
    }
  }

  /** 恢复默认 380×640 并重新按当前锚点排版 */
  resetLayout(): void {
    this.panelSize = { ...PANEL_DEFAULT_SIZE };
    this.positioned = false;
    if (this._isOpen) this.positionContainer();
    else if (this.iframe) {
      this.applyGeometry();
      this.setCardPosition(this.left, this.top);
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
    this.cancelResize();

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
    this.cancelResize();
    for (const handle of this.resizeHandles) handle.remove();
    this.resizeHandles = [];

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

  /** 计算并应用卡片请求尺寸；随视口收敛，避免窄窗口下溢出 */
  private applyGeometry(): void {
    const { width, height } = this.cardSize();
    this.currentWidth = width;
    this.currentHeight = height;
    this.containerEl.style.width = `${width}px`;
    this.containerEl.style.height = `${height}px`;
    this.containerEl.style.maxWidth = `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`;
  }

  private cardSize(): PanelSize {
    return resolvePanelSize(this.panelSize, window.innerWidth, window.innerHeight);
  }

  private cardWidth(): number {
    return this.cardSize().width;
  }

  private cardHeight(): number {
    return this.cardSize().height;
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
      this.currentWidth = placement.width;
      this.currentHeight = placement.height;
      this.containerEl.style.width = `${placement.width}px`;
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
   * 计算卡片尺寸与初始位置（B 方案球窗联动 + 窄视口降级）：
   * - 球在右时浮窗贴左，球在左时浮窗贴右，与球水平间距约 14px；
   * - 球中心在视口上半区时浮窗顶部对齐球顶，否则底部对齐球底，并夹在 12px 边距内；
   * - 视口放不下「球 + 间距 + 浮窗」时优先压缩浮窗宽度但不低于 340px；
   *   仍无法水平并排时按视口水平收敛，并在垂直方向避让球，保证 42px 头部按钮可点。
   */
  private computePlacement(
    requestedWidth: number,
    preferredHeight: number,
  ): { left: number; top: number; width: number; height: number } {
    const margin = VIEWPORT_MARGIN;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const availableWidth = Math.max(0, viewportWidth - margin * 2);
    const ballStart =
      this.ballSide === 'left'
        ? BALL_VIEWPORT_MARGIN
        : viewportWidth - BALL_VIEWPORT_MARGIN - BUTTON_SIZE;
    const ballEnd = ballStart + BUTTON_SIZE;
    const ballBottom = this.ballTop + BUTTON_SIZE;

    const sideBySideMaxWidth = Math.max(
      0,
      viewportWidth - BALL_VIEWPORT_MARGIN * 2 - BUTTON_SIZE - BALL_PANEL_GAP,
    );
    let width = Math.min(requestedWidth, availableWidth);
    let sideBySide = width <= sideBySideMaxWidth;
    if (!sideBySide) {
      if (sideBySideMaxWidth >= PANEL_MIN_WIDTH) {
        width = sideBySideMaxWidth;
        sideBySide = true;
      } else {
        width = availableWidth;
      }
    }

    if (sideBySide) {
      const left =
        this.ballSide === 'left'
          ? ballEnd + BALL_PANEL_GAP
          : ballStart - BALL_PANEL_GAP - width;
      let height = preferredHeight;
      const ballCenter = this.ballTop + BUTTON_SIZE / 2;
      let top =
        ballCenter < viewportHeight / 2
          ? this.ballTop
          : ballBottom - height;
      const maxTop = Math.max(margin, viewportHeight - height - margin);
      top = Math.min(Math.max(margin, top), maxTop);
      return { left, top, width, height };
    }

    // 窄视口：浮窗水平铺满可用宽度（受视口约束），垂直方向优先避开球
    let height = preferredHeight;
    let top = Math.max(margin, viewportHeight - height - margin);
    let left = margin;
    const headerOverlapsBall =
      ballBottom + 4 > top && this.ballTop - 4 < top + HEADER_HEIGHT;
    if (headerOverlapsBall) {
      const belowTop = ballBottom + margin;
      const belowHeight = Math.max(0, viewportHeight - margin - belowTop);
      if (belowHeight >= MIN_AVOID_HEIGHT || belowHeight > 0) {
        top = belowTop;
        height = Math.min(height, belowHeight);
      }
      left = Math.min(left, Math.max(0, viewportWidth - width));
    }

    return { left, top, width, height };
  }

  /** 应用卡片位置并做视口收敛；记录收敛后的坐标供拖动使用 */
  private setCardPosition(left: number, top: number): void {
    const width = this.currentWidth || this.cardWidth();
    const height = this.currentHeight || this.cardHeight();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);

    this.left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);
    this.top = Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop);

    this.containerEl.style.left = `${this.left}px`;
    this.containerEl.style.top = `${this.top}px`;
  }

  // ── 边框/边角缩放 ─────────────────────────────────────

  private createResizeHandles(): void {
    for (const edge of RESIZE_EDGES) {
      const handle = document.createElement('div');
      handle.className = 'resize-handle';
      handle.dataset.edge = edge;
      handle.setAttribute('aria-hidden', 'true');
      handle.addEventListener('pointerdown', (event) => this.beginResize(edge, event));
      handle.addEventListener('dblclick', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (this.onResetLayout) this.onResetLayout();
        else this.resetLayout();
      });
      this.containerEl.appendChild(handle);
      this.resizeHandles.push(handle);
    }
  }

  /** 只允许向远离悬浮球方向缩放：球在右用左/上/下及左侧角，球在左用右/上/下及右侧角 */
  private isEdgeAllowed(edge: ResizeEdge): boolean {
    if (this.ballSide === 'right') {
      return edge === 'left' || edge === 'top' || edge === 'bottom' || edge === 'nw' || edge === 'sw';
    }
    return edge === 'right' || edge === 'top' || edge === 'bottom' || edge === 'ne' || edge === 'se';
  }

  private beginResize(edge: ResizeEdge, downEvent: PointerEvent): void {
    if (!this._isOpen || this.resizing) return;
    if (!this.isEdgeAllowed(edge)) return;
    if (typeof downEvent.button === 'number' && downEvent.button !== 0) return;
    downEvent.preventDefault();
    downEvent.stopPropagation();
    const size = this.cardSize();
    const start: ResizeStart = {
      edge,
      pointerId: downEvent.pointerId,
      startX: downEvent.clientX,
      startY: downEvent.clientY,
      startLeft: this.left,
      startTop: this.top,
      startWidth: size.width,
      startHeight: size.height,
    };
    const hasLeft = edge === 'left' || edge === 'nw' || edge === 'sw';
    const hasRight = edge === 'right' || edge === 'ne' || edge === 'se';
    const hasTop = edge === 'top' || edge === 'nw' || edge === 'ne';
    const hasBottom = edge === 'bottom' || edge === 'sw' || edge === 'se';

    this.resizing = true;
    this.positioned = true;
    let changed = false;
    const handle = downEvent.currentTarget as HTMLElement | null;
    try {
      handle?.setPointerCapture?.(downEvent.pointerId);
    } catch {
      /* jsdom/受限环境无 Pointer Capture */
    }

    const matchesPointer = (event: PointerEvent) =>
      start.pointerId === undefined ||
      event.pointerId === undefined ||
      event.pointerId === start.pointerId;

    const onMove = (event: PointerEvent) => {
      if (!this.resizing || !matchesPointer(event)) return;
      event.preventDefault();
      const dx = event.clientX - start.startX;
      const dy = event.clientY - start.startY;
      const rawWidth = hasRight ? start.startWidth + dx : hasLeft ? start.startWidth - dx : start.startWidth;
      const rawHeight = hasBottom
        ? start.startHeight + dy
        : hasTop
          ? start.startHeight - dy
          : start.startHeight;

      let maxWidth = PANEL_MAX_WIDTH;
      if (hasLeft) {
        // 右侧（贴球侧）固定：左边界不得越出视口安全边距
        maxWidth = Math.min(
          maxWidth,
          start.startLeft + start.startWidth - VIEWPORT_MARGIN,
        );
      } else if (hasRight) {
        // 左侧固定
        maxWidth = Math.min(
          maxWidth,
          window.innerWidth - VIEWPORT_MARGIN - start.startLeft,
        );
      }
      if (!hasLeft && !hasRight) {
        maxWidth = Math.min(maxWidth, window.innerWidth - VIEWPORT_MARGIN * 2);
      }
      let maxHeight = Math.max(0, window.innerHeight - VIEWPORT_MARGIN * 2);
      if (hasTop) {
        maxHeight = Math.min(
          maxHeight,
          start.startTop + start.startHeight - VIEWPORT_MARGIN,
        );
      } else if (hasBottom) {
        maxHeight = Math.min(
          maxHeight,
          window.innerHeight - VIEWPORT_MARGIN - start.startTop,
        );
      }
      const next = clampResizedPanelSize(
        { width: rawWidth, height: rawHeight },
        maxWidth,
        maxHeight,
      );
      const nextLeft = hasLeft ? start.startLeft + (start.startWidth - next.width) : start.startLeft;
      const nextTop = hasTop ? start.startTop + (start.startHeight - next.height) : start.startTop;
      if (next.width !== this.panelSize.width || next.height !== this.panelSize.height) {
        changed = true;
      }
      this.panelSize = { width: next.width, height: next.height };
      this.applyGeometry();
      this.setCardPosition(nextLeft, nextTop);
    };

    const finish = (commit: boolean) => {
      if (!this.resizing) return;
      this.resizing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      handle?.removeEventListener('lostpointercapture', onLost);
      if (commit) {
        const normalized =
          normalizePanelSize(this.panelSize) ?? { ...PANEL_DEFAULT_SIZE };
        this.panelSize = normalized;
        this.applyGeometry();
        this.setCardPosition(this.left, this.top);
        if (changed) this.onSizeChange?.(normalized);
      } else {
        this.panelSize = normalizePanelSize({
          width: start.startWidth,
          height: start.startHeight,
        }) ?? { ...PANEL_DEFAULT_SIZE };
        this.applyGeometry();
        this.setCardPosition(start.startLeft, start.startTop);
      }
      try {
        handle?.releasePointerCapture?.(start.pointerId ?? 0);
      } catch {
        /* noop */
      }
    };
    const onUp = (event: PointerEvent) => {
      if (!matchesPointer(event)) return;
      finish(true);
    };
    const onCancel = () => finish(false);
    const onLost = () => finish(false);
    this.resizeCleanup = () => finish(false);
    handle?.addEventListener('lostpointercapture', onLost);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  private cancelResize(): void {
    if (this.resizing && this.resizeCleanup) this.resizeCleanup();
    this.resizeCleanup = null;
    this.resizing = false;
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

/**
 * FloatingWidget — 浮动控件 DOM 组装与交互。
 *
 * 在页面注入 Shadow DOM 宿主，内含：
 * - 圆形拖拽按钮（GrokBot 动画头像 + aria-label）
 * - 右键/长按快捷菜单
 * - iframe 面板容器（委托 ChatPanel）
 *
 * 所有样式封装在 closed shadow root 中，与宿主页面隔离。
 */

import { addToBlacklist, shouldMount } from './blacklist';
import { GrokBot } from './grokbot';
import { BotStateController } from './bot-state-controller';
import { mapAgentStatusToBotState } from './status-map';
import { translate } from '@/shared/i18n';
import { DEFAULT_ACCENT_COLOR, normalizeAccentColor } from '@/shared/accent-palette';
import type { PanelSize } from '@/shared/panel-size';
import type { FloatingButtonSettings } from '@/shared/types/storage';
import type { WidgetTabSessionSnapshot } from '@/shared/widget-session';
import { ConfigStore } from '@/shared/storage/config-store';
import {
  BUTTON_SIZE,
  DEFAULT_SIDE,
  DEFAULT_TOP,
  EYE_COLOR,
  WIDGET_VIEWPORT_MARGIN,
  resolveRestingTurn,
  type ButtonPosition,
} from './widget-geometry';
import { resolveDragSide } from './drag';
import { SHADOW_CSS } from './widget-styles';
import {
  applyButtonTransform,
  applyDragTransform,
  computeSnapPosition,
  effectiveTop,
} from './widget-position';
import { DragController } from './widget-drag-controller';
import { GazeTracker } from './widget-gaze';

/** 面板句柄：动态导入的 ChatPanel 在本模块使用的最小接口 */
interface ChatPanelHandle {
  readonly isOpen: boolean;
  markReloadOnNextOpen(): void;
  setAnchor(side: 'left' | 'right', top: number, ballLeft?: number | null): void;
  toggle(): void;
  destroy(): void;
  setSize(panelSize?: PanelSize): void;
  resetLayout(): void;
}

export class FloatingWidget {
  private settings: FloatingButtonSettings;
  private hostname: string;

  private host: HTMLDivElement | null = null;
  private shadowRoot: ShadowRoot | null = null;
  private btn: HTMLButtonElement | null = null;
  /** GrokBot 动画引擎；Canvas 2D 不可用时为 null（按钮仍可交互） */
  private bot: GrokBot | null = null;
  /** 当前主色（头像 bodyColor），随 preferences 热更新 */
  private accentColor: string;
  /** preferences 变更退订函数 */
  private unsubscribePreferences: (() => void) | null = null;
  /** 状态去抖 / 庆祝 / 复位逻辑（与 DOM 解耦的纯逻辑单元） */
  private readonly botState = new BotStateController({
    apply: (state) => {
      this.bot?.update({ state });
      this.btn?.setAttribute('data-bot-state', state);
    },
  });
  private menu: HTMLDivElement | null = null;
  private panelContainer: HTMLDivElement | null = null;
  /** ChatPanel 实例引用，延迟导入避免循环依赖 */
  private chatPanel: ChatPanelHandle | null = null;
  /** 正在进行的动态 import；并发点球时复用同一次加载 */
  private panelPromise: Promise<ChatPanelHandle> | null = null;

  private position: ButtonPosition;
  /** 拖拽过程中实时换边后的当前侧（用于迟滞判断；结束后清空） */
  private dragSide: 'left' | 'right' | null = null;
  private readonly dragController: DragController;

  private readonly gazeTracker: GazeTracker;

  /** 位置变更回调（防抖写入 storage） */
  private onPositionChange: ((pos: ButtonPosition) => void) | null = null;
  /** 尺寸变化回调（拖拽缩放松手后写入 storage） */
  private onSizeChange: ((size: PanelSize) => void) | null = null;
  /** 双击边框重置布局回调（写入默认位置并清理 panelSize） */
  private onLayoutReset: (() => void) | null = null;

  /** 浮窗开合变化回调（用户操作触发，用于按标签持久化） */
  private onPanelToggle: ((open: boolean) => void) | null = null;
  /**
   * 点球打开前询问后台：主界面存在时只定位，不打开第二份浮窗。
   * 返回 null/失败时按本地打开，保证后台不可用时浮窗仍可用。
   */
  private onOpenRequest:
    | (() => Promise<
        | { action: 'open'; session?: WidgetTabSessionSnapshot }
        | { action: 'focus-main' }
        | null
      >)
    | null = null;
  /** 打开意图处理中：连续快速点击只处理一次，避免重复请求/重复展开 */
  private openIntentBusy = false;
  /** 最近一次上报/恢复的开合状态，避免重复写后台 */
  private lastReportedOpen: boolean | null = null;
  /** 正在应用后台恢复状态：此时的开合变化不是用户操作，不回写 */
  private applyingSession = false;
  /** 后台分配的标签令牌：拼进 iframe 地址，随页面生命周期传递 */
  private tabSession: WidgetTabSessionSnapshot | null = null;
  /** 面板尚未创建时收到的「下次打开重载」标记 */
  private pendingReloadOnOpen = false;

  // 绑定的事件处理器引用（用于移除）
  private boundPointerDown: (e: PointerEvent) => void;
  private boundLostPointerCapture: () => void;
  private boundContextMenu: (e: Event) => void;
  private boundDocClick: (e: Event) => void;
  private boundWindowPointerMove: (e: PointerEvent) => void;
  private boundDocumentPointerLeave: () => void;
  private boundWindowBlur: () => void;
  private boundWindowResize: () => void;

  constructor(
    settings: FloatingButtonSettings,
    hostname: string,
    accentColor: string = DEFAULT_ACCENT_COLOR,
  ) {
    this.settings = settings;
    this.hostname = hostname;
    this.accentColor = normalizeAccentColor(accentColor);

    // 从 settings 读取初始位置或使用默认值
    const savedPos = settings.position;
    this.position = savedPos
      ? { side: savedPos.side, top: savedPos.top }
      : { side: DEFAULT_SIDE, top: DEFAULT_TOP };

    this.dragController = new DragController({
      getButton: () => this.btn,
      applyDrag: (offset) => this.applyDragTransform(offset),
      onTap: () => {
        this.setPanelPassthrough(false);
        void this.handleTogglePanel();
      },
      onLongPress: () => this.showMenuAtButton(),
      onSnap: (clientX, clientY) => this.snapToSide(clientX, clientY),
      onCancel: () => {
        this.setPanelPassthrough(false);
        this.dragSide = null;
        this.applyButtonTransform();
      },
    });

    this.gazeTracker = new GazeTracker({
      getButton: () => this.btn,
      getBot: () => this.bot,
    });

    // 绑定方法，确保 this 指向正确
    this.boundPointerDown = (e) => {
      // 手势期间让面板不拦截指针，快速拖动经过面板/iframe 也能持续收到 move
      this.setPanelPassthrough(true);
      this.dragController.pointerDown(e);
    };
    this.boundLostPointerCapture = () => this.dragController.cancel();
    this.boundContextMenu = this.onContextMenu.bind(this);
    this.boundDocClick = this.onDocClick.bind(this);
    this.boundWindowPointerMove = (e) => this.gazeTracker.handlePointerMove(e);
    this.boundDocumentPointerLeave = () => this.gazeTracker.reset();
    this.boundWindowBlur = () => this.gazeTracker.reset();
    this.boundWindowResize = () => this.applyButtonTransform();
  }

  /** 设置位置变更回调 */
  setOnPositionChange(fn: (pos: ButtonPosition) => void): void {
    this.onPositionChange = fn;
  }

  /** 设置浮窗开合回调；只上报用户主动的开合，不包含恢复动作 */
  setOnPanelToggle(fn: (open: boolean) => void): void {
    this.onPanelToggle = fn;
  }

  /** 设置面板尺寸变化回调 */
  setOnSizeChange(fn: (size: PanelSize) => void): void {
    this.onSizeChange = fn;
  }

  /** 设置布局重置回调 */
  setOnLayoutReset(fn: () => void): void {
    this.onLayoutReset = fn;
  }

  /** 设置点球打开前的后台意图回调（主界面存在时只聚焦；失败回退本地打开） */
  setOnOpenRequest(
    fn: () => Promise<
      | { action: 'open'; session?: WidgetTabSessionSnapshot }
      | { action: 'focus-main' }
      | null
    >,
  ): void {
    this.onOpenRequest = fn;
  }

  /**
   * 应用本标签的浮窗会话：恢复开合状态，并记住 iframe 需要的令牌。
   *
   * 只影响展示，不加载页面内容、不发送消息。同一页面的后续恢复
   * （如 bfcache）也走这里，因此不能只应用一次。
   */
  applyTabSession(
    session: WidgetTabSessionSnapshot,
    options?: { reload?: boolean },
  ): void {
    this.tabSession = session;
    if (options?.reload) {
      if (this.chatPanel) this.chatPanel.markReloadOnNextOpen();
      else this.pendingReloadOnOpen = true;
    }
    this.applyingSession = true;
    try {
      this.togglePanelTo(session.open);
    } finally {
      this.applyingSession = false;
    }
    this.lastReportedOpen = session.open;
  }

  /** 挂载到页面 */
  mount(): void {
    if (this.host) return;

    // 创建 Shadow host
    this.host = this.buildHost();
    document.documentElement.appendChild(this.host);

    // attach shadow root
    this.shadowRoot = this.host.attachShadow({ mode: 'closed' });

    // 渲染内部 DOM
    this.renderContent();

    // 订阅主色变更（headless 测试或 storage 不可用时静默跳过）
    this.subscribePreferences();

    // 绑定事件
    this.bindEvents();
  }

  /** 响应设置变更。返回 false 表示 widget 已被销毁（如 enabled 关闭或命中黑名单） */
  apply(nextSettings: FloatingButtonSettings): boolean {
    const prevPanelSize = this.settings.panelSize;
    const prevPosition = this.settings.position;
    this.settings = nextSettings;

    // enabled 关闭 → 销毁
    if (!shouldMount(nextSettings, this.hostname)) {
      this.destroy();
      return false;
    }

    // 面板已创建且尺寸变化 → 实时改样式（不重建 iframe）
    if (this.chatPanel && !samePanelSize(prevPanelSize, nextSettings.panelSize)) {
      this.chatPanel.setSize(nextSettings.panelSize);
    }

    // 位置更新；设置为 null 代表恢复默认位置
    const nextPos = nextSettings.position;
    if (nextPos) {
      if (
        nextPos.side !== this.position.side ||
        nextPos.top !== this.position.top
      ) {
        const prevSide = this.position.side;
        this.position = { side: nextPos.side, top: nextPos.top };
        this.applyButtonTransform();
        if (prevSide !== nextPos.side && this.bot) {
          this.bot.update({ turn: resolveRestingTurn(nextPos.side) });
        }
      }
    } else if (prevPosition) {
      const prevSide = this.position.side;
      this.position = { side: DEFAULT_SIDE, top: DEFAULT_TOP };
      this.applyButtonTransform();
      if (prevSide !== this.position.side && this.bot) {
        this.bot.update({ turn: resolveRestingTurn(this.position.side) });
      }
    }

    return true;
  }

  /** 销毁：停止动画引擎、移除 host，清理事件 */
  destroy(): void {
    if (this.unsubscribePreferences) {
      this.unsubscribePreferences();
      this.unsubscribePreferences = null;
    }
    this.unbindEvents();
    this.dragController.cancel();

    // 先停状态机，避免销毁过程中仍有去抖/庆祝定时器回调引擎
    this.botState.destroy();

    // 停止 rAF / 眨眼定时器 / 观察者，避免销毁后继续占用资源
    this.bot?.destroy();
    this.bot = null;

    if (this.chatPanel) {
      this.chatPanel.destroy();
    }
    this.chatPanel = null;

    if (this.host) {
      this.host.remove();
      this.host = null;
    }
    this.shadowRoot = null;
    this.btn = null;
    this.menu = null;
    this.panelContainer = null;
  }

  // ── 内部 DOM 构建 ──────────────────────────────────────

  private buildHost(): HTMLDivElement {
    const host = document.createElement('div');
    host.id = 'ba-floating-host';
    return host;
  }

  private renderContent(): void {
    if (!this.shadowRoot) return;

    // Style
    const styleEl = document.createElement('style');
    styleEl.textContent = SHADOW_CSS;
    this.shadowRoot.appendChild(styleEl);

    // 按钮
    this.btn = this.buildButton();
    this.shadowRoot.appendChild(this.btn);

    // 快捷菜单
    this.menu = this.buildMenu();
    this.shadowRoot.appendChild(this.menu);

    // 面板容器（iframe 预留）
    this.panelContainer = this.buildPanelContainer();
    this.shadowRoot.appendChild(this.panelContainer);

    // 应用初始定位
    this.applyButtonTransform();
  }

  private buildButton(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'float-btn';
    btn.dataset.botState = 'idle';
    btn.style.setProperty('--ba-accent', this.accentColor);
    const label = translate('widget.buttonAriaLabel');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);

    // 头像由 GrokBot 引擎绘制到 canvas；尺寸固定 60，引擎内部处理 DPR
    const canvas = document.createElement('canvas');
    canvas.width = BUTTON_SIZE;
    canvas.height = BUTTON_SIZE;
    canvas.setAttribute('aria-label', label);
    // 按钮本身已有 aria-label；canvas 仅作视觉呈现，避免读屏重复播报
    canvas.setAttribute('aria-hidden', 'true');
    btn.appendChild(canvas);

    // 展开态遮罩：球变为「收起聊天」入口
    const closeGlyph = document.createElement('span');
    closeGlyph.className = 'float-btn-close';
    closeGlyph.setAttribute('aria-hidden', 'true');
    closeGlyph.textContent = '×';
    btn.appendChild(closeGlyph);

    try {
      this.bot = new GrokBot(canvas, {
        state: 'idle',
        size: BUTTON_SIZE,
        autoBlink: true,
        ariaLabel: label,
        theme: { bodyColor: this.accentColor, eyeColor: EYE_COLOR },
        turn: resolveRestingTurn(this.position.side),
      });
    } catch {
      // 无 Canvas 2D 实现的宿主（如 jsdom/受限环境）：放弃动画但保留可见、可点击的按钮
      this.bot = null;
      btn.classList.add('avatar-unavailable');
      btn.style.background = this.accentColor;
    }

    // 阻止默认拖拽行为（canvas 不参与原生拖拽）
    btn.addEventListener('dragstart', (e) => e.preventDefault());

    return btn;
  }

  private buildMenu(): HTMLDivElement {
    const menu = document.createElement('div');
    menu.className = 'context-menu';

    const hideItem = document.createElement('button');
    hideItem.className = 'context-menu-item';
    hideItem.textContent = translate('widget.hideOnThisSite');
    hideItem.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handleHide();
    });

    menu.appendChild(hideItem);
    return menu;
  }

  private buildPanelContainer(): HTMLDivElement {
    const container = document.createElement('div');
    container.className = 'panel-container';
    return container;
  }

  // ── 主色订阅 ───────────────────────────────────────────

  /** 订阅 preferences 中的主色；旧版本配置缺省时回退暖橙 */
  private subscribePreferences(): void {
    if (this.unsubscribePreferences) return;
    try {
      this.unsubscribePreferences = ConfigStore.getInstance().onChange((changes) => {
        if (!changes.preferences) return;
        this.applyAccent(normalizeAccentColor(changes.preferences.accentColor));
      });
    } catch {
      // 纯 headless 环境（无 browser.storage）：保持构造时的颜色
      this.unsubscribePreferences = null;
    }
  }

  /** 热更新头像主色；Canvas 不可用时同步兜底按钮底色 */
  private applyAccent(accentColor: string): void {
    this.accentColor = accentColor;
    if (this.btn) {
      this.btn.style.setProperty('--ba-accent', accentColor);
    }
    if (this.bot) {
      this.bot.update({ theme: { bodyColor: accentColor, eyeColor: EYE_COLOR } });
    } else if (this.btn) {
      this.btn.style.background = accentColor;
    }
  }

  // ── 事件绑定 ───────────────────────────────────────────

  private bindEvents(): void {
    if (!this.btn) return;

    this.btn.addEventListener('pointerdown', this.boundPointerDown);
    this.btn.addEventListener('lostpointercapture', this.boundLostPointerCapture);
    this.btn.addEventListener('contextmenu', this.boundContextMenu);

    // 全局点击关闭菜单
    document.addEventListener('click', this.boundDocClick, true);

    // 视口变化后把按钮重新收敛回可视区域（显示修正，不回写配置）
    window.addEventListener('resize', this.boundWindowResize);

    // 眼睛追踪仅在头像引擎可用时启用（Canvas 降级时无追踪目标）
    if (this.bot) {
      window.addEventListener('pointermove', this.boundWindowPointerMove, { passive: true });
      document.addEventListener('pointerleave', this.boundDocumentPointerLeave);
      window.addEventListener('blur', this.boundWindowBlur);
    }
  }

  private unbindEvents(): void {
    if (this.btn) {
      this.btn.removeEventListener('pointerdown', this.boundPointerDown);
      this.btn.removeEventListener('lostpointercapture', this.boundLostPointerCapture);
      this.btn.removeEventListener('contextmenu', this.boundContextMenu);
    }
    document.removeEventListener('click', this.boundDocClick, true);
    window.removeEventListener('pointermove', this.boundWindowPointerMove);
    window.removeEventListener('resize', this.boundWindowResize);
    document.removeEventListener('pointerleave', this.boundDocumentPointerLeave);
    window.removeEventListener('blur', this.boundWindowBlur);
    this.gazeTracker.destroy();
  }

  // ── 拖拽处理 ───────────────────────────────────────────

  // ── 右键/快捷菜单 ──────────────────────────────────────

  private onContextMenu(e: Event): void {
    e.preventDefault();
    this.showMenuAtButton();
  }

  private showMenuAtButton(): void {
    if (!this.menu || !this.btn) return;

    const btnRect = this.btn.getBoundingClientRect();
    const menuSide = this.position.side;

    // 菜单位置：在按钮旁边
    const menuStyle = this.menu.style;
    if (menuSide === 'left') {
      menuStyle.left = `${btnRect.right + 8}px`;
      menuStyle.right = 'auto';
    } else {
      menuStyle.right = `${window.innerWidth - btnRect.left + 8}px`;
      menuStyle.left = 'auto';
    }
    menuStyle.top = `${Math.max(8, btnRect.top - 4)}px`;
    this.menu.classList.add('visible');
  }

  private hideMenu(): void {
    if (!this.menu) return;
    this.menu.classList.remove('visible');
  }

  private onDocClick(e: Event): void {
    // 点击菜单外部 → 隐藏
    if (this.menu && !this.menu.contains(e.target as Node)) {
      this.hideMenu();
    }
  }

  // ── "在此站点隐藏" ─────────────────────────────────────

  private async handleHide(): Promise<void> {
    this.hideMenu();

    // 原子读-改-写：从 store 取最新 settings 再修改，防止基于过期 this.settings 覆盖并发写入
    const store = ConfigStore.getInstance();
    const current = await store.get<FloatingButtonSettings>('floatingButtonSettings');
    const newBlacklist = addToBlacklist(current.blacklist, this.hostname);
    const newSettings: FloatingButtonSettings = {
      ...current,
      blacklist: newBlacklist,
    };

    await store.set('floatingButtonSettings', newSettings);
    // storage.onChanged 会触发 apply() → shouldMount 返回 false → destroy()
    // 这里直接 destroy 作为兜底
    this.destroy();
  }

  // ── 面板 ───────────────────────────────────────────────

  /** 按需创建 ChatPanel；并发调用共享同一次动态 import，避免重复 iframe */
  private ensurePanel(): Promise<ChatPanelHandle> {
    if (this.chatPanel) return Promise.resolve(this.chatPanel);
    if (!this.panelPromise) {
      this.panelPromise = import('./panel')
        .then(({ ChatPanel }) => {
          if (!this.panelContainer) throw new Error('浮窗容器不存在');
          const panel = new ChatPanel(
            this.panelContainer,
            this.position.side,
            // Canvas 不可用时 bot 为 null：apply 里用可选链兜底，不影响面板功能
            (state, reason) => this.botState.handle(mapAgentStatusToBotState(state), reason),
            // 面板关闭（标题栏按钮、iframe close-request 或再次点球）→ 复位头像与球外观
            () => {
              this.botState.reset();
              this.syncToggleState(false);
              this.reportOpen(false);
            },
            {
              panelSize: this.settings.panelSize,
              ballTop: effectiveTop(this.position.top, window.innerHeight),
              sessionToken: this.tabSession?.token,
              onSizeChange: (size) => this.onSizeChange?.(size),
              onResetLayout: () => this.handleResetLayout(),
            },
          );
          if (this.pendingReloadOnOpen) {
            panel.markReloadOnNextOpen();
            this.pendingReloadOnOpen = false;
          }
          this.chatPanel = panel;
          return panel;
        })
        .finally(() => {
          this.panelPromise = null;
        });
    }
    return this.panelPromise;
  }

  private setPanelOpen(open: boolean): Promise<void> {
    const existing = this.chatPanel;
    if (existing) {
      // 已有面板时同步切换，保证点击立即生效（关闭动画/头像复位不延后一拍）
      this.applyPanelOpen(existing, open);
      return Promise.resolve();
    }
    return this.ensurePanel()
      .then((panel) => this.applyPanelOpen(panel, open))
      .catch(() => {
        // 面板加载失败：球保持可用，用户可稍后重试
      });
  }

  /** 双击边框或外部重置：恢复默认 380×640 与默认球位置，并写回存储 */
  private handleResetLayout(): void {
    const prevSide = this.position.side;
    this.position = { side: DEFAULT_SIDE, top: DEFAULT_TOP };
    this.applyButtonTransform();
    if (prevSide !== this.position.side && this.bot) {
      this.bot.update({ turn: resolveRestingTurn(this.position.side) });
    }
    this.chatPanel?.resetLayout();
    if (this.onLayoutReset) {
      this.onLayoutReset();
    } else {
      this.onPositionChange?.(this.position);
    }
  }

  private applyPanelOpen(panel: ChatPanelHandle, open: boolean): void {
    panel.setAnchor(this.position.side, effectiveTop(this.position.top, window.innerHeight));
    if (panel.isOpen !== open) panel.toggle();
    this.syncToggleState();
    this.reportOpen(panel.isOpen);
  }

  private async handleTogglePanel(): Promise<void> {
    this.hideMenu();
    if (!this.panelContainer) return;

    if (this.chatPanel?.isOpen) {
      await this.setPanelOpen(false);
      return;
    }
    if (this.openIntentBusy) return;
    this.openIntentBusy = true;
    try {
      const decision = await this.onOpenRequest?.().catch(() => null);
      if (decision?.action === 'focus-main') {
        // 主界面已存在：只定位聊天标签，不打开第二份浮窗。
        this.syncToggleState(false);
        return;
      }
      if (decision?.session) {
        const previous = this.tabSession;
        this.tabSession = decision.session;
        // 会话已在主界面切换过：下次打开从头加载，避免旧草稿/旧会话覆盖。
        if (previous && previous.conversationId !== decision.session.conversationId) {
          if (this.chatPanel) this.chatPanel.markReloadOnNextOpen();
          else this.pendingReloadOnOpen = true;
        }
      }
      await this.setPanelOpen(true);
    } finally {
      this.openIntentBusy = false;
    }
  }

  /** 恢复到后台记录的开合状态；恢复动作本身不回写 */
  private togglePanelTo(open: boolean): void {
    if (!this.panelContainer) return;
    if ((this.chatPanel?.isOpen ?? false) === open) {
      this.syncToggleState(open);
      return;
    }
    void this.setPanelOpen(open);
  }

  /** 上报用户主动的开合；恢复过程中的开合不写回后台 */
  private reportOpen(open: boolean): void {
    if (this.applyingSession) return;
    if (this.lastReportedOpen === open) return;
    this.lastReportedOpen = open;
    this.onPanelToggle?.(open);
  }

  /** 让悬浮球在「打开聊天 / 收起聊天」两种入口之间切换 */
  private syncToggleState(open: boolean = this.chatPanel?.isOpen ?? false): void {
    if (!this.btn) return;
    this.btn.classList.toggle('is-open', open);
    const label = translate(open ? 'widget.collapseAriaLabel' : 'widget.buttonAriaLabel');
    this.btn.setAttribute('aria-label', label);
    this.btn.setAttribute('title', label);
  }

  // ── 定位辅助 ───────────────────────────────────────────

  /** 应用吸附定位（无拖拽状态） */
  private applyButtonTransform(): void {
    this.dragSide = null;
    if (this.btn) applyButtonTransform(this.btn, this.position, window.innerHeight);
    this.chatPanel?.setAnchor(
      this.position.side,
      effectiveTop(this.position.top, window.innerHeight),
    );
  }

  /** 应用拖拽期间的瞬时 transform，并实时联动已打开浮窗（含中线 ±16px 迟滞换边） */
  private applyDragTransform(offset: { x: number; y: number }): void {
    if (this.btn) {
      applyDragTransform(this.btn, this.position, offset, window.innerHeight);
    }

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const baseBallLeft =
      this.position.side === 'left'
        ? WIDGET_VIEWPORT_MARGIN
        : viewportWidth - WIDGET_VIEWPORT_MARGIN - BUTTON_SIZE;
    const currentSide = this.dragSide ?? this.position.side;
    const liveBallLeft = baseBallLeft + offset.x;
    const nextSide = resolveDragSide(
      liveBallLeft + BUTTON_SIZE / 2,
      viewportWidth,
      currentSide,
    );
    this.dragSide = nextSide;
    const baseTop = effectiveTop(this.position.top, viewportHeight);
    this.chatPanel?.setAnchor(nextSide, baseTop + offset.y, liveBallLeft);
  }

  /** 拖拽手势期间临时让浮窗不拦截指针（避免经过 iframe 时丢失 move 事件） */
  private setPanelPassthrough(active: boolean): void {
    this.panelContainer?.classList.toggle('drag-passthrough', active);
  }

  /** 松手后计算吸附位置 */
  private snapToSide(clientX: number, clientY: number): void {
    this.setPanelPassthrough(false);
    const prevSide = this.position.side;
    this.position = computeSnapPosition(clientX, clientY, window.innerWidth, window.innerHeight);
    this.applyButtonTransform();
    if (prevSide !== this.position.side && this.bot) {
      this.bot.update({ turn: resolveRestingTurn(this.position.side) });
    }

    // 通知外部（延迟写入 storage）
    this.onPositionChange?.(this.position);
  }
}

/** 比较两个可选面板尺寸是否一致 */
function samePanelSize(a: PanelSize | undefined, b: PanelSize | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.width === b.width && a.height === b.height;
}

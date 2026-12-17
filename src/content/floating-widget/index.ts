/**
 * 浮动控件入口模块。
 *
 * startFloatingWidget() 是 content script 侧唯一对外暴露的启动函数。
 * 负责读取配置、判定挂载条件、创建/销毁 FloatingWidget 实例、
 * 按标签恢复浮窗开合状态、订阅 storage 变更以实现热挂载/热卸载。
 */

import { FloatingWidget } from './widget';
import { shouldMount } from './blacklist';
import { ConfigStore } from '@/shared/storage/config-store';
import { DEFAULT_ACCENT_COLOR, normalizeAccentColor } from '@/shared/accent-palette';
import {
  loadWidgetTabSession,
  requestWidgetOpenIntent,
  updateWidgetTabSession,
} from '@/shared/widget-session-client';
import {
  isWidgetTabSessionPingMessage,
  isWidgetTabSessionSyncMessage,
  type WidgetTabSessionSnapshot,
} from '@/shared/widget-session';
import type { FloatingButtonSettings, UserPreferences } from '@/shared/types/storage';
import type { PanelSize } from '@/shared/panel-size';

/** 全局唯一实例引用 */
let activeWidget: FloatingWidget | null = null;
/** storage onChange 取消订阅函数 */
let unsubscribe: (() => void) | null = null;
/** 位置写入防抖 timer */
let positionDebounceTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * 最近一次读到的主色，供黑名单开关后重建实例时沿用；
 * 运行中的头像热更新由 FloatingWidget 自己订阅 preferences，避免 content 入口承担渲染职责。
 */
let accentColor = DEFAULT_ACCENT_COLOR;
/** 本标签的浮窗会话（只含会话 ID、开合与令牌），随页面生命周期缓存 */
let tabSession: WidgetTabSessionSnapshot | null = null;
/** 上报序号：异步读取返回时若已有更新的用户操作，丢弃旧结果 */
let sessionRevision = 0;
/** bfcache 恢复监听 */
let pageShowHandler: ((event: PageTransitionEvent) => void) | null = null;
/** 后台推送的展示迁移/互斥收起同步监听 */
let sessionSyncListener:
  | ((message: unknown, sender?: unknown, sendResponse?: (response: unknown) => void) => unknown)
  | null = null;

/**
 * 启动浮动控件（仅在 content script 中调用）。
 * - 读取 floatingButtonSettings 与 preferences.accentColor
 * - 调用 shouldMount() 判定是否挂载；不挂载的页面既不注入也不读取标签会话
 * - 恢复本标签的浮窗开合状态
 * - 挂载成功后订阅 storage.onChanged 实现热更新
 */
export async function startFloatingWidget(): Promise<void> {
  const store = ConfigStore.getInstance();
  const settings = await store.get<FloatingButtonSettings>('floatingButtonSettings');
  const preferences = await store.get<UserPreferences>('preferences');
  accentColor = normalizeAccentColor(preferences.accentColor);
  const hostname = window.location.hostname;

  // 首次判定：禁用站点/黑名单不注入，也不读取标签会话
  if (!shouldMount(settings, hostname)) return;

  // 先拿到标签会话再挂载，确保用户第一次点球时 iframe 已带令牌
  tabSession = await loadWidgetTabSession();

  mountWidget(settings, hostname);

  // 后台可推送展示迁移（前台新标签跟随）或同会话互斥收起；只应用展示状态
  const runtimeOnMessage = (
    browser as unknown as {
      runtime?: {
        onMessage?: {
          addListener?: (fn: (...args: any[]) => unknown) => void;
          removeListener?: (fn: (...args: any[]) => unknown) => void;
        };
      };
    }
  ).runtime?.onMessage;
  if (runtimeOnMessage?.addListener) {
    const listener = (
      message: unknown,
      _sender?: unknown,
      sendResponse?: (response: unknown) => void,
    ) => {
      if (isWidgetTabSessionPingMessage(message)) {
        // 仅已挂载浮窗的内容脚本会响应，用于后台迁移前确认目标页可接收展示。
        sendResponse?.({ ok: true });
        return;
      }
      if (!isWidgetTabSessionSyncMessage(message)) return;
      sessionRevision += 1;
      tabSession = message.session;
      activeWidget?.applyTabSession(message.session, { reload: message.reload === true });
      sendResponse?.({ ok: true });
    };
    sessionSyncListener = listener;
    runtimeOnMessage.addListener(listener);
  }

  // bfcache 恢复：页面被冻结期间记录可能已在同一标签的其他页面更新，
  // 以后台记录为准重新同步开合，不让旧视图覆盖较新状态。
  pageShowHandler = (event) => {
    if (!event.persisted) return;
    void resyncTabSession();
  };
  window.addEventListener('pageshow', pageShowHandler);

  // 订阅 storage 变更
  unsubscribe = store.onChange((changes) => {
    if (changes.preferences) {
      accentColor = normalizeAccentColor(changes.preferences.accentColor);
    }

    const newSettings = changes.floatingButtonSettings;
    if (newSettings === undefined) return;

    if (activeWidget) {
      const stillAlive = activeWidget.apply(newSettings);
      if (!stillAlive) {
        // apply 内部已 destroy，置空引用后重新判断挂载
        activeWidget = null;
        if (shouldMount(newSettings, hostname)) {
          mountWidget(newSettings, hostname);
        }
      }
    } else {
      // 当前无实例但配置变更后应挂载
      if (shouldMount(newSettings, hostname)) {
        mountWidget(newSettings, hostname);
      }
    }
  });
}

/** 创建并挂载 FloatingWidget 实例 */
function mountWidget(settings: FloatingButtonSettings, hostname: string): void {
  if (activeWidget) {
    activeWidget.destroy();
    activeWidget = null;
  }

  activeWidget = new FloatingWidget(settings, hostname, accentColor);

  // 位置变更回调：防抖写入 storage
  activeWidget.setOnPositionChange((pos) => {
    if (positionDebounceTimer) clearTimeout(positionDebounceTimer);
    positionDebounceTimer = setTimeout(async () => {
      try {
        const current =
          await ConfigStore.getInstance().get<FloatingButtonSettings>('floatingButtonSettings');
        await ConfigStore.getInstance().set('floatingButtonSettings', {
          ...current,
          position: { side: pos.side, top: pos.top },
        });
      } catch {
        // 静默忽略写入错误（如 storage 不可用）
      }
    }, 300);
  });

  // 拖拽边框缩放松手 → 只更新 panelSize，保留其它设置（含旧 panelWidth 原值）
  if (typeof activeWidget.setOnSizeChange === 'function') {
    activeWidget.setOnSizeChange((size: PanelSize) => {
      void (async () => {
        try {
          const store = ConfigStore.getInstance();
          const current = await store.get<FloatingButtonSettings>('floatingButtonSettings');
          await store.set('floatingButtonSettings', { ...current, panelSize: size });
        } catch {
          // 静默忽略写入错误
        }
      })();
    });
  }

  // 双击边框重置布局 → 清除 panelSize 并恢复默认位置
  if (typeof activeWidget.setOnLayoutReset === 'function') {
    activeWidget.setOnLayoutReset(() => {
      // 取消尚未执行的拖拽位置防抖写入，避免重置后又被旧位置覆盖
      if (positionDebounceTimer) {
        clearTimeout(positionDebounceTimer);
        positionDebounceTimer = null;
      }
      void (async () => {
        try {
          const store = ConfigStore.getInstance();
          const current = await store.get<FloatingButtonSettings>('floatingButtonSettings');
          const next: FloatingButtonSettings = { ...current, position: null };
          delete next.panelSize;
          await store.set('floatingButtonSettings', next);
        } catch {
          // 静默忽略写入错误
        }
      })();
    });
  }

  // 点球打开前询问后台：主界面存活时只定位聊天标签，不重复展开浮窗。
  if (typeof activeWidget.setOnOpenRequest === 'function') {
    activeWidget.setOnOpenRequest(async () => {
      const response = await requestWidgetOpenIntent(tabSession?.token);
      if (!response || 'error' in response) return null;
      if (response.action === 'focus-main') return { action: 'focus-main' };
      if (response.session) {
        sessionRevision += 1;
        tabSession = response.session;
        return { action: 'open', session: response.session };
      }
      return { action: 'open' };
    });
  }

  // 用户主动开合 → 按标签持久化；恢复动作不会触发这里
  activeWidget.setOnPanelToggle((open) => {
    sessionRevision += 1;
    const revision = sessionRevision;
    void updateWidgetTabSession({
      ...(tabSession?.token ? { token: tabSession.token } : {}),
      open,
    }).then((session) => {
      // 后续还有更新的操作时，旧响应不覆盖本地缓存
      if (session && revision === sessionRevision) tabSession = session;
    });
  });

  activeWidget.mount();

  // 挂载后再恢复开合：打开浮窗需要已存在的面板容器
  if (tabSession) activeWidget.applyTabSession(tabSession);
}

/** 重新读取后台记录并同步开合；失败或期间有更新的用户操作时保持现状 */
async function resyncTabSession(): Promise<void> {
  const revision = sessionRevision;
  const session = await loadWidgetTabSession(tabSession?.token);
  if (!session || revision !== sessionRevision) return;
  tabSession = session;
  activeWidget?.applyTabSession(session);
}

/**
 * 销毁浮动控件并清理所有监听（主要用于测试/卸载）。
 * 生产环境中由 FloatingWidget.destroy() 触发时会自动处理，
 * 此处作为扩展点暴露。
 */
export function stopFloatingWidget(): void {
  if (positionDebounceTimer) {
    clearTimeout(positionDebounceTimer);
    positionDebounceTimer = null;
  }

  if (pageShowHandler) {
    window.removeEventListener('pageshow', pageShowHandler);
    pageShowHandler = null;
  }

  if (sessionSyncListener) {
    const runtimeOnMessage = (
      browser as unknown as {
        runtime?: { onMessage?: { removeListener?: (fn: (message: unknown) => void) => void } };
      }
    ).runtime?.onMessage;
    runtimeOnMessage?.removeListener?.(sessionSyncListener as (...args: any[]) => unknown);
    sessionSyncListener = null;
  }

  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }

  if (activeWidget) {
    activeWidget.destroy();
    activeWidget = null;
  }
}

import {
  JsonRpcErrorCode,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type BrowserState,
} from '@/shared/types';
import { JsonRpcRouter } from './jsonrpc-router';
import { RpcPolicy } from './rpc-policy';
import { TabsProxy } from './proxies/tabs-proxy';
import { WindowsProxy } from './proxies/windows-proxy';
import { GroupsProxy } from './proxies/groups-proxy';
import { HistoryProxy } from './proxies/history-proxy';
import { BookmarksProxy } from './proxies/bookmarks-proxy';
import { DownloadsProxy } from './proxies/downloads-proxy';
import { CookiesProxy } from './proxies/cookies-proxy';
import { SessionsProxy } from './proxies/sessions-proxy';
import { StorageProxy } from './proxies/storage-proxy';
import { BrowserEventHub } from './browser-event-hub';
import { CapabilityDetector } from './capability-detector';
import { ContentBridge } from './content-bridge';
import { ManagementProxy } from './proxies/management-proxy';
import { PrivacyProxy } from './proxies/privacy-proxy';
import { ProxySettingsProxy } from './proxies/proxy-proxy';
import { DebuggerProxy } from './proxies/debugger-proxy';
import { DnrProxy } from './proxies/dnr-proxy';
import { AsrProxy } from './asr-proxy';
import { PageTargets } from './page-targets';
import { SplitView } from './split-view';
import { WidgetSplitController } from './widget-split';
import {
  WidgetTabSessionStore,
  getWidgetSessionStorage,
  handleWidgetTabSessionMessage,
} from './widget-session';
import {
  WIDGET_TAB_SESSION_PING,
  WIDGET_TAB_SESSION_SYNC,
  isWidgetOpenIntentRequest,
  isWidgetTabSessionMessage,
  isWidgetTabSessionPingResponse,
  isWidgetTabSessionSyncAck,
  type WidgetTabSessionPingMessage,
  type WidgetTabSessionSnapshot,
  type WidgetTabSessionSyncMessage,
} from '@/shared/widget-session';
import { WidgetFollowController } from './widget-follow';
import { ConfigStore } from '@/shared/storage/config-store';
import type {
  AgentSettings,
  FloatingButtonSettings,
  UserPreferences,
} from '@/shared/types/storage';
import { BrowserEvent } from '@/adapters/types';
import { getAdapter } from '@/adapters';
import { registerBuiltinSkills } from '@/shared/skills/builtin-skills';
import { AGENT_RUN_PORT } from '@/shared/agent-run';
import { AgentRunHost, type AgentRunMessageStore } from './agent-run-host';
import { LocalRpcClient } from './local-rpc-client';
import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';
import { buildAgentDeps } from '@/agent/agent-run-engine';
import { createBackgroundContinuationHooks } from './run-continuation';

export function initBackground(): {
  router: JsonRpcRouter;
  eventHub: BrowserEventHub;
  rpcPolicy: RpcPolicy;
  createTargetSession: (trustedWindowId?: number, callerTabId?: number) => PageTargets;
  destroy: () => void;
} {
  const adapter = getAdapter();
  const router = new JsonRpcRouter();
  const rpcPolicy = new RpcPolicy(adapter);
  const tabsProxy = new TabsProxy(adapter);
  const windowsProxy = new WindowsProxy(adapter);
  const groupsProxy = new GroupsProxy(adapter);
  const historyProxy = new HistoryProxy(adapter);
  const bookmarksProxy = new BookmarksProxy(adapter);
  const downloadsProxy = new DownloadsProxy(adapter);
  const cookiesProxy = new CookiesProxy(adapter);
  const sessionsProxy = new SessionsProxy(adapter);
  const storageProxy = new StorageProxy(adapter);
  const eventHub = new BrowserEventHub(adapter);
  const capabilityDetector = new CapabilityDetector(adapter);
  const contentBridge = new ContentBridge();
  const managementProxy = new ManagementProxy(adapter);
  const privacyProxy = new PrivacyProxy(adapter);
  const proxySettingsProxy = new ProxySettingsProxy(adapter);
  const debuggerProxy = new DebuggerProxy(adapter);
  const dnrProxy = new DnrProxy(adapter);
  const asrProxy = new AsrProxy();
  const splitView = new SplitView(adapter);
  let widgetSplit: WidgetSplitController | null = null;
  const requireWidgetSplit = (): WidgetSplitController => {
    if (!widgetSplit) throw new Error('浮窗分屏协调器尚未初始化');
    return widgetSplit;
  };
  /** 每个连接创建独立目标会话；窗口固定后不与其他连接共享授权。 */
  const createTargetSession = (trustedWindowId?: number, callerTabId?: number) =>
    new PageTargets(adapter, trustedWindowId, callerTabId);
  const requireTargetSession = (context?: { pageTargetSession?: PageTargets }) => {
    if (!context?.pageTargetSession) throw new Error('缺少本连接的网页目标会话');
    return context.pageTargetSession;
  };

  /** 页面工具必须带明确 tabId；绝不回退到活动标签页，否则会猜测操作目标。 */
  const resolveContentTabId = async (tabId: unknown): Promise<number> => {
    if (typeof tabId === 'number' && Number.isFinite(tabId)) return tabId;
    throw new Error('content.execute 需要明确的 tabId，不会回退到活动标签页');
  };

  // ── Tabs ────────────────────────────────────────────
  router.register('tabs.query', (p) => tabsProxy.query(p as any));
  router.register('tabs.get', (p) => tabsProxy.get(p as any));
  router.register('tabs.create', (p) => tabsProxy.create(p as any));
  router.register('tabs.update', (p) => tabsProxy.update(p as any));
  router.register('tabs.reload', (p) => tabsProxy.reload(p as any));
  router.register('tabs.remove', (p) => tabsProxy.remove(p as any));
  router.register('tabs.move', (p) => tabsProxy.move(p as any));
  router.register('tabs.group', (p) => tabsProxy.group(p as any));
  router.register('tabs.ungroup', (p) => tabsProxy.ungroup(p as any));

  // ── Windows ─────────────────────────────────────────
  router.register('windows.getAll', (p) => windowsProxy.getAll(p as any));
  router.register('windows.get', (p) => windowsProxy.get(p as any));
  router.register('windows.getCurrent', (p) => windowsProxy.getCurrent(p as any));
  router.register('windows.getLastFocused', (p) => windowsProxy.getLastFocused(p as any));
  router.register('windows.create', (p) => windowsProxy.create(p as any));
  router.register('windows.update', (p) => windowsProxy.update(p as any));
  router.register('windows.remove', (p) => windowsProxy.remove(p as any));

  // ── TabGroups ───────────────────────────────────────
  router.register('tabGroups.query', (p) => groupsProxy.query(p as any));
  router.register('tabGroups.update', (p) => groupsProxy.update(p as any));

  // ── History ─────────────────────────────────────────
  router.register('history.search', (p) => historyProxy.search(p as any));
  router.register('history.delete', (p) => historyProxy.delete(p as any));
  router.register('history.deleteAll', () => historyProxy.deleteAll());

  // ── Bookmarks ───────────────────────────────────────
  router.register('bookmarks.search', (p) => bookmarksProxy.search(p as any));
  router.register('bookmarks.create', (p) => bookmarksProxy.create(p as any));
  router.register('bookmarks.update', (p) => bookmarksProxy.update(p as any));
  router.register('bookmarks.get', (p) => bookmarksProxy.get(p as any));
  router.register('bookmarks.move', (p) => bookmarksProxy.move(p as any));
  router.register('bookmarks.delete', (p) => bookmarksProxy.remove(p as any));
  router.register('bookmarks.getTree', () => bookmarksProxy.getTree());

  // ── Downloads ───────────────────────────────────────
  router.register('downloads.search', (p) => downloadsProxy.search(p as any));
  router.register('downloads.download', (p) => downloadsProxy.download(p as any));
  router.register('downloads.erase', (p) => downloadsProxy.erase(p as any));
  router.register('downloads.open', (p) => downloadsProxy.open(p as any));
  router.register('downloads.cancel', (p) => downloadsProxy.cancel(p as any));
  router.register('downloads.pause', (p) => downloadsProxy.pause(p as any));
  router.register('downloads.resume', (p) => downloadsProxy.resume(p as any));

  // ── Cookies ─────────────────────────────────────────
  router.register('cookies.get', (p) => cookiesProxy.get(p as any));
  router.register('cookies.getAll', (p) => cookiesProxy.getAll(p as any));
  router.register('cookies.set', (p) => cookiesProxy.set(p as any));
  router.register('cookies.remove', (p) => cookiesProxy.remove(p as any));
  router.register('cookies.getAllCookieStores', () => cookiesProxy.getAllCookieStores());

  // ── Sessions ────────────────────────────────────────
  router.register('sessions.restore', (p) => sessionsProxy.restore(p as any));
  router.register('sessions.list', (p) => sessionsProxy.list(p as any));

  // ── Storage ─────────────────────────────────────────
  router.register('storage.local.get', (p) => storageProxy.get(p as any));
  router.register('storage.local.set', (p) => storageProxy.set(p as any));
  router.register('storage.local.remove', (p) => storageProxy.remove(p as any));

  // ── Notifications ───────────────────────────────────
  router.register('notifications.create', (p) => adapter.notifications.create(p as any));

  // ── 运行起点上下文快照 ────────────────────────────
  router.register('browser.getState', async () => {
    const [tabs, windows, tabGroups] = await Promise.all([
      adapter.tabs.query({}),
      adapter.windows.getAll(),
      adapter.tabGroups.query({}),
    ]);
    return { windows, tabs, tabGroups, capturedAt: Date.now() };
  });

  // ── ASR 短期凭证（长期 key 仅后台使用） ─────────────
  router.register('asr.openaiClientSecret', (p) =>
    asrProxy.openAiClientSecret(p as { providerId?: unknown }),
  );

  // ── 网页操作目标 ─────────────────────────────────────
  router.register('target.registerWindow', (p, context) =>
    requireTargetSession(context).registerWindow(p as any),
  );
  router.register('target.listCandidates', (p, context) =>
    requireTargetSession(context).listCandidates(p as any),
  );
  router.register('target.verify', (p, context) => requireTargetSession(context).verify(p as any));
  router.register('target.verifyTabs', (p, context) =>
    requireTargetSession(context).verifyTabs(p as any),
  );
  router.register('target.focus', (p, context) => requireTargetSession(context).focus(p as any));

  // ── 原生分屏 ─────────────────────────────────────────
  router.register('split.capability', async () => splitView.capability());
  router.register('split.open', (p, context) => {
    const senderTabId = context?.sender?.tab?.id;
    if (senderTabId !== undefined && widgetSplit?.hasActiveHandoffForChatTab(senderTabId)) {
      return Promise.resolve({
        status: 'occupied',
        capability: splitView.capability(),
        detail: 'handoff-active',
      });
    }
    return splitView.open(requireTargetSession(context), p as any);
  });
  router.register('split.exit', (p, context) =>
    splitView.exit(requireTargetSession(context), p as any),
  );
  router.register('split.expandWidget', (p, context) => {
    const params = (p ?? {}) as Record<string, unknown>;
    return requireWidgetSplit().expand({
      token: typeof params.token === 'string' ? params.token : undefined,
      conversationId:
        typeof params.conversationId === 'string' || params.conversationId === null
          ? (params.conversationId as string | null)
          : null,
      pendingInput: params.pendingInput,
      senderTabId: context?.sender?.tab?.id,
      senderWindowId:
        context?.sender?.tab?.windowId ?? context?.pageTargetSession?.getTrustedWindowId(),
    });
  });
  router.register('split.claimHandoff', (p, context) => {
    const params = (p ?? {}) as Record<string, unknown>;
    return requireWidgetSplit().claimHandoff({
      handoffId: typeof params.handoffId === 'string' ? params.handoffId : undefined,
      senderTabId: context?.sender?.tab?.id,
    });
  });
  router.register('split.confirmHandoff', (p, context) => {
    const params = (p ?? {}) as Record<string, unknown>;
    return requireWidgetSplit().confirmHandoff({
      handoffId: typeof params.handoffId === 'string' ? params.handoffId : undefined,
      senderTabId: context?.sender?.tab?.id,
      trustedWindowId: context?.pageTargetSession?.getTrustedWindowId(),
      ok: params.ok === true,
      conversationId:
        typeof params.conversationId === 'string' || params.conversationId === null
          ? (params.conversationId as string | null)
          : undefined,
    });
  });
  router.register('split.syncSelection', (p, context) => {
    const params = (p ?? {}) as Record<string, unknown>;
    return requireWidgetSplit().syncSelection({
      handoffId: typeof params.handoffId === 'string' ? params.handoffId : undefined,
      conversationId:
        typeof params.conversationId === 'string' || params.conversationId === null
          ? (params.conversationId as string | null)
          : null,
      senderTabId: context?.sender?.tab?.id,
      trustedWindowId: context?.pageTargetSession?.getTrustedWindowId(),
    });
  });
  router.register('split.takePendingInput', (p, context) => {
    const params = (p ?? {}) as Record<string, unknown>;
    return requireWidgetSplit().takePendingInput({
      handoffId: typeof params.handoffId === 'string' ? params.handoffId : undefined,
      senderTabId: context?.sender?.tab?.id,
      trustedWindowId: context?.pageTargetSession?.getTrustedWindowId(),
    });
  });
  router.register('split.returnToWidget', (p, context) => {
    const params = (p ?? {}) as Record<string, unknown>;
    const trustedWindowId = requireTargetSession(context).getTrustedWindowId();
    return requireWidgetSplit().returnToWidget(
      {
        conversationId:
          typeof params.conversationId === 'string' || params.conversationId === null
            ? (params.conversationId as string | null)
            : null,
        pair: params.pair,
        senderTabId: context?.sender?.tab?.id,
        trustedWindowId,
      },
      trustedWindowId,
    );
  });

  // ── Capability & Content ────────────────────────────
  router.register('capability.detect', async () => capabilityDetector.detect());
  router.register('content.execute', async (p, context) => {
    const params = p as any;
    const tabId = await resolveContentTabId(params.tabId);
    await requireTargetSession(context).assertOperable(tabId);
    return contentBridge.sendToContent(tabId, params.method, params.params);
  });

  // ── Screenshot ──────────────────────────────────────
  router.register('tabs.captureScreenshot', async (p) => {
    const params = p as any;
    const format = (params.format ?? 'png') as 'png' | 'jpeg';
    const quality = params.quality as number | undefined;

    const tabs = await adapter.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab?.windowId) {
      return { success: false, error: '未找到当前活动标签页' };
    }

    const dataUrl = await (browser.tabs as any).captureVisibleTab(tab.windowId, {
      format,
      quality,
    });
    return { success: true, data: dataUrl };
  });

  // ── Markdown Viewer ─────────────────────────────────
  router.register('page.viewMarkdown', async (p) => {
    const params = p as any;
    const markdown = params.markdown as string;

    const viewId = crypto.randomUUID();
    await adapter.storage.local.set({ [`markdown:${viewId}`]: markdown });

    const url = (browser.runtime as any).getURL(`markdown-viewer.html?viewId=${viewId}`);
    await adapter.tabs.create({ url, active: true });

    return { success: true, data: { viewId, url } };
  });

  // ── Expert: Management ─────────────────────────────
  router.register('management.getAll', () => managementProxy.getAll());
  router.register('management.get', (p) => managementProxy.get(p as any));
  router.register('management.setEnabled', (p) => managementProxy.setEnabled(p as any));

  // ── Expert: Privacy ────────────────────────────────
  router.register('privacy.getNetworkSettings', () => privacyProxy.getNetworkSettings());
  router.register('privacy.setNetworkSetting', (p) => privacyProxy.setNetworkSetting(p as any));

  // ── Expert: Proxy ──────────────────────────────────
  router.register('proxy.getSettings', () => proxySettingsProxy.getSettings());
  router.register('proxy.setSettings', (p) => proxySettingsProxy.setSettings(p as any));
  router.register('proxy.clear', () => proxySettingsProxy.clear());

  // ── Expert: Debugger ──────────────────────────────
  router.register('debugger.getTargets', () => debuggerProxy.getTargets());
  router.register('debugger.attach', (p) => debuggerProxy.attach(p as any));
  router.register('debugger.detach', (p) => debuggerProxy.detach(p as any));

  // ── Expert: DeclarativeNetRequest ─────────────────
  router.register('dnr.getDynamicRules', () => dnrProxy.getDynamicRules());
  router.register('dnr.addDynamicRules', (p) => dnrProxy.addDynamicRules(p as any));
  router.register('dnr.removeDynamicRules', (p) => dnrProxy.removeDynamicRules(p as any));

  // ── 后台策略：用户确认后签发短期审批票据 ─────────
  router.register('policy.approve', (p) => Promise.resolve(rpcPolicy.approve(p)));

  // 管理已连接的 Chat Page Port
  const connectedPorts = new Set<ReturnType<typeof browser.runtime.connect>>();

  // 监听 Chat Page 连接
  const onConnectHandler = (port: {
    onMessage: { addListener: (fn: any) => void };
    onDisconnect: { addListener: (fn: any) => void };
    postMessage: (msg: unknown) => void;
    name: string;
    sender?: { id?: string; url?: string; tab?: unknown };
  }) => {
    // 只处理 Chat Agent 的连接
    if (port.name !== 'chat-agent') return;

    // 只接受扩展自身页面（sidepanel / 标签页 / iframe 内嵌面板）。
    // 内容脚本的 sender.url 是网页地址，会被下面的 origin 校验拒绝；
    // 不能用 sender.tab 判断，因为扩展页面在标签页或 iframe 中打开时同样带 sender.tab。
    const sender = port.sender;
    if (!sender || sender.id !== browser.runtime.id) return;
    const extensionOrigin = browser.runtime.getURL('');
    if (!sender.url?.startsWith(extensionOrigin)) return;

    connectedPorts.add(port as any);

    // 扩展页在标签页中打开时，sender.tab 是可信发起窗口；连接创建时即固定，不再接受其他窗口。
    const senderTab = sender.tab as { windowId?: unknown; id?: unknown } | undefined;
    const pageTargetSession = createTargetSession(
      typeof senderTab?.windowId === 'number' && Number.isFinite(senderTab.windowId)
        ? senderTab.windowId
        : undefined,
      typeof senderTab?.id === 'number' && Number.isFinite(senderTab.id) ? senderTab.id : undefined,
    );

    port.onMessage.addListener(async (message: unknown) => {
      const msg = message as JsonRpcRequest;
      if (msg.jsonrpc === '2.0' && msg.id !== undefined) {
        const decision = await rpcPolicy.check(msg.method, msg.params);
        if (!decision.allowed) {
          const response: JsonRpcResponse = {
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: JsonRpcErrorCode.POLICY_DENIED,
              message: decision.reason ?? '后台策略拒绝执行',
            },
          };
          port.postMessage(response);
          return;
        }
        const senderTab =
          sender.tab && typeof sender.tab === 'object'
            ? (sender.tab as { id?: unknown; windowId?: unknown })
            : undefined;
        const response: JsonRpcResponse = await router.handle(msg, {
          pageTargetSession,
          sender: {
            url: sender.url,
            tab: {
              ...(typeof senderTab?.id === 'number' ? { id: senderTab.id } : {}),
              ...(typeof senderTab?.windowId === 'number'
                ? { windowId: senderTab.windowId }
                : {}),
            },
          },
        });
        port.postMessage(response);
      }
    });

    port.onDisconnect.addListener(() => {
      connectedPorts.delete(port as any);
    });
  };

  browser.runtime.onConnect.addListener(onConnectHandler as any);

  // 事件推送：广播到所有已连接的 Chat Page
  eventHub.onStateChanged((state: BrowserState) => {
    const notification = {
      jsonrpc: '2.0',
      method: 'browser.stateChanged',
      params: { state },
    };
    for (const port of connectedPorts) {
      try {
        (port as any).postMessage(notification);
      } catch {
        connectedPorts.delete(port);
      }
    }
  });

  eventHub.start();

  // ── 浮窗标签会话（#444） ────────────────────────────
  // 只按 sender.tab / 标签令牌登记会话 ID 与开合状态，不涉及消息、草稿或页面内容。
  let agentRunHost: AgentRunHost | null = null;
  const widgetSessionStore = new WidgetTabSessionStore(getWidgetSessionStorage());
  const notifyWidgetTabSession = (
    tabId: number,
    session: WidgetTabSessionSnapshot,
    options?: { reload?: boolean },
  ): Promise<boolean> => {
    try {
      const tabsApi = browser.tabs as unknown as {
        sendMessage?: (tabId: number, message: unknown) => Promise<unknown> | unknown;
      };
      if (typeof tabsApi.sendMessage !== 'function') return Promise.resolve(false);
      const message: WidgetTabSessionSyncMessage = {
        type: WIDGET_TAB_SESSION_SYNC,
        session,
        ...(options?.reload ? { reload: true } : {}),
      };
      const result = tabsApi.sendMessage(tabId, message);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        return (result as Promise<unknown>)
          .then((response) => isWidgetTabSessionSyncAck(response))
          .catch(() => false);
      }
      return Promise.resolve(isWidgetTabSessionSyncAck(result));
    } catch {
      // 标签尚未注入 content script 或已关闭：视为未确认应用
      return Promise.resolve(false);
    }
  };
  const canDisplayTab = async (tabId: number): Promise<boolean> => {
    try {
      const tabsApi = browser.tabs as unknown as {
        sendMessage?: (tabId: number, message: unknown) => Promise<unknown> | undefined;
      };
      if (typeof tabsApi.sendMessage !== 'function') return false;
      const ping: WidgetTabSessionPingMessage = { type: WIDGET_TAB_SESSION_PING };
      const response = await tabsApi.sendMessage(tabId, ping);
      return isWidgetTabSessionPingResponse(response);
    } catch {
      // content script 未注入/页面不可接收：保守取消迁移
      return false;
    }
  };
  const getFloatingSettings = async (): Promise<
    Pick<FloatingButtonSettings, 'enabled' | 'blacklist'> | undefined
  > => {
    // 读取异常必须向上传播，由调用方保守取消/拒绝。
    const settings =
      await ConfigStore.getInstance().get<FloatingButtonSettings>('floatingButtonSettings');
    return settings ? { enabled: settings.enabled, blacklist: settings.blacklist } : undefined;
  };
  const widgetFollow = new WidgetFollowController({
    store: widgetSessionStore,
    tabs: { get: (tabId) => adapter.tabs.get(tabId) },
    getSettings: getFloatingSettings,
    canDisplayTab,
    hasActiveMain: (conversationId) => widgetSplit!.hasLiveMainForConversation(conversationId),
    verifyControl: (info) => {
      const current = agentRunHost?.getActiveRunControl(info.runId);
      if (!current) return false;
      if (info.controlEpoch === undefined || current.controlEpoch !== info.controlEpoch) {
        return false;
      }
      if (!current.sourceEmbedded) return false;
      if (info.sourceTabId !== undefined && current.sourceTabId !== info.sourceTabId) {
        return false;
      }
      return true;
    },
    notifyTab: notifyWidgetTabSession,
  });
  widgetSplit = new WidgetSplitController({
    splitView,
    store: widgetSessionStore,
    adapter,
    notifyTab: notifyWidgetTabSession,
    canDisplayTab,
    getSettings: getFloatingSettings,
    transferControl: ({ conversationId, chatTabId, windowId }) => {
      const result = agentRunHost?.transferControlToTab({
        conversationId,
        tabId: chatTabId,
        windowId,
      });
      return result?.granted === false
        ? { ok: false, detail: result.reason ?? 'control-transfer-failed' }
        : { ok: true };
    },
  });
  const onWidgetSessionMessage = (
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ): boolean | undefined => {
    if (isWidgetOpenIntentRequest(message)) {
      const senderInfo = sender as { id?: string; tab?: { id?: number; windowId?: number } };
      if (!senderInfo?.id || senderInfo.id !== browser.runtime.id) {
        sendResponse({ error: '来源不是本扩展' });
        return true;
      }
      void widgetSplit!
        .handleOpenIntent(
          {
            token: message.token,
            senderTabId: senderInfo.tab?.id,
          },
          senderInfo.tab?.windowId,
        )
        .then((result) => sendResponse(result))
        .catch(() => sendResponse({ error: '打开意图处理失败' }));
      return true;
    }
    if (!isWidgetTabSessionMessage(message)) return undefined;
    void handleWidgetTabSessionMessage(
      widgetSessionStore,
      message,
      sender as { id?: string; tab?: { id?: number } },
      browser.runtime.id,
      (closed) => {
        notifyWidgetTabSession(
          closed.tabId,
          {
            token: closed.token,
            conversationId: closed.conversationId,
            open: closed.open,
          },
          { reload: true },
        );
      },
    )
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ error: '浮窗会话处理失败' }));
    // 保持消息通道直到 sendResponse
    return true;
  };
  browser.runtime.onMessage.addListener(onWidgetSessionMessage as any);

  const onWidgetTabRemoved = (tabId: number): void => {
    widgetFollow.handleTabRemoved(tabId);
    widgetSplit?.handleTabRemoved(tabId);
    void widgetSessionStore.remove(tabId);
  };
  browser.tabs.onRemoved.addListener(onWidgetTabRemoved);

  // 前台新标签跟随：仅在任务新开标签加载完成且仍在前台时迁移展示；
  // 后台开页、手动开页、激活旧标签与提前切走都不会触发。
  const cleanupTabUpdated = adapter.addListener(BrowserEvent.TAB_UPDATED, (tabId, changeInfo) => {
    void widgetFollow.handleTabUpdated(tabId as number, changeInfo as { status?: string });
  });
  const cleanupFollowTabRemoved = adapter.addListener(BrowserEvent.TAB_REMOVED, (tabId) => {
    widgetFollow.handleTabRemoved(tabId as number);
  });
  const cleanupFollowTabActivated = adapter.addListener(BrowserEvent.TAB_ACTIVATED, (info) => {
    const activeInfo = info as { tabId?: unknown; windowId?: unknown };
    if (typeof activeInfo?.tabId === 'number') {
      widgetFollow.handleTabActivated({
        tabId: activeInfo.tabId,
        ...(typeof activeInfo.windowId === 'number' ? { windowId: activeInfo.windowId } : {}),
      });
    }
  });
  const cleanupFollowWindowFocus = adapter.addListener(
    BrowserEvent.WINDOW_FOCUS_CHANGED,
    (windowId) => {
      if (typeof windowId === 'number') widgetFollow.handleWindowFocusChanged(windowId);
    },
  );

  // ── Agent 运行宿主（#447） ──────────────────────────
  // 运行与界面生命周期分离：后台持有唯一执行者，界面重载通过端口重新附着。
  const localRpc = new LocalRpcClient(
    router,
    rpcPolicy,
    () => agentRunHost?.getActiveTargetSession() as PageTargets | undefined,
  );
  let backgroundDeps: ReturnType<typeof buildAgentDeps> | null = null;
  const conversationManager = new ConversationManager(Database.getInstance());
  const runMessageStore: AgentRunMessageStore = {
    saveRunMessage: (conversationId, message) =>
      conversationManager.saveRunMessage(conversationId, message),
    markRunMessages: (conversationId, runId, status) =>
      conversationManager.markRunMessages(conversationId, runId, status),
    deleteRunMessages: (conversationId, runId) =>
      conversationManager.deleteRunMessages(conversationId, runId),
    loadTabClassification: async (conversationId, messageId) => {
      const conversation = await conversationManager.get(conversationId);
      return (
        conversation?.messages.find((message) => message.id === messageId)?.tabClassification ??
        null
      );
    },
    saveTabClassification: (conversationId, messageId, preview) =>
      conversationManager.updateMessageTabClassification(conversationId, messageId, preview),
  };
  agentRunHost = new AgentRunHost({
    messageStore: runMessageStore,
    getDeps: () => (backgroundDeps ??= buildAgentDeps(localRpc)),
    createTargetSession: (windowId) => createTargetSession(windowId),
    onOpenedTab: (info) => widgetFollow.handleOpenedTab(info),
    continuation: createBackgroundContinuationHooks({ adapter }),
    rpc: localRpc,
    getTabClassificationPolicy: async () => {
      const store = ConfigStore.getInstance();
      const [preferences, agentSettings] = await Promise.all([
        store.get<UserPreferences>('preferences'),
        store.get<AgentSettings>('agentSettings'),
      ]);
      return {
        readOnly: preferences?.readOnlyMode === true,
        yolo: agentSettings?.yoloMode === true,
      };
    },
    onPlanConsumed: async (conversationId, plan) => {
      const conversation = await conversationManager.get(conversationId);
      const existing = conversation?.messages.find((message) => message.id === plan.id);
      if (!existing?.plan || existing.plan.consumedAt) return;
      await conversationManager.updateMessagePlan(conversationId, plan.id, {
        ...existing.plan,
        consumedAt: plan.consumedAt ?? Date.now(),
      });
    },
  });

  const onAgentRunConnectHandler = (port: any) => {
    if (port.name !== AGENT_RUN_PORT) return;
    const sender = port.sender as
      { id?: string; url?: string; tab?: { windowId?: number } } | undefined;
    if (!sender || sender.id !== browser.runtime.id) return;
    const extensionOrigin = browser.runtime.getURL('');
    if (!sender.url?.startsWith(extensionOrigin)) return;
    agentRunHost?.connectPort(port, sender);
  };
  browser.runtime.onConnect.addListener(onAgentRunConnectHandler as any);

  registerBuiltinSkills();

  return {
    router,
    eventHub,
    rpcPolicy,
    createTargetSession,
    destroy: () => {
      eventHub.stop();
      browser.runtime.onConnect.removeListener(onConnectHandler as any);
      browser.runtime.onConnect.removeListener(onAgentRunConnectHandler as any);
      browser.runtime.onMessage.removeListener(onWidgetSessionMessage as any);
      browser.tabs.onRemoved.removeListener(onWidgetTabRemoved);
      cleanupTabUpdated();
      cleanupFollowTabRemoved();
      cleanupFollowTabActivated();
      cleanupFollowWindowFocus();
      agentRunHost?.dispose();
      connectedPorts.clear();
      rpcPolicy.clear();
    },
  };
}

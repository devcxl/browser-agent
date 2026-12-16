import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import type { ToolDefinition, ToolResult } from '@/shared/types';

type ExecuteFn = (params: Record<string, unknown>) => Promise<ToolResult>;

interface RpcTabInfo {
  id?: number;
  windowId?: number;
  url?: string;
  title?: string;
  status?: string;
}

const DEFAULT_NAV_TIMEOUT_MS = 15000;
const MAX_NAV_TIMEOUT_MS = 30000;
const POLL_INTERVAL_MS = 50;

function clampTimeout(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_NAV_TIMEOUT_MS;
  return Math.min(Math.max(value, 50), MAX_NAV_TIMEOUT_MS);
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function tabSummary(
  tab: RpcTabInfo | undefined,
  fallbackTabId: number,
): {
  tabId: number;
  url?: string;
  title?: string;
  status?: string;
} {
  const url = typeof tab?.url === 'string' ? tab.url : undefined;
  const title = typeof tab?.title === 'string' ? tab.title.slice(0, 300) : undefined;
  const status = typeof tab?.status === 'string' ? tab.status : undefined;
  return {
    tabId: typeof tab?.id === 'number' ? tab.id : fallbackTabId,
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
    ...(status ? { status } : {}),
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readTab(rpc: IJsonRpcClient, tabId: number): Promise<RpcTabInfo> {
  return (await rpc.request('tabs.get', { tabId })) as RpcTabInfo;
}

/**
 * 内容脚本可用时等待 DOM 短暂稳定（SPA 历史切换/整页加载后的 readyState 确认）。
 * 内容脚本不可用/超时无响应时按“可用时”语义回退，不阻塞标签页 complete 判定；
 * 只有内容脚本明确返回 stable timeout 才继续等待到整体超时。
 */
async function confirmDocumentStable(
  rpc: IJsonRpcClient,
  tabId: number,
  remainingMs: number,
): Promise<boolean> {
  const waitMs = Math.min(Math.max(remainingMs, 50), 800);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      rpc.request('content.execute', {
        tabId,
        method: 'page.wait',
        params: { condition: 'stable', timeoutMs: Math.min(waitMs, 800) },
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs + 100);
      }),
    ]);
    if (response && typeof response === 'object') {
      const inner = response as { success?: unknown; reason?: unknown };
      if (inner.success === true) return true;
      if (inner.success === false && inner.reason === 'timeout') return false;
    }
    // 未识别/不可用：按内容脚本不可确认处理，回退到标签页 complete
    return true;
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}

/** 导航前检查可静态识别的 beforeunload 原生对话框声明；内容脚本不可用时跳过 */
async function inspectNavigationDialogBlocker(
  rpc: IJsonRpcClient,
  tabId: number,
  action: 'navigate' | 'back' | 'forward' | 'reload',
): Promise<ToolResult | undefined> {
  try {
    const raw = await rpc.request('content.execute', {
      tabId,
      method: 'page.inspectNavigation',
      params: { action },
    });
    if (raw && typeof raw === 'object') {
      const info = raw as { blocked?: unknown; reason?: unknown; error?: unknown };
      if (info.blocked === true) {
        return {
          success: false,
          error:
            typeof info.error === 'string'
              ? info.error
              : '页面存在原生 beforeunload 对话框，扩展不会自动确认或取消；请调用 task_request_handover 或让用户手动处理',
          reason: typeof info.reason === 'string' ? info.reason : 'native-dialog-required',
        };
      }
    }
  } catch {
    // 内容脚本不可用/页面受限：无法静态检查，交给后续加载与目标核验
  }
  return undefined;
}

async function waitForComplete(
  rpc: IJsonRpcClient,
  tabId: number,
  options: {
    action: 'navigate' | 'back' | 'forward' | 'reload';
    previousUrl?: string;
    targetUrl?: string;
    timeoutMs: number;
  },
): Promise<{
  loaded: boolean;
  timedOut: boolean;
  tab?: RpcTabInfo;
  elapsedMs: number;
  error?: string;
}> {
  const startedAt = Date.now();
  let sawLoading = false;
  // 给浏览器一个事件循环提交导航；再轮询 tabs.get，避免读取到导航前的旧 complete 状态。
  await sleep(POLL_INTERVAL_MS);
  while (true) {
    let tab: RpcTabInfo;
    try {
      tab = await readTab(rpc, tabId);
    } catch (err) {
      return {
        loaded: false,
        timedOut: false,
        elapsedMs: Date.now() - startedAt,
        error: err instanceof Error ? err.message : '读取目标标签页失败',
      };
    }
    const status = typeof tab.status === 'string' ? tab.status : '';
    if (status === 'loading') sawLoading = true;
    const url = typeof tab.url === 'string' ? tab.url : '';
    const urlChanged = !!options.previousUrl && url !== '' && url !== options.previousUrl;
    const isComplete = status === 'complete' || status === '';
    let loaded = false;
    if (options.action === 'navigate') {
      loaded = isComplete && (url === options.targetUrl || urlChanged || sawLoading);
    } else if (options.action === 'reload') {
      loaded = isComplete;
    } else {
      loaded = isComplete && (options.previousUrl ? urlChanged : true);
    }
    if (loaded) {
      const elapsed = Date.now() - startedAt;
      const remaining = options.timeoutMs - elapsed;
      if (remaining > 0) {
        const stable = await confirmDocumentStable(rpc, tabId, remaining);
        if (stable) {
          return { loaded: true, timedOut: false, tab, elapsedMs: Date.now() - startedAt };
        }
        if (Date.now() - startedAt >= options.timeoutMs) {
          return { loaded: false, timedOut: true, tab, elapsedMs: Date.now() - startedAt };
        }
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
      return { loaded: false, timedOut: true, tab, elapsedMs: Date.now() - startedAt };
    }
    if (Date.now() - startedAt >= options.timeoutMs) {
      return { loaded: false, timedOut: true, tab, elapsedMs: Date.now() - startedAt };
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

function validateTabId(params: Record<string, unknown>): number | ToolResult {
  if (typeof params.tabId === 'number' && Number.isFinite(params.tabId)) return params.tabId;
  return {
    success: false,
    error: '未选定网页操作目标：请在聊天中选择或明确指定操作网页',
    reason: 'page-target-unverified',
  };
}

export function createPageNavigateTool(executeFn: ExecuteFn, rpc?: IJsonRpcClient): ToolDefinition {
  return {
    name: 'page_navigate',
    description:
      '导航显式网页操作目标到指定 http(s) URL（页面级导航，不是标签管理）。不提供 tabId 时不回落活动标签页；' +
      '由后台发起并等待加载完成，默认超时 15 秒、上限 30 秒，超时返回 navigation-timeout 不伪报完成；' +
      '成功后所有旧 page_snapshot ref 立即失效，请先重新 page_snapshot；结果只返回低敏标签信息，不返回页面正文。' +
      '跨站导航沿用现有预期导航与只读续跑规则。遇到 beforeunload/原生对话框声明或受限页时返回结构化失败（native-dialog-required 等）并提示 task_request_handover/用户手动处理，不自动确认对话框。',
    schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '目标 http(s) URL' },
        tabId: { type: 'number', description: '目标标签页 ID，缺省为显式网页操作目标' },
        timeoutMs: { type: 'number', description: '加载超时毫秒数，默认 15000，上限 30000' },
      },
      required: ['url'],
    },
    category: 'page',
    riskLevel: 'medium',
    sideEffect: 'navigation',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'low',
    requireBackground: true,
    execute: async (params) => {
      if (!rpc)
        return { success: false, error: '导航需要后台通信支持', reason: 'navigation-failed' };
      const url = typeof params.url === 'string' ? params.url.trim() : '';
      if (!url || !isHttpUrl(url)) {
        return {
          success: false,
          error: 'page_navigate 只接受有效的 http(s) URL',
          reason: 'invalid-url',
        };
      }
      const tabIdOrError = validateTabId(params);
      if (typeof tabIdOrError !== 'number') return tabIdOrError;
      const tabId = tabIdOrError;
      const dialogBlocked = await inspectNavigationDialogBlocker(rpc, tabId, 'navigate');
      if (dialogBlocked) return dialogBlocked;
      let previous: RpcTabInfo | undefined;
      try {
        previous = await readTab(rpc, tabId);
        await rpc.request('tabs.update', { tabId, updateProperties: { url } });
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : '导航请求失败',
          reason: 'navigation-failed',
        };
      }
      void executeFn;
      const wait = await waitForComplete(rpc, tabId, {
        action: 'navigate',
        ...(previous?.url ? { previousUrl: previous.url } : {}),
        targetUrl: url,
        timeoutMs: clampTimeout(params.timeoutMs),
      });
      if (wait.error) {
        return { success: false, error: wait.error, reason: 'navigation-failed' };
      }
      const summary = tabSummary(wait.tab, tabId);
      if (wait.timedOut) {
        return {
          success: false,
          error: `导航超时（${clampTimeout(params.timeoutMs)}ms）：页面可能仍在加载，请用 page_wait 或重新 page_snapshot 核对，不要重复导航`,
          reason: 'navigation-timeout',
          data: {
            ...summary,
            action: 'navigate',
            loaded: false,
            timedOut: true,
            elapsedMs: wait.elapsedMs,
          },
        };
      }
      return {
        success: true,
        data: {
          ...summary,
          action: 'navigate',
          loaded: true,
          timedOut: false,
          elapsedMs: wait.elapsedMs,
        },
      };
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: '导航显式网页操作目标到新地址',
        },
      ],
      warnings: ['页面导航会使旧的页面快照 ref 失效，并可能受目标站点策略或跨站只读续跑规则限制'],
    }),
  };
}

export function createPageHistoryTool(executeFn: ExecuteFn, rpc?: IJsonRpcClient): ToolDefinition {
  return {
    name: 'page_history',
    description:
      '对显式网页操作目标执行 history 操作：action=back / forward / reload。不提供 tabId 时不回落活动标签页；' +
      '由后台发起并等待导航完成（整页加载或 SPA history URL 变化 + 短暂稳定），默认超时 15 秒、上限 30 秒，超时返回 navigation-timeout；' +
      '成功后旧 page_snapshot ref 立即失效，请重新 page_snapshot；结果只返回低敏标签信息。遇到 beforeunload/原生对话框声明时返回 native-dialog-required，请转 task_request_handover 或用户手动处理。',
    schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['back', 'forward', 'reload'],
          description: '历史操作类型',
        },
        tabId: { type: 'number', description: '目标标签页 ID，缺省为显式网页操作目标' },
        timeoutMs: { type: 'number', description: '加载超时毫秒数，默认 15000，上限 30000' },
      },
      required: ['action'],
    },
    category: 'page',
    riskLevel: 'medium',
    sideEffect: 'navigation',
    siteScoped: true,
    confirmationRequired: false,
    resultSensitivity: 'low',
    requireBackground: true,
    execute: async (params) => {
      if (!rpc)
        return { success: false, error: '导航需要后台通信支持', reason: 'navigation-failed' };
      const action = params.action;
      if (action !== 'back' && action !== 'forward' && action !== 'reload') {
        return {
          success: false,
          error: 'action 必须是 back / forward / reload',
          reason: 'invalid-argument',
        };
      }
      const tabIdOrError = validateTabId(params);
      if (typeof tabIdOrError !== 'number') return tabIdOrError;
      const tabId = tabIdOrError;
      const dialogBlocked = await inspectNavigationDialogBlocker(rpc, tabId, action);
      if (dialogBlocked) return dialogBlocked;
      let previous: RpcTabInfo | undefined;
      try {
        previous = await readTab(rpc, tabId);
        if (action === 'reload') {
          await rpc.request('tabs.reload', { tabId });
        } else {
          const result = await executeFn({
            tabId,
            method: 'page.history',
            params: { action },
          });
          if (result && result.success === false) return result;
        }
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : '历史导航请求失败',
          reason: 'navigation-failed',
        };
      }
      const wait = await waitForComplete(rpc, tabId, {
        action,
        ...(previous?.url ? { previousUrl: previous.url } : {}),
        timeoutMs: clampTimeout(params.timeoutMs),
      });
      if (wait.error) {
        return { success: false, error: wait.error, reason: 'navigation-failed' };
      }
      const summary = tabSummary(wait.tab, tabId);
      if (wait.timedOut) {
        return {
          success: false,
          error: `导航超时（${clampTimeout(params.timeoutMs)}ms）：页面可能仍在加载，请用 page_wait 或重新 page_snapshot 核对，不要重复导航`,
          reason: 'navigation-timeout',
          data: { ...summary, action, loaded: false, timedOut: true, elapsedMs: wait.elapsedMs },
        };
      }
      return {
        success: true,
        data: { ...summary, action, loaded: true, timedOut: false, elapsedMs: wait.elapsedMs },
      };
    },
    preflight: async (params) => ({
      affectedObjects: [
        {
          type: 'page',
          id: String(params.tabId ?? 'current'),
          title: '当前页面',
          reason: `执行页面历史操作（${String(params.action ?? '未指定')}）`,
        },
      ],
      warnings: ['页面导航会使旧的页面快照 ref 失效，并可能受目标站点策略或跨站只读续跑规则限制'],
    }),
  };
}

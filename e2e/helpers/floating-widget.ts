/**
 * 浮动控件 E2E 共享辅助。
 *
 * 浮动控件使用 closed shadow root（ADR 2026-07-19-floating-widget-native-dom），
 * Playwright 的 CSS / role 选择器无法穿透 closed shadow 边界，因此统一在这里
 * 通过 CDP 定位按钮/面板节点并驱动真实鼠标事件。
 */

import {
  expect,
  chromium,
  type BrowserContext,
  type CDPSession,
  type Frame,
  type Page,
} from '@playwright/test';
import path from 'node:path';
import { createMockResponder, helloResponse } from './mock-llm';

/** 构建产物的扩展目录（Chrome MV3） */
export const EXTENSION_PATH = path.resolve(import.meta.dirname, '../../dist/chrome-mv3');

/** 浮动按钮 Shadow host 的 DOM id */
export const HOST_ID = '#ba-floating-host';

/** 按钮 aria-label（扩展以 --lang=zh-CN 启动，取 zh_CN 语言包） */
export const BUTTON_LABEL = '打开聊天';
export const COLLAPSE_LABEL = '收起聊天';

/** seed 的 provider 必须通过 getProviderReadiness，否则浮窗渲染引导页、没有输入框 */
export const MOCK_PROVIDER = {
  id: 'mock-provider',
  name: 'Mock Provider',
  providerId: 'mock',
  endpoint: 'https://mock-api.example.com/v1',
  api: 'https://mock-api.example.com/v1',
  npm: '@ai-sdk/openai-compatible',
  apiKey: 'sk-mock-key',
  isLocalTrusted: true,
  defaultModelId: 'mock-model',
  models: {
    'mock-model': {
      id: 'mock-model',
      name: 'Mock Model',
      limit: { context: 128000, output: 4096 },
      defaults: { maxOutputTokens: 4096 },
    },
  },
};

export interface CdpNode {
  nodeName: string;
  nodeId: number;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: CdpNode[];
  contentDocument?: CdpNode;
}

export function nodeAttributes(node: CdpNode): Record<string, string> {
  const attrs: Record<string, string> = {};
  const list = node.attributes ?? [];
  for (let i = 0; i < list.length; i += 2) {
    attrs[list[i]!] = list[i + 1]!;
  }
  return attrs;
}

export function hasClass(node: CdpNode, name: string): boolean {
  const className = nodeAttributes(node)['class'] ?? '';
  return className.split(/\s+/).includes(name);
}

/** 在 pierce 后的 DOM 树中递归查找满足条件的节点 */
export function findNode(root: CdpNode, predicate: (node: CdpNode) => boolean): CdpNode | null {
  if (predicate(root)) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  for (const shadow of root.shadowRoots ?? []) {
    const hit = findNode(shadow, predicate);
    if (hit) return hit;
  }
  if (root.contentDocument) {
    const hit = findNode(root.contentDocument, predicate);
    if (hit) return hit;
  }
  return null;
}

export interface ShadowSnapshot {
  buttonCenter: { x: number; y: number } | null;
  buttonAriaLabel: string | null;
  buttonClass: string | null;
  buttonBotState: string | null;
  panelDisplay: string | null;
  /** 面板计算宽度/高度与位置（px） */
  panelWidth: string | null;
  panelHeight: string | null;
  panelLeft: string | null;
  panelTop: string | null;
  /** 悬浮球 canvas 的 aria-label；canvas 不存在时为 null */
  canvasAriaLabel: string | null;
  /** canvas 的 role；引擎构造成功才会写入 'img' */
  canvasRole: string | null;
  /** canvas 是否对读屏隐藏（按钮自身已有 aria-label） */
  canvasAriaHidden: string | null;
}

/** 一次 CDP 往返取出按钮、面板与头像 canvas 的状态 */
export async function inspectShadow(cdp: CDPSession): Promise<ShadowSnapshot> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as {
    root: CdpNode;
  };

  const button = findNode(
    root,
    (node) => node.nodeName === 'BUTTON' && hasClass(node, 'float-btn'),
  );
  const panel = findNode(root, (node) => hasClass(node, 'panel-container'));
  const host = findNode(root, (node) => nodeAttributes(node)['id'] === 'ba-floating-host');
  // 仅认 host 自己的 shadow root：避免把宿主页面上无关的 canvas 算进来
  const canvas = host ? findNode(host, (node) => node.nodeName === 'CANVAS') : null;
  const canvasAttrs = canvas ? nodeAttributes(canvas) : {};
  const canvasAriaLabel = canvas ? (canvasAttrs['aria-label'] ?? null) : null;
  const canvasRole = canvas ? (canvasAttrs['role'] ?? null) : null;
  const canvasAriaHidden = canvas ? (canvasAttrs['aria-hidden'] ?? null) : null;
  const buttonAttrs = button ? nodeAttributes(button) : {};

  let buttonCenter: ShadowSnapshot['buttonCenter'] = null;
  if (button) {
    const box = (await cdp.send('DOM.getBoxModel', { nodeId: button.nodeId })) as {
      model: { content: number[] };
    };
    const quad = box.model.content;
    if (quad.length >= 8) {
      // DOM.BoxModel Quad: [x1,y1,x2,y2,x3,y3,x4,y4]（左上/右上/右下/左下）
      buttonCenter = {
        x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
        y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
      };
    } else {
      const [x1, y1, x2, y2] = quad as [number, number, number, number];
      buttonCenter = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    }
  }

  let panelDisplay: string | null = null;
  let panelWidth: string | null = null;
  let panelHeight: string | null = null;
  let panelLeft: string | null = null;
  let panelTop: string | null = null;
  if (panel) {
    const { computedStyle } = (await cdp.send('CSS.getComputedStyleForNode', {
      nodeId: panel.nodeId,
    })) as { computedStyle: Array<{ name: string; value: string }> };
    const styleOf = (name: string) => computedStyle.find((p) => p.name === name)?.value ?? null;
    panelDisplay = styleOf('display');
    panelWidth = styleOf('width');
    panelHeight = styleOf('height');
    panelLeft = styleOf('left');
    panelTop = styleOf('top');
  }

  return {
    buttonCenter,
    buttonAriaLabel: buttonAttrs['aria-label'] ?? null,
    buttonClass: buttonAttrs['class'] ?? null,
    buttonBotState: buttonAttrs['data-bot-state'] ?? null,
    panelDisplay,
    panelWidth,
    panelHeight,
    panelLeft,
    panelTop,
    canvasAriaLabel,
    canvasRole,
    canvasAriaHidden,
  };
}

/** 点击穿透 closed shadow root 的浮动按钮 */
export async function clickFloatingButton(page: Page, cdp: CDPSession): Promise<void> {
  const { buttonCenter } = await inspectShadow(cdp);
  if (!buttonCenter) throw new Error('未找到浮动按钮');
  await page.mouse.click(buttonCenter.x, buttonCenter.y);
}

/** sidepanel iframe 是否已加载（sandbox 使 window.frames 不可枚举，故用 Playwright） */
export function panelFrames(page: Page) {
  return page.frames().filter((f) => f.url().includes('sidepanel.html'));
}

/** 等待嵌入 iframe 并返回 Frame，用于操作浮窗内界面 */
export async function waitForEmbeddedFrame(page: Page): Promise<Frame> {
  await expect.poll(() => panelFrames(page).length, { timeout: 15000 }).toBeGreaterThan(0);
  return panelFrames(page)[0]!;
}

/** 通过扩展页面写入 chrome.storage（content script 启动/热更新时读取） */
export async function seedStorage(
  context: BrowserContext,
  extensionId: string,
  data: Record<string, unknown>,
): Promise<void> {
  if (!extensionId) throw new Error('未能获取扩展 ID，无法写入 chrome.storage');
  const extensionPage = await context.newPage();
  await extensionPage.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await extensionPage.waitForLoadState('domcontentloaded');
  await extensionPage.evaluate(
    (value) =>
      new Promise<void>((resolve) => {
        chrome.storage.local.set(value, () => resolve());
      }),
    data,
  );
  await extensionPage.close();
}

/** 写入浮动按钮设置 */
export async function seedFloatingButtonSettings(
  context: BrowserContext,
  extensionId: string,
  settings: Record<string, unknown>,
): Promise<void> {
  await seedStorage(context, extensionId, { floatingButtonSettings: settings });
}

/** 读取当前浮窗存储设置（用于验证 resize/reset 持久化） */
export async function readFloatingButtonSettings(
  context: BrowserContext,
  extensionId: string,
): Promise<Record<string, unknown>> {
  if (!extensionId) throw new Error('未能获取扩展 ID，无法读取 chrome.storage');
  const extensionPage = await context.newPage();
  try {
    await extensionPage.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await extensionPage.waitForLoadState('domcontentloaded');
    return (await extensionPage.evaluate(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          chrome.storage.local.get('floatingButtonSettings', (result) => {
            resolve((result.floatingButtonSettings as Record<string, unknown>) ?? {});
          });
        }),
    )) as Record<string, unknown>;
  } finally {
    await extensionPage.close();
  }
}

/** 读取任意 chrome.storage 键（用于测试后恢复偏好） */
export async function readStorageKey(
  context: BrowserContext,
  extensionId: string,
  key: string,
): Promise<unknown> {
  if (!extensionId) throw new Error('未能获取扩展 ID，无法读取 chrome.storage');
  const extensionPage = await context.newPage();
  try {
    await extensionPage.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await extensionPage.waitForLoadState('domcontentloaded');
    return await extensionPage.evaluate(
      (storageKey) =>
        new Promise<unknown>((resolve) => {
          chrome.storage.local.get(storageKey, (result) => resolve(result[storageKey]));
        }),
      key,
    );
  } finally {
    await extensionPage.close();
  }
}

/** 找到当前浮窗某个边框/边角 handle 的中心坐标（closed shadow 经 CDP 定位） */
export async function handleCenter(
  cdp: CDPSession,
  edge: 'left' | 'right' | 'top' | 'bottom' | 'nw' | 'ne' | 'sw' | 'se',
): Promise<{ x: number; y: number }> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as {
    root: CdpNode;
  };
  const handle = findNode(
    root,
    (node) => hasClass(node, 'resize-handle') && nodeAttributes(node)['data-edge'] === edge,
  );
  if (!handle) throw new Error(`未找到 resize handle: ${edge}`);
  const box = (await cdp.send('DOM.getBoxModel', { nodeId: handle.nodeId })) as {
    model: { content: number[] };
  };
  const quad = box.model.content;
  if (quad.length >= 8) {
    return {
      x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
      y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
    };
  }
  const [x1, y1, x2, y2] = quad as [number, number, number, number];
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
}

/** 拖拽浮窗边框/边角（相对位移 dx/dy） */
export async function dragResizeHandle(
  page: Page,
  cdp: CDPSession,
  edge: 'left' | 'right' | 'top' | 'bottom' | 'nw' | 'ne' | 'sw' | 'se',
  dx: number,
  dy: number,
): Promise<void> {
  const center = await handleCenter(cdp, edge);
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + dx, center.y + dy, { steps: 8 });
  await page.mouse.up();
}

/** 打开浮窗并等待嵌入头部渲染 */
export async function openPanel(page: Page, cdp: CDPSession): Promise<Frame> {
  await clickFloatingButton(page, cdp);
  await expect
    .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
    .toBe('block');
  const frame = await waitForEmbeddedFrame(page);
  await expect(frame.getByTestId('embedded-header')).toBeVisible({ timeout: 15000 });
  return frame;
}

/** 跨站恢复用例的测试站点（本地静态 HTML，不依赖外网） */
export const RESTORE_SITE_A = 'https://widget-a.example.test/';
export const RESTORE_SITE_B = 'https://widget-b.example.test/';
export const RESTORE_SITE_BLOCKED = 'https://widget-blocked.example.test/';
/** 首个回复的固定标题（mock 的标题生成响应） */
export const RESTORE_TITLE = '只读比价任务';

/** 拦截测试站点，返回最小静态页面，避免 e2e 依赖真实网络 */
export async function routeRestoreSites(target: Pick<BrowserContext, 'route'>): Promise<void> {
  for (const [origin, label] of [
    ['https://widget-a.example.test', '站点 A'],
    ['https://widget-b.example.test', '站点 B'],
    ['https://widget-blocked.example.test', '禁用站点'],
  ] as const) {
    await target.route(`${origin}/**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><title>${label}</title></head><body><h1>${label}</h1></body></html>`,
      }),
    );
  }
}

/**
 * 拦截 LLM：标题生成走 JSON，其余轮次返回 SSE。
 * 返回请求计数，用于断言“恢复界面不产生新的模型请求”。
 */
export async function mockWidgetChat(page: Page): Promise<{ count: number }> {
  const tracker = { count: 0 };
  // Agent 运行在后台 Service Worker，模型请求由其发起；page.route 拦截不到
  // Service Worker 的请求，必须在 context 级别注册。
  await page.context().route('https://mock-api.example.com/**', async (route) => {
    tracker.count += 1;
    const body = route.request().postData() ?? '';
    if (body.includes('生成一个准确、简洁的会话标题')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'mock-title',
          object: 'chat.completion',
          created: Date.now(),
          model: 'mock-model',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: RESTORE_TITLE },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      });
      return;
    }
    await createMockResponder([helloResponse])(route);
  });
  return tracker;
}

/** 等待当前页面的浮窗恢复出目标标题，返回最新的 iframe（跨站后旧 Frame 会失效） */
export async function expectRestoredPanel(page: Page): Promise<Frame> {
  await expect
    .poll(
      async () => {
        const frame = panelFrames(page)[0];
        if (!frame) return null;
        try {
          return await frame.getByTestId('embedded-title').textContent({ timeout: 1000 });
        } catch {
          return null;
        }
      },
      { timeout: 20000 },
    )
    .toBe(RESTORE_TITLE);
  return panelFrames(page)[0]!;
}

export interface FloatingWidgetEnv {
  context: BrowserContext;
  extensionId: string;
}

/** 启动一个加载了扩展的持久化 context，并注册测试站点路由 */
export async function launchFloatingWidgetContext(): Promise<FloatingWidgetEnv> {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      // 扩展 UI 文案跟随浏览器 UI 语言（标准 _locales）
      '--lang=zh-CN',
    ],
    viewport: { width: 1280, height: 720 },
  });
  const ready = await context
    .waitForEvent('serviceworker', { timeout: 30000 })
    .catch(() => context.serviceWorkers()[0] ?? null);
  const extensionId = ready?.url().split('/')[2] ?? '';
  await routeRestoreSites(context);
  return { context, extensionId };
}

/** 新建测试页并等待浮动控件 host 挂载（host 为零尺寸容器，用 attached 语义） */
export async function createFloatingPage(
  context: BrowserContext,
): Promise<{ page: Page; cdp: CDPSession }> {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
  await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
  return { page, cdp };
}

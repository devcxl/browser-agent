/**
 * 浮动按钮与浮窗 E2E 测试。
 *
 * 测试内容：
 * - 加载扩展后，测试页出现浮动按钮 host 与按钮
 * - 点击按钮展开浮动聊天卡片（不再挤压页面宽度），球变为收起入口
 * - 再次点击按钮只收起（iframe 常驻，草稿保留）
 * - 标题栏可拖动；窄窗口下标题栏与收起入口仍可达
 * - 内嵌标题栏展示会话标题/当前网页；主界面展开不可用时禁用并解释
 * - 宿主 status 消息驱动头像状态；黑名单站点不注入
 *
 * 前置条件：
 *   运行 `npm run build:chrome` 生成 dist/chrome-mv3/
 *
 * 运行方式：
 *   npx playwright test e2e/tests/floating-widget.spec.ts
 *
 * 实现说明：
 * - 浮动控件使用 closed shadow root（ADR 2026-07-19-floating-widget-native-dom
 *   刻意选择，用于与宿主页面强隔离）。Playwright 的 CSS / role 选择器无法穿透
 *   closed shadow 边界，因此通过 CDP 的 DOM.getDocument({ pierce: true }) 定位
 *   按钮/面板节点，再用 DOM.getBoxModel 取中心坐标，以鼠标事件驱动真实点击。
 * - host 是零尺寸容器（`pointer-events: none`，内部按钮为 `auto`），断言必须用
 *   attached 而非 visible。
 * - 不能用 `window.frames` 检测 iframe：sandbox 属性使 JS 无法枚举该 frame。
 *   改用 Playwright 的 page.frames()；标题栏操作则直接使用 Frame locator。
 * - 扩展 UI 语言跟随浏览器 UI 语言（标准 _locales），故断言文案取 zh_CN 语言包。
 */

import {
  test,
  expect,
  chromium,
  type BrowserContext,
  type Frame,
  type Page,
  type CDPSession,
} from '@playwright/test';
import path from 'path';
import { createMockResponder, helloResponse } from '../helpers/mock-llm';

/** 构建产物的扩展目录（Chrome MV3） */
const EXTENSION_PATH = path.resolve(import.meta.dirname, '../../dist/chrome-mv3');

/** 浮动按钮 Shadow host 的 DOM id */
const HOST_ID = '#ba-floating-host';

/** 按钮 aria-label（扩展以 --lang=zh-CN 启动，取 zh_CN 语言包） */
const BUTTON_LABEL = '打开聊天';
const COLLAPSE_LABEL = '收起聊天';

/** seed 的 provider 必须通过 getProviderReadiness，否则浮窗渲染引导页、没有输入框 */
const MOCK_PROVIDER = {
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

interface CdpNode {
  nodeName: string;
  nodeId: number;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: CdpNode[];
  contentDocument?: CdpNode;
}

function nodeAttributes(node: CdpNode): Record<string, string> {
  const attrs: Record<string, string> = {};
  const list = node.attributes ?? [];
  for (let i = 0; i < list.length; i += 2) {
    attrs[list[i]!] = list[i + 1]!;
  }
  return attrs;
}

function hasClass(node: CdpNode, name: string): boolean {
  const className = nodeAttributes(node)['class'] ?? '';
  return className.split(/\s+/).includes(name);
}

/** 在 pierce 后的 DOM 树中递归查找满足条件的节点 */
function findNode(root: CdpNode, predicate: (node: CdpNode) => boolean): CdpNode | null {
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

interface ShadowSnapshot {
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
async function inspectShadow(cdp: CDPSession): Promise<ShadowSnapshot> {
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
async function clickFloatingButton(page: Page, cdp: CDPSession): Promise<void> {
  const { buttonCenter } = await inspectShadow(cdp);
  if (!buttonCenter) throw new Error('未找到浮动按钮');
  await page.mouse.click(buttonCenter.x, buttonCenter.y);
}

/** sidepanel iframe 是否已加载（sandbox 使 window.frames 不可枚举，故用 Playwright） */
function panelFrames(page: Page) {
  return page.frames().filter((f) => f.url().includes('sidepanel.html'));
}

/** 等待嵌入 iframe 并返回 Frame，用于操作内嵌标题栏 */
async function waitForEmbeddedFrame(page: Page): Promise<Frame> {
  await expect.poll(() => panelFrames(page).length, { timeout: 15000 }).toBeGreaterThan(0);
  return panelFrames(page)[0]!;
}

/** 通过扩展页面写入 chrome.storage（content script 启动/热更新时读取） */
async function seedStorage(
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
async function seedFloatingButtonSettings(
  context: BrowserContext,
  extensionId: string,
  settings: Record<string, unknown>,
): Promise<void> {
  await seedStorage(context, extensionId, { floatingButtonSettings: settings });
}

/** 读取当前浮窗存储设置（用于验证 resize/reset 持久化） */
async function readFloatingButtonSettings(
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
async function readStorageKey(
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
async function handleCenter(
  cdp: CDPSession,
  edge: 'left' | 'right' | 'top' | 'bottom' | 'nw' | 'ne' | 'sw' | 'se',
): Promise<{ x: number; y: number }> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as {
    root: CdpNode;
  };
  const handle = findNode(
    root,
    (node) =>
      hasClass(node, 'resize-handle') && nodeAttributes(node)['data-edge'] === edge,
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
async function dragResizeHandle(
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

/** 打开浮窗并等待内嵌标题栏渲染 */
async function openPanel(page: Page, cdp: CDPSession): Promise<Frame> {
  await clickFloatingButton(page, cdp);
  await expect
    .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
    .toBe('block');
  const frame = await waitForEmbeddedFrame(page);
  await expect(frame.getByTestId('embedded-header')).toBeVisible({ timeout: 15000 });
  return frame;
}

/** 跨站恢复用例的测试站点（本地静态 HTML，不依赖外网） */
const RESTORE_SITE_A = 'https://widget-a.example.test/';
const RESTORE_SITE_B = 'https://widget-b.example.test/';
const RESTORE_SITE_BLOCKED = 'https://widget-blocked.example.test/';
/** 首个回复的固定标题（mock 的标题生成响应） */
const RESTORE_TITLE = '只读比价任务';

/** 拦截测试站点，返回最小静态页面，避免 e2e 依赖真实网络 */
async function routeRestoreSites(target: Pick<BrowserContext, 'route'>): Promise<void> {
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
async function mockWidgetChat(page: Page): Promise<{ count: number }> {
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
async function expectRestoredPanel(page: Page): Promise<Frame> {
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

test.describe('浮动按钮 E2E', () => {
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;
  /** 扩展 ID：通过扩展页面写 chrome.storage，模拟用户配置 */
  let extensionId = '';

  test.beforeAll(async () => {
    context = await chromium.launchPersistentContext('', {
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

    // 等待 Service Worker / background 就绪
    const ready = await context
      .waitForEvent('serviceworker', { timeout: 30000 })
      .catch(() => context.serviceWorkers()[0] ?? null);
    extensionId = ready?.url().split('/')[2] ?? '';
    // 跨站恢复用例的静态站点：注册在 context 上，后续新标签也能命中
    await routeRestoreSites(context);
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test.beforeEach(async () => {
    page = await context.newPage();
    cdp = await context.newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await page.goto('https://example.com', { waitUntil: 'domcontentloaded' });
    // host 是零尺寸 Shadow 容器，必须用 attached 语义
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
  });

  test.afterEach(async () => {
    await page.close();
    await context.unroute('https://mock-api.example.com/**');
  });

  test('加载扩展后，测试页出现浮动按钮 host 与按钮', async () => {
    await expect(page.locator(HOST_ID)).toBeAttached();
    // 按钮位于 closed shadow root 内，须经 CDP 穿透确认其已渲染且有尺寸
    await expect.poll(async () => (await inspectShadow(cdp)).buttonCenter).not.toBeNull();
    // 头像由 canvas 承载：role=img 只在引擎构造成功时由引擎写入，可作为「已构造」证据
    await expect.poll(async () => (await inspectShadow(cdp)).canvasRole).toBe('img');
    // canvas 对读屏隐藏，可访问名由按钮自身提供
    await expect.poll(async () => (await inspectShadow(cdp)).canvasAriaHidden).toBe('true');
    await expect.poll(async () => (await inspectShadow(cdp)).canvasAriaLabel).toBe(BUTTON_LABEL);
    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);
    await expect.poll(async () => (await inspectShadow(cdp)).buttonBotState).toBe('idle');
  });

  test('默认位置的浮动按钮位于视口内且头像已绘制', async () => {
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as {
      root: CdpNode;
    };
    const host = findNode(root, (node) => nodeAttributes(node)['id'] === 'ba-floating-host');
    const canvas = host && findNode(host, (node) => node.nodeName === 'CANVAS');
    expect(canvas).not.toBeNull();
    const { object } = (await cdp.send('DOM.resolveNode', { nodeId: canvas!.nodeId })) as {
      object: { objectId: string };
    };
    await expect
      .poll(async () => {
        const { result } = (await cdp.send('Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration:
            'function () { const pixels = this.getContext("2d").getImageData(0, 0, this.width, this.height).data; return pixels.some((channel, index) => index % 4 === 3 && channel > 0); }',
          returnByValue: true,
        })) as { result: { value: boolean } };
        return result.value;
      })
      .toBe(true);
    const { buttonCenter } = await inspectShadow(cdp);
    expect(buttonCenter).not.toBeNull();
    expect(buttonCenter!.x).toBeGreaterThanOrEqual(0);
    expect(buttonCenter!.x).toBeLessThan(1280);
    expect(buttonCenter!.y).toBeGreaterThanOrEqual(0);
    expect(buttonCenter!.y).toBeLessThan(720);
  });

  test('点击浮动按钮展开浮窗，网页可用宽度不变且球变为收起入口', async () => {
    expect(panelFrames(page)).toHaveLength(0);
    const widthBefore = await page.evaluate(() => document.documentElement.clientWidth);

    await clickFloatingButton(page, cdp);

    // 浮卡容器由 none 变为 block
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('block');
    // iframe 已加载 sidepanel.html?embedded=1
    await expect.poll(() => panelFrames(page).length, { timeout: 15000 }).toBeGreaterThan(0);
    expect(panelFrames(page)[0]!.url()).toContain('embedded=1');

    // 浮窗不参与页面布局，网页可用宽度不变
    expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(widthBefore);

    // 球切换为「收起聊天」入口
    const snapshot = await inspectShadow(cdp);
    expect(snapshot.buttonAriaLabel).toBe(COLLAPSE_LABEL);
    expect(snapshot.buttonClass).toContain('is-open');
  });

  test('再次点击按钮只收起，球恢复为打开入口', async () => {
    await openPanel(page, cdp);

    // 再次点击按钮 → 收起浮窗（250ms 内隐藏）
    await clickFloatingButton(page, cdp);
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, {
        timeout: 10000,
        intervals: [200],
      })
      .toBe('none');

    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);
    await expect.poll(async () => (await inspectShadow(cdp)).buttonClass).not.toContain('is-open');
  });

  test('标题栏展示会话标题与当前网页，展开入口按运行时能力启用或解释不可用原因', async () => {
    const frame = await openPanel(page, cdp);

    await expect(frame.getByTestId('embedded-title')).toHaveText('BrowserAgent');
    await expect(frame.getByTestId('embedded-page')).toHaveText('当前网页：example.com');

    const expand = frame.getByTestId('embedded-expand-button');
    // #450：用独立运行时能力来源判定，而不是根据按钮 disabled 循环自证。
    const worker = context.serviceWorkers()[0];
    const splitSupported = worker
      ? await worker.evaluate(
          () =>
            typeof (chrome.tabs as unknown as { createSplit?: unknown }).createSplit ===
              'function' &&
            typeof (chrome.tabs as unknown as { unsplit?: unknown }).unsplit === 'function',
        )
      : false;
    if (!splitSupported) {
      await expect(expand).toBeDisabled();
      await expect(expand).toHaveAttribute('title', '主界面展开暂不可用');
      const describedBy = await expand.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      await expect(frame.locator(`#${describedBy}`)).toHaveText(/尚不支持/);
    } else {
      await expect(expand).toBeEnabled();
      await expect(expand).toHaveAttribute('title', '展开到主界面');
      await expect(expand).not.toHaveAttribute('aria-describedby', /.+/);
    }
  });

  test('左右两侧停靠时浮窗位于球的另一侧，标题栏操作可点击', async () => {
    for (const side of ['right', 'left'] as const) {
      await seedFloatingButtonSettings(context, extensionId, {
        enabled: true,
        position: { side, top: 200 },
        blacklist: [],
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

      const frame = await openPanel(page, cdp);
      const headerBox = await frame.getByTestId('embedded-header').boundingBox();
      const { buttonCenter, panelLeft, panelWidth } = await inspectShadow(cdp);
      expect(headerBox).not.toBeNull();
      expect(buttonCenter).not.toBeNull();
      expect(panelLeft).not.toBeNull();
      expect(panelWidth).not.toBeNull();

      const left = parseFloat(panelLeft!);
      const width = parseFloat(panelWidth!);
      if (side === 'right') {
        // 球在右 → 浮窗整体位于球左侧（不重叠）
        expect(left + width).toBeLessThanOrEqual(buttonCenter!.x - 30);
      } else {
        // 球在左 → 浮窗整体位于球右侧（不重叠）
        expect(left).toBeGreaterThanOrEqual(buttonCenter!.x + 30);
      }
      expect(await frame.getByTestId('embedded-title').isVisible()).toBe(true);

      // 真实点击标题栏收起按钮：若被悬浮球拦截，Playwright 的可点击性检查会失败
      await frame.getByTestId('embedded-collapse-button').click();
      await expect
        .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
        .toBe('none');
    }
  });

  test('窄屏且球靠近顶部时，标题栏与收起按钮仍可点击', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: { side: 'right', top: 20 },
      blacklist: [],
      panelWidth: 420,
    });
    await page.setViewportSize({ width: 360, height: 480 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    const frame = await openPanel(page, cdp);
    const headerBox = await frame.getByTestId('embedded-header').boundingBox();
    const { buttonCenter } = await inspectShadow(cdp);
    expect(headerBox).not.toBeNull();
    expect(buttonCenter).not.toBeNull();

    // 球 20–80；标题栏被移动到球下方，按钮可直接命中
    expect(buttonCenter!.y + 30).toBeLessThanOrEqual(headerBox!.y);
    expect(headerBox!.x).toBeGreaterThanOrEqual(0);
    expect(headerBox!.y).toBeGreaterThanOrEqual(0);
    expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(360);
    expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(480);
    for (const testId of ['embedded-expand-button', 'embedded-collapse-button']) {
      const buttonBox = await frame.getByTestId(testId).boundingBox();
      expect(buttonBox).not.toBeNull();
      expect(buttonBox!.x).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.y).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(360);
      expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(480);
      // 与球（60×60）不重叠
      const overlapsX =
        buttonBox!.x < buttonCenter!.x + 30 && buttonBox!.x + buttonBox!.width > buttonCenter!.x - 30;
      const overlapsY =
        buttonBox!.y < buttonCenter!.y + 30 && buttonBox!.y + buttonBox!.height > buttonCenter!.y - 30;
      expect(overlapsX && overlapsY).toBe(false);
    }

    await frame.getByTestId('embedded-collapse-button').click();
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('none');
    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);
  });

  test('悬浮球保留 12px 停靠边距，拖球时浮窗实时跟随并带 ±16px 迟滞换边', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    await openPanel(page, cdp);
    await page.waitForTimeout(250);

    // 默认球在右侧，距视口右缘 12px：球中心 x = 1280 - 12 - 30 = 1238
    let snapshot = await inspectShadow(cdp);
    expect(snapshot.buttonCenter).not.toBeNull();
    expect(snapshot.buttonCenter!.x).toBeCloseTo(1238, 0);
    // 浮窗在球左侧，间距 14px：左缘 = 1208 - 14 - 380 = 814
    expect(snapshot.panelLeft).toBe('814px');

    const start = snapshot.buttonCenter!;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();

    // 拖到 x=600（球中心 600 < 中线 640 - 16）：切到左侧锚点，浮窗贴球右侧（14px 间距）
    await page.mouse.move(600, start.y, { steps: 10 });
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelLeft, { timeout: 5000 })
      .toBe('644px');

    // 回到中线 640：仍在迟滞带内（当前左侧，未超过 640+16），继续留在左侧
    await page.mouse.move(640, start.y, { steps: 5 });
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelLeft, { timeout: 5000 })
      .toBe('684px');

    // 越过迟滞带上沿 656 到 670：切到右侧锚点，浮窗回到球左侧
    await page.mouse.move(670, start.y, { steps: 5 });
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelLeft, { timeout: 5000 })
      .toBe('246px');

    // 松手在 x=600（左半区）：球吸附左侧 12px 边距，浮窗贴球右侧（86px），位置持久化
    await page.mouse.move(600, start.y, { steps: 5 });
    await page.mouse.up();

    await expect
      .poll(async () => (await inspectShadow(cdp)).panelLeft, { timeout: 5000 })
      .toBe('86px');
    snapshot = await inspectShadow(cdp);
    expect(snapshot.panelDisplay).toBe('block');
    expect(snapshot.buttonAriaLabel).toBe(COLLAPSE_LABEL);
    // 吸附动画完成后球停在左缘 12px 基准（中心 x=12+30=42）
    await expect
      .poll(async () => (await inspectShadow(cdp)).buttonCenter?.x ?? -1, { timeout: 5000 })
      .toBeCloseTo(42, 0);

    await expect
      .poll(async () => (await readFloatingButtonSettings(context, extensionId)).position, {
        timeout: 5000,
      })
      .toEqual({ side: 'left', top: 200 });
  });

  test('拖球位移未超过 5px 阈值视为点击，不驱动浮窗移动', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    await openPanel(page, cdp);
    await page.waitForTimeout(250);
    const before = await inspectShadow(cdp);
    expect(before.buttonCenter).not.toBeNull();

    await page.mouse.move(before.buttonCenter!.x, before.buttonCenter!.y);
    await page.mouse.down();
    await page.mouse.move(before.buttonCenter!.x + 4, before.buttonCenter!.y, { steps: 1 });

    // 阈值内：不进入拖拽态，浮窗位置不变
    const during = await inspectShadow(cdp);
    expect(during.panelLeft).toBe(before.panelLeft);
    expect(during.panelTop).toBe(before.panelTop);
    expect(during.buttonClass ?? '').not.toContain('dragging');

    // 松手仍按点击处理：关闭已打开的浮窗
    await page.mouse.up();
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('none');
    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);
  });

  test('嵌入单行头部、标签与徽标、抽屉设置流程及 Esc 只关抽屉', async () => {
    const previousPreferences = await readStorageKey(context, extensionId, 'preferences');
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    try {
      const frame = await openPanel(page, cdp);
      const headerBox = await frame.getByTestId('embedded-header').boundingBox();
      expect(headerBox).not.toBeNull();
      expect(headerBox!.height).toBeCloseTo(42, 0);

      // 单行嵌入头部：无第二行桌面头部、无上下文环/导出按钮、标准模式无徽标
      expect(await frame.getByTestId('chat-header').count()).toBe(0);
      expect(await frame.getByTestId('context-usage-ring').count()).toBe(0);
      expect(await frame.getByTestId('export-button').count()).toBe(0);
      expect(await frame.getByTestId('mode-status-standard').count()).toBe(0);
      await expect(frame.getByTestId('embedded-title')).toHaveText('BrowserAgent');
      await expect(frame.getByTestId('embedded-page')).toHaveText('当前网页：example.com');
      await expect(frame.getByTestId('drawer-toggle')).toBeVisible();

      // 左侧抽屉；Esc 只关闭抽屉，不关闭整个浮窗
      await frame.getByTestId('drawer-toggle').click();
      const conversationNav = frame.getByTestId('conversation-nav');
      await expect(conversationNav).toHaveAttribute('data-mode', 'drawer');
      await expect(conversationNav).not.toHaveAttribute('aria-hidden', 'true');
      await frame.getByTestId('drawer-toggle').press('Escape');
      await expect(conversationNav).toHaveAttribute('aria-hidden', 'true');
      expect((await inspectShadow(cdp)).panelDisplay).toBe('block');
      await expect(frame.getByTestId('embedded-header')).toBeVisible();

      // 打开抽屉进入设置：原地切为分类列表，抽屉保持打开
      await frame.getByTestId('drawer-toggle').click();
      await frame.getByTestId('settings-button').click();
      const settingsNav = frame.getByTestId('settings-nav-shell');
      await expect(settingsNav).toHaveAttribute('data-mode', 'drawer');
      await expect(settingsNav).not.toHaveAttribute('aria-hidden', 'true');
      await expect(frame.getByTestId('embedded-title')).toHaveText('外观');
      expect(await frame.getByTestId('embedded-page').count()).toBe(0);
      expect(await frame.getByTestId('embedded-expand-button').count()).toBe(0);
      await expect(frame.getByTestId('settings-save-button')).toBeVisible();

      // 选择分类后抽屉收起，单行头部切换为分类标题
      await frame.getByTestId('settings-agent-tab').click();
      await expect(settingsNav).toHaveAttribute('aria-hidden', 'true');
      await expect(frame.getByTestId('embedded-title')).toHaveText('Agent');

      const returnToChat = async () => {
        await frame.getByTestId('drawer-toggle').click();
        await frame.getByTestId('settings-return-button').click();
        await expect(frame.getByTestId('settings-panel')).toHaveCount(0);
        await expect(conversationNav).toHaveAttribute('aria-hidden', 'true');
        await expect(frame.getByTestId('embedded-title')).toHaveText('BrowserAgent');
        expect((await inspectShadow(cdp)).panelDisplay).toBe('block');
      };
      const openAgentSettings = async () => {
        await frame.getByTestId('drawer-toggle').click();
        await frame.getByTestId('settings-button').click();
        await frame.getByTestId('settings-agent-tab').click();
        await expect(settingsNav).toHaveAttribute('aria-hidden', 'true');
        await expect(frame.getByTestId('embedded-title')).toHaveText('Agent');
      };

      // 设置未保存时展示保存/放弃入口；放弃恢复草稿
      await frame.getByTestId('read-only-mode-switch').click();
      await expect(frame.getByTestId('settings-save-unsaved')).toBeVisible();
      await expect(frame.getByTestId('settings-discard-button')).toBeVisible();
      await frame.getByTestId('settings-discard-button').click();
      await expect(frame.getByTestId('read-only-mode-switch')).toHaveAttribute(
        'aria-checked',
        'false',
      );
      await expect(frame.getByTestId('settings-save-unsaved')).toHaveCount(0);

      // 同时开启只读与 YOLO 并保存：回到聊天后只读徽标优先，仅显示紧凑「只读」
      await frame.getByTestId('read-only-mode-switch').click();
      await frame.getByTestId('yolo-mode-switch').click();
      await frame.getByTestId('settings-save-button').click();
      await expect(frame.getByTestId('settings-save-indicator')).toHaveText('已保存');
      await returnToChat();
      await expect(frame.getByTestId('mode-status-read-only')).toHaveText('只读');
      expect(await frame.getByTestId('mode-status-yolo').count()).toBe(0);

      // 关闭只读（YOLO 仍开启）保存：显示红色 YOLO 徽标
      await openAgentSettings();
      await frame.getByTestId('read-only-mode-switch').click();
      await frame.getByTestId('settings-save-button').click();
      await returnToChat();
      await expect(frame.getByTestId('mode-status-yolo')).toHaveText('YOLO');
      expect(await frame.getByTestId('mode-status-read-only').count()).toBe(0);

      // 恢复默认模式（关闭 YOLO）：标准模式无徽标
      await openAgentSettings();
      await frame.getByTestId('yolo-mode-switch').click();
      await frame.getByTestId('settings-save-button').click();
      await returnToChat();
      await expect(frame.getByTestId('mode-status-yolo')).toHaveCount(0);
      await expect(frame.getByTestId('mode-status-read-only')).toHaveCount(0);
    } finally {
      await seedStorage(context, extensionId, { preferences: previousPreferences });
    }
  });

  test('嵌入单页选择器：折叠态、底部弹层、当前页/候选互斥、选择与清除', async () => {
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
      },
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    const otherPage = await context.newPage();
    try {
      await otherPage.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();

      const frame = await openPanel(page, cdp);
      const trigger = frame.getByTestId('page-target-trigger');
      await expect(trigger).toHaveText('操作目标 · 未选择');

      // 选择器位于输入框顶部，+ 仍在底部工具栏
      const triggerBox = await trigger.boundingBox();
      const inputBox = await frame.getByTestId('message-input').boundingBox();
      const addBox = await frame.getByTestId('add-context-button').boundingBox();
      expect(triggerBox).not.toBeNull();
      expect(inputBox).not.toBeNull();
      expect(addBox).not.toBeNull();
      expect(triggerBox!.y).toBeLessThan(inputBox!.y);
      expect(addBox!.y).toBeGreaterThanOrEqual(inputBox!.y);
      // #501 嵌入输入区增高：输入框至少两行高度，底部工具栏/发送按钮触控 ≥40px
      expect(inputBox!.height).toBeGreaterThanOrEqual(54);
      expect(addBox!.width).toBeGreaterThanOrEqual(40);
      expect(addBox!.height).toBeGreaterThanOrEqual(40);
      const sendBox = await frame.getByTestId('send-button').boundingBox();
      expect(sendBox).not.toBeNull();
      expect(sendBox!.width).toBeGreaterThanOrEqual(40);
      expect(sendBox!.height).toBeGreaterThanOrEqual(40);
      expect(await frame.getByTestId('page-target-bar').count()).toBe(0);
      expect(await frame.getByTestId('chat-header').count()).toBe(0);

      // 打开 @ 标签选择器，再打开单页选择器：@ 菜单被互斥关闭，弹层出现
      await frame.getByTestId('add-context-button').click();
      await expect(frame.getByTestId('mention-tab-picker')).toBeVisible();
      await trigger.click();
      await expect(frame.getByTestId('mention-tab-picker')).toHaveCount(0);
      const sheet = frame.getByTestId('page-target-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('选择操作网页');
      await expect(frame.getByTestId('page-target-current-card')).toContainText('Example Domain');

      // 候选只列当前窗口其他可操作网页，不重复当前页
      const picker = frame.getByTestId('page-target-picker');
      await expect(picker).toBeVisible();
      await expect(picker).toContainText('站点 A');
      expect(await picker.textContent()).not.toContain('Example Domain');

      // 选择候选：核验通过后关闭弹层并更新折叠态
      await picker.getByRole('button', { name: /站点 A/ }).click();
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toHaveText('操作目标 · 站点 A');
      await expect(trigger).toHaveAttribute('data-state', 'valid');

      // 重新打开：已选目标带勾选，定位可用；清除立即关闭并清空目标
      await trigger.click();
      await expect(frame.getByTestId('page-target-option-selected')).toHaveText('已选');
      await expect(frame.getByTestId('page-target-locate')).toBeEnabled();
      await frame.getByTestId('page-target-clear').click();
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toHaveText('操作目标 · 未选择');

      // 使用当前页：核验成功关闭；再次打开显示已选态；Esc 仅关闭弹层不关浮窗
      await trigger.click();
      await frame.getByTestId('page-target-use-current').click();
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toHaveText('操作目标 · Example Domain');
      await trigger.click();
      await expect(frame.getByTestId('page-target-use-current')).toBeDisabled();
      await expect(frame.getByTestId('page-target-use-current')).toContainText('已选为操作目标');
      await frame.getByTestId('page-target-sheet-close').press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect((await inspectShadow(cdp)).panelDisplay).toBe('block');
      await expect(frame.getByTestId('embedded-header')).toBeVisible();
    } finally {
      await otherPage.close();
      await seedStorage(context, extensionId, {
        providers: [],
        floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
      });
    }
  });

  test('窄窗口下标题栏与收起入口仍可达', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
      panelWidth: 420,
    });
    await page.setViewportSize({ width: 360, height: 480 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    const frame = await openPanel(page, cdp);

    const snapshot = await inspectShadow(cdp);
    expect(snapshot.panelWidth).toBe('336px');
    expect(snapshot.panelLeft).toBe('12px');
    expect(snapshot.panelTop).toBe('12px');

    const headerBox = await frame.getByTestId('embedded-header').boundingBox();
    expect(headerBox).not.toBeNull();
    expect(headerBox!.x).toBeGreaterThanOrEqual(0);
    expect(headerBox!.y).toBeGreaterThanOrEqual(0);
    expect(headerBox!.x + headerBox!.width).toBeLessThanOrEqual(360);
    expect(headerBox!.y + headerBox!.height).toBeLessThanOrEqual(480);
    const { buttonCenter } = await inspectShadow(cdp);
    expect(buttonCenter).not.toBeNull();
    for (const testId of ['embedded-expand-button', 'embedded-collapse-button']) {
      const buttonBox = await frame.getByTestId(testId).boundingBox();
      expect(buttonBox).not.toBeNull();
      expect(buttonBox!.x).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.y).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(360);
      expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(480);
      const overlapsX =
        buttonBox!.x < buttonCenter!.x + 30 && buttonBox!.x + buttonBox!.width > buttonCenter!.x - 30;
      const overlapsY =
        buttonBox!.y < buttonCenter!.y + 30 && buttonBox!.y + buttonBox!.height > buttonCenter!.y - 30;
      expect(overlapsX && overlapsY).toBe(false);
    }

    // 标题栏内的收起入口可点击；球也回到「打开聊天」
    await frame.getByTestId('embedded-collapse-button').click();
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('none');
    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);

    expect(buttonCenter!.x).toBeGreaterThanOrEqual(0);
    expect(buttonCenter!.x).toBeLessThanOrEqual(360);
    expect(buttonCenter!.y).toBeGreaterThanOrEqual(0);
    expect(buttonCenter!.y).toBeLessThanOrEqual(480);
  });

  test('收起再展开保留未发送草稿（iframe 常驻，不终止会话）', async () => {
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 420,
      },
    });

    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

      let frame = await openPanel(page, cdp);
      const input = frame.getByTestId('message-input');
      await expect(input).toBeVisible({ timeout: 15000 });
      await input.fill('尚未发送的草稿');

      await clickFloatingButton(page, cdp);
      await expect
        .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
        .toBe('none');

      frame = await openPanel(page, cdp);
      await expect(frame.getByTestId('message-input')).toHaveValue('尚未发送的草稿');
    } finally {
      await seedStorage(context, extensionId, {
        providers: [],
        floatingButtonSettings: {
          enabled: true,
          position: null,
          blacklist: [],
          panelWidth: 420,
        },
      });
    }
  });

  test('宿主 status 消息驱动悬浮球头像状态', async () => {
    const frame = await openPanel(page, cdp);

    await frame.evaluate(() => {
      window.parent.postMessage(
        { source: 'ba-floating-widget', type: 'status', state: 'streaming' },
        '*',
      );
    });

    // streaming → thinking，400ms 去抖后应用
    await expect
      .poll(async () => (await inspectShadow(cdp)).buttonBotState, { timeout: 5000 })
      .toBe('thinking');
  });

  test('黑名单站点不注入浮动控件', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: ['example.com'],
      panelWidth: 420,
    });

    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator(HOST_ID)).toHaveCount(0);
    } finally {
      await seedFloatingButtonSettings(context, extensionId, {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 420,
      });
    }
  });

  test('旧 panelWidth 过宽值被忽略，默认以 380×640 打开', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
      panelWidth: 620,
    });

    // 重新加载测试页：content script 以最新配置初始化（避免 storage 传播时序影响）
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    await clickFloatingButton(page, cdp);

    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('block');
    // 旧 panelWidth:620 不再生效，回到默认手机尺寸
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelWidth, { timeout: 10000 })
      .toBe('380px');
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelHeight, { timeout: 10000 })
      .toBe('640px');
  });

  test('拖拽边框缩放所见即所得，松手持久化 panelSize，刷新后保持', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
    await openPanel(page, cdp);

    const before = await inspectShadow(cdp);
    expect(before.panelWidth).toBe('380px');
    expect(before.panelHeight).toBe('640px');

    // 球在右：拖动左边界向左 100px → 宽度 480，右缘固定
    await dragResizeHandle(page, cdp, 'left', -100, 0);
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelWidth, { timeout: 5000 })
      .toBe('480px');
    const after = await inspectShadow(cdp);
    expect(parseFloat(after.panelLeft!)).toBeCloseTo(parseFloat(before.panelLeft!) - 100, 0);

    await expect
      .poll(async () => (await readFloatingButtonSettings(context, extensionId)).panelSize, {
        timeout: 5000,
      })
      .toEqual({ width: 480, height: 640 });

    // 刷新后重新打开仍保持持久化尺寸
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
    if ((await inspectShadow(cdp)).panelDisplay !== 'block') {
      await clickFloatingButton(page, cdp);
    }
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelWidth, { timeout: 10000 })
      .toBe('480px');
    expect((await inspectShadow(cdp)).panelHeight).toBe('640px');
  });

  test('双击浮窗边框恢复默认 380×640 与默认位置，并清理 panelSize', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: { side: 'left', top: 240 },
      panelSize: { width: 500, height: 520 },
      blacklist: [],
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
    await openPanel(page, cdp);

    expect((await inspectShadow(cdp)).panelWidth).toBe('500px');
    expect((await inspectShadow(cdp)).panelHeight).toBe('520px');

    // 球在左：可拖右边界；双击边框重置位置与大小
    const handle = await handleCenter(cdp, 'right');
    await page.mouse.dblclick(handle.x, handle.y);

    await expect
      .poll(async () => (await inspectShadow(cdp)).panelWidth, { timeout: 5000 })
      .toBe('380px');
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelHeight, { timeout: 5000 })
      .toBe('640px');
    await expect
      .poll(async () => {
        const stored = await readFloatingButtonSettings(context, extensionId);
        return {
          position: stored.position ?? null,
          panelSize: stored.panelSize ?? null,
        };
      }, { timeout: 5000 })
      .toEqual({ position: null, panelSize: null });
  });

  test('刷新后保存的位置仍使浮动按钮位于视口内', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: { side: 'right', top: 2000 },
      blacklist: [],
      panelWidth: 420,
    });

    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
      const { buttonCenter } = await inspectShadow(cdp);
      expect(buttonCenter).not.toBeNull();
      expect(buttonCenter!.y).toBeGreaterThanOrEqual(0);
      expect(buttonCenter!.y).toBeLessThan(720);
    } finally {
      await seedFloatingButtonSettings(context, extensionId, {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 420,
      });
    }
  });

  test('同一标签页跨站/刷新/前进后退恢复会话、消息与草稿，且不重发消息', async () => {
    test.setTimeout(120000);
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 420,
      },
    });
    const tracker = await mockWidgetChat(page);

    await page.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    let frame = await openPanel(page, cdp);
    const input = frame.getByTestId('message-input');
    await expect(input).toBeVisible({ timeout: 15000 });

    // 建立一条已保存消息与固定标题
    await input.fill('帮我比价');
    await frame.getByTestId('send-button').click();
    await expect(frame.getByText('你好！我是 Browser Agent。')).toBeVisible({ timeout: 20000 });
    await expect(frame.getByTestId('embedded-title')).toHaveText(RESTORE_TITLE, {
      timeout: 20000,
    });
    // 首轮对话 + 分类/标题的请求数；之后的恢复不得再增加
    const baselineRequests = tracker.count;

    // 留在输入框里的跨站草稿：等待去抖落库（pagehide flush 由单测覆盖）
    await input.fill('尚未发送的跨站草稿');
    await page.waitForTimeout(600);

    const waitForOpen = async () => {
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
      await expect
        .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 20000 })
        .toBe('block');
    };

    const assertRestoredConversation = async () => {
      const restored = await expectRestoredPanel(page);
      await expect(restored.getByText('你好！我是 Browser Agent。')).toBeVisible({
        timeout: 20000,
      });
      await expect(restored.getByTestId('message-input')).toHaveValue('尚未发送的跨站草稿', {
        timeout: 20000,
      });
      // 一次用户发送只有一条用户消息：恢复不重复发送
      await expect(restored.getByText('帮我比价', { exact: true })).toHaveCount(1);
    };

    // 跨站：iframe 重建，仍恢复同一标签会话
    await page.goto(RESTORE_SITE_B, { waitUntil: 'domcontentloaded' });
    await waitForOpen();
    await assertRestoredConversation();

    // 刷新
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForOpen();
    await assertRestoredConversation();

    // 后退 / 前进
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await waitForOpen();
    await assertRestoredConversation();
    await page.goForward({ waitUntil: 'domcontentloaded' });
    await waitForOpen();
    await assertRestoredConversation();

    // 主动收起后导航不自动弹出
    frame = await expectRestoredPanel(page);
    await frame.getByTestId('embedded-collapse-button').click();
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('none');
    await page.waitForTimeout(500);

    await page.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
    await page.waitForTimeout(1200);
    expect((await inspectShadow(cdp)).panelDisplay).toBe('none');
    expect(panelFrames(page)).toHaveLength(0);

    // 用户主动打开仍接回同一会话与草稿
    await openPanel(page, cdp);
    await assertRestoredConversation();

    // 整个恢复过程没有新增模型请求
    expect(tracker.count).toBe(baselineRequests);
  });

  test('另开同站标签不继承其他标签的会话与草稿', async () => {
    test.setTimeout(90000);
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 420,
      },
    });
    await mockWidgetChat(page);

    await page.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    const firstFrame = await openPanel(page, cdp);
    await firstFrame.getByTestId('message-input').fill('第一标签的问题');
    await firstFrame.getByTestId('send-button').click();
    await expect(firstFrame.getByText('你好！我是 Browser Agent。')).toBeVisible({
      timeout: 20000,
    });
    await firstFrame.getByTestId('message-input').fill('第一标签的草稿');

    // 同站另开标签：不得继承上一个标签的会话/草稿
    const second = await context.newPage();
    const secondCdp = await context.newCDPSession(second);
    await secondCdp.send('DOM.enable');
    await secondCdp.send('CSS.enable');
    try {
      await second.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
      await second.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
      const secondFrame = await openPanel(second, secondCdp);

      await expect(secondFrame.getByTestId('embedded-title')).toHaveText('BrowserAgent', {
        timeout: 20000,
      });
      await expect(secondFrame.getByTestId('message-input')).toHaveValue('');
      await expect(secondFrame.getByText('第一标签的问题', { exact: true })).toHaveCount(0);
      await expect(secondFrame.getByText('第一标签的草稿', { exact: true })).toHaveCount(0);
    } finally {
      await second.close();
    }
  });

  test('禁用站点不挂载浮窗，返回允许页面后恢复开合与草稿', async () => {
    test.setTimeout(90000);
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: ['widget-blocked.example.test'],
        panelWidth: 420,
      },
    });
    await mockWidgetChat(page);

    try {
      await page.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
      const frame = await openPanel(page, cdp);
      const input = frame.getByTestId('message-input');
      await expect(input).toBeVisible({ timeout: 15000 });
      await input.fill('禁用页往返的问题');
      await frame.getByTestId('send-button').click();
      await expect(frame.getByText('你好！我是 Browser Agent。')).toBeVisible({ timeout: 20000 });
      await expect(frame.getByTestId('embedded-title')).toHaveText(RESTORE_TITLE, {
        timeout: 20000,
      });
      await input.fill('允许页面上的草稿');
      await page.waitForTimeout(600);

      // 禁用/受限站点不注入：没有浮窗宿主，也就不会读取标签会话
      await page.goto(RESTORE_SITE_BLOCKED, { waitUntil: 'domcontentloaded' });
      await expect(page.locator(HOST_ID)).toHaveCount(0);

      // 回到允许页面：同一标签记录仍在，开合与草稿都恢复
      await page.goto(RESTORE_SITE_A, { waitUntil: 'domcontentloaded' });
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });
      await expect
        .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 20000 })
        .toBe('block');
      const restored = await waitForEmbeddedFrame(page);
      await expect(restored.getByTestId('message-input')).toHaveValue('允许页面上的草稿', {
        timeout: 20000,
      });
    } finally {
      await seedFloatingButtonSettings(context, extensionId, {
        enabled: true,
        position: null,
        blacklist: [],
        panelWidth: 420,
      });
    }
  });
});

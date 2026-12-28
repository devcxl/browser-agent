/**
 * #451 双浏览器完整旅程与异常恢复验收（Chrome/Chromium 侧）。
 *
 * 以真实构建产物验证：#438 的主旅程组合场景：
 * - 原网页表单状态在展开/返回过程中不被重载或替换
 * - 浮窗草稿随原生分屏交接进入主界面，切换会话后草稿按会话隔离
 * - 宽/窄布局切换保留输入与草稿，设置进出不丢状态
 * - 原生分屏配对真实创建并共享 splitViewId；返回悬浮聊天带回当前会话
 * - 已有用户分屏时不拆用户布局（occupied），保留原浮窗
 *
 * 前置条件：npm run build:chrome
 */

import {
  test,
  expect,
  chromium,
  type BrowserContext,
  type CDPSession,
  type Frame,
  type Page,
} from '@playwright/test';
import path from 'path';
import { createMockResponder, helloResponse } from './helpers/mock-llm';

const EXTENSION_PATH = path.resolve(import.meta.dirname, '../dist/chrome-mv3');
/**
 * 可选：指向正式渠道 Google Chrome 可执行文件时用真实稳定版复验；
 * 未设置时使用 Playwright 的完整 Chromium（channel: 'chromium'，新 headless 支持扩展）。
 */
const CHROME_EXECUTABLE = process.env.CHROME_EXECUTABLE;
const HOST_ID = '#ba-floating-host';
const BUTTON_LABEL = '打开聊天';
const COLLAPSE_LABEL = '收起聊天';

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

const ORDER_SITE = 'https://order.example.test/';
const FLIGHT_SITE = 'https://flight.example.test/';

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
  panelDisplay: string | null;
}

async function inspectShadow(cdp: CDPSession): Promise<ShadowSnapshot> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as {
    root: CdpNode;
  };
  const button = findNode(
    root,
    (node) => node.nodeName === 'BUTTON' && hasClass(node, 'float-btn'),
  );
  const panel = findNode(root, (node) => hasClass(node, 'panel-container'));
  const buttonAttrs = button ? nodeAttributes(button) : {};

  let buttonCenter: ShadowSnapshot['buttonCenter'] = null;
  if (button) {
    const box = (await cdp.send('DOM.getBoxModel', { nodeId: button.nodeId })) as {
      model: { content: number[] };
    };
    const quad = box.model.content;
    if (quad.length >= 8) {
      buttonCenter = {
        x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
        y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
      };
    }
  }

  let panelDisplay: string | null = null;
  if (panel) {
    const { computedStyle } = (await cdp.send('CSS.getComputedStyleForNode', {
      nodeId: panel.nodeId,
    })) as { computedStyle: Array<{ name: string; value: string }> };
    panelDisplay = computedStyle.find((p) => p.name === 'display')?.value ?? null;
  }

  return {
    buttonCenter,
    buttonAriaLabel: buttonAttrs['aria-label'] ?? null,
    panelDisplay,
  };
}

async function clickFloatingButton(page: Page, cdp: CDPSession): Promise<void> {
  const { buttonCenter } = await inspectShadow(cdp);
  if (!buttonCenter) throw new Error('未找到浮动按钮');
  await page.mouse.click(buttonCenter.x, buttonCenter.y);
}

function panelFrames(page: Page): Frame[] {
  return page.frames().filter((f) => f.url().includes('sidepanel.html'));
}

async function waitForEmbeddedFrame(page: Page): Promise<Frame> {
  await expect.poll(() => panelFrames(page).length, { timeout: 15000 }).toBeGreaterThan(0);
  return panelFrames(page)[0]!;
}

async function openPanel(page: Page, cdp: CDPSession): Promise<Frame> {
  await clickFloatingButton(page, cdp);
  await expect
    .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
    .toBe('block');
  const frame = await waitForEmbeddedFrame(page);
  await expect(frame.getByTestId('embedded-header')).toBeVisible({ timeout: 15000 });
  return frame;
}

async function seedStorage(
  context: BrowserContext,
  extensionId: string,
  data: Record<string, unknown>,
): Promise<void> {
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

async function installRoutes(context: BrowserContext): Promise<void> {
  await context.route(`${ORDER_SITE}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><title>订单页</title></head><body>
        <h1>订单确认</h1>
        <label>订单备注 <input id="order-note" type="text" /></label>
        <button id="order-submit" type="button">提交订单</button>
        <script>window.__docMarker = 'original';</script>
      </body></html>`,
    }),
  );
  await context.route(`${FLIGHT_SITE}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><title>航班页</title></head><body>
        <h1>查航班</h1><input id="flight-search" type="text" />
      </body></html>`,
    }),
  );
}

async function installMockLlm(context: BrowserContext): Promise<{ requests: string[] }> {
  const tracker = { requests: [] as string[] };
  const titles = ['订单备注任务', '查航班任务'];
  let titleIndex = 0;
  await context.route('https://mock-api.example.com/**', async (route) => {
    const body = route.request().postData() ?? '';
    tracker.requests.push(body);
    if (body.includes('生成一个准确、简洁的会话标题')) {
      const title = titles[Math.min(titleIndex, titles.length - 1)]!;
      titleIndex += 1;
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
              message: { role: 'assistant', content: title },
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

async function readTabs(context: BrowserContext): Promise<
  Array<{
    id: number;
    url: string;
    windowId: number;
    splitViewId?: number;
    active: boolean;
  }>
> {
  const worker = context.serviceWorkers()[0];
  if (!worker) throw new Error('缺少扩展 service worker');
  return worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return tabs.map((tab) => ({
      id: tab.id!,
      url: tab.url ?? '',
      windowId: tab.windowId,
      splitViewId: tab.splitViewId,
      active: tab.active,
    }));
  });
}

test.describe('双浏览器验收（Chrome/Chromium）', () => {
  let context: BrowserContext;
  let extensionId = '';

  test.beforeAll(async () => {
    context = await chromium.launchPersistentContext('', {
      ...(CHROME_EXECUTABLE
        ? { executablePath: CHROME_EXECUTABLE }
        : { channel: 'chromium' as const }),
      headless: true,
      args: CHROME_EXECUTABLE
        ? ['--lang=zh-CN', '--enable-unsafe-extension-debugging']
        : [
            `--disable-extensions-except=${EXTENSION_PATH}`,
            `--load-extension=${EXTENSION_PATH}`,
            '--lang=zh-CN',
          ],
      // 正式版 Chrome 需要通过 CDP loadUnpacked 装载扩展，必须移除 Playwright 默认的 --disable-extensions
      ...(CHROME_EXECUTABLE ? { ignoreDefaultArgs: ['--disable-extensions'] } : {}),
      viewport: { width: 1280, height: 720 },
    });
    if (CHROME_EXECUTABLE) {
      // 正式渠道 Google Chrome 137+ 不再接受 --load-extension：按官方建议用 CDP Extensions.loadUnpacked 装载构建产物
      const browser = context.browser();
      if (!browser) throw new Error('缺少 browser 对象，无法通过 CDP 装载扩展');
      const cdp = await browser.newBrowserCDPSession();
      const loaded = (await cdp.send(
        'Extensions.loadUnpacked' as never,
        { path: EXTENSION_PATH } as never,
      )) as unknown as { id: string };
      extensionId = loaded.id;
      // 打开一次扩展页触发后台 service worker 启动
      const wake = await context.newPage();
      await wake.goto(`chrome-extension://${extensionId}/sidepanel.html`);
      await wake.waitForLoadState('domcontentloaded');
      await wake.close();
      await context
        .waitForEvent('serviceworker', { timeout: 15000 })
        .catch(() => context.serviceWorkers()[0] ?? null);
    } else {
      const ready = await context
        .waitForEvent('serviceworker', { timeout: 30000 })
        .catch(() => context.serviceWorkers()[0] ?? null);
      extensionId = ready?.url().split('/')[2] ?? '';
    }
    await installRoutes(context);
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test('完整旅程：浮窗草稿 → 原生分屏 → 宽窄布局/设置 → 切换会话 → 定位/返回悬浮聊天', async () => {
    test.setTimeout(90000);
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
      preferences: { theme: 'system', accentColor: '#c2410c', sidebarExpanded: true },
    });
    const tracker = await installMockLlm(context);

    const orderPage = await context.newPage();
    const cdp = await context.newCDPSession(orderPage);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await orderPage.goto(ORDER_SITE, { waitUntil: 'domcontentloaded' });
    await orderPage.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    // 原网页的真实表单与文档身份（用于验证展开/返回不重载原文档）
    await orderPage.locator('#order-note').fill('不要丢失的订单备注');
    await orderPage.evaluate(() => {
      (window as unknown as { __docMarker: string }).__docMarker = 'kept';
    });

    // 1) 浮窗中建立首条会话与草稿
    const frame = await openPanel(orderPage, cdp);
    const embeddedInput = frame.getByTestId('message-input');
    await expect(embeddedInput).toBeVisible({ timeout: 15000 });
    await embeddedInput.fill('帮我记录订单备注');
    await frame.getByTestId('send-button').click();
    await expect(frame.getByText('你好！我是 Browser Agent。')).toBeVisible({ timeout: 20000 });
    await expect(frame.getByTestId('embedded-title')).toHaveText('订单备注任务', {
      timeout: 20000,
    });
    await embeddedInput.fill('尚未发送的订单草稿');

    // 2) 显式展开到主界面：创建原生分屏并交接当前会话/草稿
    const [splitPage] = await Promise.all([
      context.waitForEvent('page', { timeout: 30000 }),
      frame.getByTestId('embedded-expand-button').click(),
    ]);
    await splitPage.waitForLoadState('domcontentloaded');
    expect(splitPage.url()).toContain('sidepanel.html');

    // 主界面完成交接：消息与草稿可用，旧浮窗收起但原网页保持原样
    await expect(splitPage.getByTestId('chat-header-title')).toHaveText('订单备注任务', {
      timeout: 30000,
    });
    await expect(splitPage.getByText('你好！我是 Browser Agent。')).toBeVisible({
      timeout: 20000,
    });
    await expect(splitPage.getByTestId('message-input')).toHaveValue('尚未发送的订单草稿');
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 15000 })
      .toBe('none');
    expect(await orderPage.locator('#order-note').inputValue()).toBe('不要丢失的订单备注');
    expect(
      await orderPage.evaluate(
        () => (window as unknown as { __docMarker?: string }).__docMarker ?? null,
      ),
    ).toBe('kept');

    // 原生分屏真实配对：两个标签同窗口且 splitViewId 一致
    const splitTabs = await readTabs(context);
    const orderTab = splitTabs.find((t) => t.url.startsWith(ORDER_SITE));
    const chatTab = splitTabs.find(
      (t) =>
        t.url.startsWith(`chrome-extension://${extensionId}/sidepanel.html?split=1`) ||
        (t.url.startsWith(`chrome-extension://${extensionId}/sidepanel.html`) &&
          t.url.includes('handoff')),
    );
    expect(orderTab).toBeTruthy();
    expect(chatTab).toBeTruthy();
    expect(orderTab!.splitViewId).toBeDefined();
    expect(orderTab!.splitViewId).toBeGreaterThanOrEqual(0);
    expect(orderTab!.splitViewId).toBe(chatTab!.splitViewId);
    expect(orderTab!.windowId).toBe(chatTab!.windowId);

    // 3) 宽窄布局切换保留草稿、阅读位置与焦点
    const splitInput = splitPage.getByTestId('message-input');
    // 追加几轮消息让聊天区产生可滚动高度（同时验证完整消息历史）
    for (let index = 1; index <= 3; index += 1) {
      await splitInput.fill(`补充消息 ${index}`);
      await splitPage.getByTestId('send-button').click();
      await expect(splitPage.locator('[data-testid="message-bubble"]')).toHaveCount(2 + index * 2, {
        timeout: 20000,
      });
    }
    await splitInput.fill('尚未发送的订单草稿');
    const scroller = splitPage.getByTestId('chat-scroll-container');
    const scrollMetrics = await scroller.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);
    await scroller.evaluate((el) => {
      // 容器带 scroll-smooth：测试要精确设置位置，必须显式瞬时滚动
      el.scrollTo({ top: 40, behavior: 'instant' });
    });
    const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
    await splitInput.focus();
    await splitPage.setViewportSize({ width: 420, height: 640 });
    await expect(splitPage.getByTestId('drawer-toggle')).toBeVisible();
    await expect(splitInput).toHaveValue('尚未发送的订单草稿');
    const focusPreserved = await splitInput.evaluate((el) => document.activeElement === el);
    expect(focusPreserved).toBe(true);
    const scrollAfterNarrow = await scroller.evaluate((el) => el.scrollTop);
    // 响应式重排允许像素不完全一致（允许一个消息行高的重排偏差），但不得重置回顶部
    expect(scrollAfterNarrow).toBeGreaterThan(0);
    expect(Math.abs(scrollAfterNarrow - scrollBefore)).toBeLessThanOrEqual(40);
    await splitPage.setViewportSize({ width: 1280, height: 720 });
    await expect(splitPage.getByTestId('conversation-nav')).toBeVisible();
    await expect(splitInput).toHaveValue('尚未发送的订单草稿');
    const scrollAfterWide = await scroller.evaluate((el) => el.scrollTop);
    // 响应式重排允许像素不完全一致（允许一个消息行高的重排偏差），但不得重置回顶部
    expect(scrollAfterWide).toBeGreaterThan(0);
    expect(Math.abs(scrollAfterWide - scrollBefore)).toBeLessThanOrEqual(40);

    // 4) 进入设置并返回：草稿保留，原会话仍在
    await splitPage.getByTestId('settings-button').click();
    await expect(splitPage.getByTestId('settings-panel')).toBeVisible();
    await splitPage.getByTestId('settings-appearance-tab').click();
    await expect(splitPage.getByTestId('settings-panel')).toBeVisible();
    await splitPage.getByTestId('settings-return-button').click();
    await expect(splitPage.getByTestId('settings-panel')).toHaveCount(0);
    await expect(splitInput).toHaveValue('尚未发送的订单草稿');
    await expect(splitPage.getByTestId('chat-header-title')).toHaveText('订单备注任务');

    // 5) 定位网页：使用既有标签切换（不新建标签/窗口），当前页仍是原订单页
    await expect(splitPage.getByTestId('page-target-trigger')).toBeVisible();
    await splitPage.getByTestId('page-target-trigger').click();
    await expect(splitPage.getByTestId('page-target-sheet')).toBeVisible();
    await splitPage.getByTestId('page-target-locate').click();
    await expect(splitPage.getByTestId('page-target-sheet')).toHaveCount(0);
    await expect
      .poll(
        async () => (await readTabs(context)).find((t) => t.url.startsWith(ORDER_SITE))?.active,
        {
          timeout: 10000,
        },
      )
      .toBe(true);
    const tabsAfterLocate = await readTabs(context);
    expect(tabsAfterLocate.filter((t) => t.url.startsWith(ORDER_SITE))).toHaveLength(1);
    expect(tabsAfterLocate.filter((t) => t.url.startsWith(FLIGHT_SITE))).toHaveLength(0);
    await splitPage.bringToFront();

    // 6) 同站/异站切到新会话：草稿按会话隔离，互不污染；新会话不继承原会话目标
    await splitPage.getByTestId('new-conversation-button').click();
    await expect(splitInput).toHaveValue('');
    await expect(splitPage.getByTestId('page-target-trigger-label')).toHaveText(
      '当前页不可操作 · 选择网页',
    );
    await splitInput.fill('帮我查航班');
    await splitPage.getByTestId('send-button').click();
    await expect(splitPage.getByText('你好！我是 Browser Agent。').last()).toBeVisible({
      timeout: 20000,
    });
    await expect(splitPage.getByTestId('chat-header-title')).toHaveText('查航班任务', {
      timeout: 20000,
    });
    await splitInput.fill('尚未发送的查航班草稿');

    // 切回原会话：原草稿恢复，再切回查航班会话草稿仍在
    const conversationItems = splitPage.getByTestId('conversation-item');
    await expect(conversationItems).toHaveCount(2);
    await conversationItems.filter({ hasText: '订单备注任务' }).click();
    await expect(splitPage.getByTestId('chat-header-title')).toHaveText('订单备注任务');
    await expect(splitInput).toHaveValue('尚未发送的订单草稿');
    await conversationItems.filter({ hasText: '查航班任务' }).click();
    await expect(splitPage.getByTestId('chat-header-title')).toHaveText('查航班任务');
    await expect(splitInput).toHaveValue('尚未发送的查航班草稿');

    // 7) 主动返回悬浮聊天：带回当前选中的会话，原分屏解除且原网页不关闭
    await splitPage.getByTestId('split-view-return-widget').click();
    await expect.poll(() => splitPage.isClosed(), { timeout: 20000 }).toBe(true);
    await orderPage.bringToFront();
    const returnFrame = await waitForEmbeddedFrame(orderPage);
    await expect(returnFrame.getByTestId('embedded-title')).toHaveText('查航班任务', {
      timeout: 20000,
    });
    await expect(returnFrame.getByTestId('message-input')).toHaveValue('尚未发送的查航班草稿');
    expect(await orderPage.locator('#order-note').inputValue()).toBe('不要丢失的订单备注');
    expect(
      await orderPage.evaluate(
        () => (window as unknown as { __docMarker?: string }).__docMarker ?? null,
      ),
    ).toBe('kept');

    // 返回后分屏已解除：原网页 splitViewId 回到 -1，且订单页未关闭
    const tabsAfterReturn = await readTabs(context);
    const returnedOrderTab = tabsAfterReturn.find((t) => t.url.startsWith(ORDER_SITE));
    expect(returnedOrderTab).toBeTruthy();
    expect(
      returnedOrderTab!.splitViewId === undefined || returnedOrderTab!.splitViewId === -1,
    ).toBe(true);
    expect(tracker.requests.length).toBeGreaterThan(0);
    await orderPage.close();
  });

  test('已有用户分屏：展开返回 occupied，不拆用户布局且原浮窗仍可用', async () => {
    test.setTimeout(60000);
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
    });
    const tracker = await installMockLlm(context);

    const orderPage = await context.newPage();
    const cdp = await context.newCDPSession(orderPage);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await orderPage.goto(ORDER_SITE, { waitUntil: 'domcontentloaded' });
    await orderPage.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    // 模拟用户已有原生分屏：订单页与一个普通网页并排
    const otherPage = await context.newPage();
    await otherPage.goto(FLIGHT_SITE, { waitUntil: 'domcontentloaded' });
    const worker = context.serviceWorkers()[0]!;
    const paired = await worker.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const order = tabs.find((t) => (t.url ?? '').startsWith('https://order.example.test/'));
      const other = tabs.find((t) => (t.url ?? '').startsWith('https://flight.example.test/'));
      if (!order?.id || !other?.id) return null;
      const id = await (
        chrome.tabs as unknown as { createSplit: (ids: [number, number]) => Promise<number> }
      ).createSplit([order.id, other.id]);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const check = await chrome.tabs.query({});
      return {
        id,
        orderSplit: check.find((t) => t.id === order.id)?.splitViewId,
        otherSplit: check.find((t) => t.id === other.id)?.splitViewId,
      };
    });
    expect(paired).not.toBeNull();
    expect(paired!.orderSplit).toBe(paired!.otherSplit);
    expect(paired!.orderSplit).toBeGreaterThanOrEqual(0);

    const frame = await openPanel(orderPage, cdp);
    const input = frame.getByTestId('message-input');
    await expect(input).toBeVisible({ timeout: 15000 });
    await input.fill('已有分屏时的草稿');

    const pagesBefore = context.pages().length;
    const expandButton = frame.getByTestId('embedded-expand-button');
    await expect(expandButton).toBeEnabled({ timeout: 15000 });
    // 分屏内非活动侧标签用 DOM click 触发，避免 Playwright 坐标点击落到另一侧分屏
    await expandButton.evaluate((el) => (el as HTMLElement).click());
    await expect(frame.getByTestId('split-view-notice')).toContainText(
      '当前网页已与其他标签并排，未改动你的分屏布局',
      { timeout: 15000 },
    );
    // 未创建新的主界面标签，原浮窗仍可用，草稿保留
    expect(context.pages().length).toBe(pagesBefore);
    expect((await inspectShadow(cdp)).panelDisplay).toBe('block');
    await expect(input).toHaveValue('已有分屏时的草稿');
    // 用户原有分屏未被拆
    const tabs = await readTabs(context);
    const orderTab = tabs.find((t) => t.url.startsWith(ORDER_SITE));
    const otherTab = tabs.find((t) => t.url.startsWith(FLIGHT_SITE));
    expect(orderTab?.splitViewId).toBe(paired!.orderSplit);
    expect(otherTab?.splitViewId).toBe(paired!.otherSplit);
    expect(tracker.requests.length).toBe(0);

    await otherPage.close();
    await orderPage.close();
  });
});

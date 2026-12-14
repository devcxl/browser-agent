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
    const [x1, y1, x2, y2] = box.model.content as [number, number, number, number];
    buttonCenter = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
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

  test('标题栏展示会话标题与当前网页，展开入口禁用并解释原因', async () => {
    const frame = await openPanel(page, cdp);

    await expect(frame.getByTestId('embedded-title')).toHaveText('BrowserAgent');
    await expect(frame.getByTestId('embedded-page')).toHaveText('当前网页：example.com');

    const expand = frame.getByTestId('embedded-expand-button');
    await expect(expand).toBeDisabled();
    await expect(expand).toHaveAttribute('title', '主界面展开暂不可用');
    const describedBy = await expand.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(frame.locator(`#${describedBy}`)).toHaveText(/尚不支持/);
  });

  test('左右两侧停靠时浮窗避开悬浮球，标题栏操作可点击', async () => {
    for (const side of ['right', 'left'] as const) {
      await seedFloatingButtonSettings(context, extensionId, {
        enabled: true,
        position: { side, top: 200 },
        blacklist: [],
        panelWidth: 420,
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

      const frame = await openPanel(page, cdp);
      const headerBox = await frame.getByTestId('embedded-header').boundingBox();
      const { buttonCenter } = await inspectShadow(cdp);
      expect(headerBox).not.toBeNull();
      expect(buttonCenter).not.toBeNull();

      // 默认球 200–260；卡片必须整体下移，标题栏不能被球遮住
      expect(buttonCenter!.y + 30).toBeLessThanOrEqual(headerBox!.y);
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

    await frame.getByTestId('embedded-collapse-button').click();
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('none');
    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);
  });

  test('拖动标题栏移动浮窗，松开不触发展开', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
      panelWidth: 420,
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    const frame = await openPanel(page, cdp);
    const header = frame.getByTestId('embedded-header');
    // 等待打开过渡结束，避免在卡片仍缩放/位移时取样
    await page.waitForTimeout(250);
    const box = await header.boundingBox();
    expect(box).not.toBeNull();
    const before = await inspectShadow(cdp);

    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 - 160, box!.y + box!.height / 2 - 120, {
      steps: 10,
    });
    await page.mouse.up();

    await expect
      .poll(async () => (await inspectShadow(cdp)).panelLeft, { timeout: 5000 })
      .not.toBe(before.panelLeft);
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelTop, { timeout: 5000 })
      .not.toBe(before.panelTop);

    // 仍是同一个打开态浮窗，未误触展开
    expect((await inspectShadow(cdp)).panelDisplay).toBe('block');
    expect((await inspectShadow(cdp)).buttonAriaLabel).toBe(COLLAPSE_LABEL);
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

    // 标题栏内的收起入口可点击；球也回到「打开聊天」
    await frame.getByTestId('embedded-collapse-button').click();
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
      .toBe('none');
    await expect.poll(async () => (await inspectShadow(cdp)).buttonAriaLabel).toBe(BUTTON_LABEL);

    const { buttonCenter } = await inspectShadow(cdp);
    expect(buttonCenter).not.toBeNull();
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

  test('配置面板宽度后打开浮窗，容器宽度等于配置值', async () => {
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
    // 视口 1280 > 620，配置值直接生效
    await expect
      .poll(async () => (await inspectShadow(cdp)).panelWidth, { timeout: 10000 })
      .toBe('620px');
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
});

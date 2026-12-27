/**
 * 浮动控件基础 E2E：挂载、开合、状态与黑名单
 *
 * 前置条件：npm run build:chrome 生成 dist/chrome-mv3/
 * 运行方式：npx playwright test e2e/tests/floating-widget.spec.ts
 */

import { test, expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import {
  BUTTON_LABEL,
  COLLAPSE_LABEL,
  HOST_ID,
  MOCK_PROVIDER,
  clickFloatingButton,
  createFloatingPage,
  inspectShadow,
  launchFloatingWidgetContext,
  openPanel,
  panelFrames,
  seedFloatingButtonSettings,
  seedStorage,
  findNode,
  nodeAttributes,
  type CdpNode,
} from '../helpers/floating-widget';

test.describe('浮动控件基础 E2E：挂载、开合、状态与黑名单', () => {
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;
  let extensionId = '';

  test.beforeAll(async () => {
    ({ context, extensionId } = await launchFloatingWidgetContext());
  });

  test.afterAll(async () => {
    await context?.close();
  });

  test.beforeEach(async () => {
    ({ page, cdp } = await createFloatingPage(context));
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

  test('收起再展开保留未发送草稿（iframe 常驻，不终止会话）', async () => {
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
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
    });

    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator(HOST_ID)).toHaveCount(0);
    } finally {
      await seedFloatingButtonSettings(context, extensionId, {
        enabled: true,
        position: null,
        blacklist: [],
      });
    }
  });

  test('刷新后保存的位置仍使浮动按钮位于视口内', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: { side: 'right', top: 2000 },
      blacklist: [],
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
      });
    }
  });
});

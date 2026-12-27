/**
 * 浮动控件布局 E2E：停靠、拖拽、缩放与位置持久化
 *
 * 前置条件：npm run build:chrome 生成 dist/chrome-mv3/
 * 运行方式：npx playwright test e2e/tests/floating-widget-layout.spec.ts
 */

import { test, expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import {
  BUTTON_LABEL,
  COLLAPSE_LABEL,
  HOST_ID,
  clickFloatingButton,
  createFloatingPage,
  dragResizeHandle,
  handleCenter,
  inspectShadow,
  launchFloatingWidgetContext,
  openPanel,
  readFloatingButtonSettings,
  seedFloatingButtonSettings,
} from '../helpers/floating-widget';

test.describe('浮动控件布局 E2E：停靠、拖拽、缩放与位置持久化', () => {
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

  test('左右两侧停靠时浮窗位于球的另一侧，嵌入头部操作可点击', async () => {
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

      // 真实点击头部收起按钮：若被悬浮球拦截，Playwright 的可点击性检查会失败
      await frame.getByTestId('embedded-collapse-button').click();
      await expect
        .poll(async () => (await inspectShadow(cdp)).panelDisplay, { timeout: 10000 })
        .toBe('none');
    }
  });

  test('窄屏且球靠近顶部时，嵌入头部与收起按钮仍可点击', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: { side: 'right', top: 20 },
      blacklist: [],
    });
    await page.setViewportSize({ width: 360, height: 480 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(HOST_ID).waitFor({ state: 'attached', timeout: 15000 });

    const frame = await openPanel(page, cdp);
    const headerBox = await frame.getByTestId('embedded-header').boundingBox();
    const { buttonCenter } = await inspectShadow(cdp);
    expect(headerBox).not.toBeNull();
    expect(buttonCenter).not.toBeNull();

    // 球 20–80；浮窗头部被移动到球下方，按钮可直接命中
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
        buttonBox!.x < buttonCenter!.x + 30 &&
        buttonBox!.x + buttonBox!.width > buttonCenter!.x - 30;
      const overlapsY =
        buttonBox!.y < buttonCenter!.y + 30 &&
        buttonBox!.y + buttonBox!.height > buttonCenter!.y - 30;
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

  test('窄窗口下嵌入头部与收起入口仍可达', async () => {
    await seedFloatingButtonSettings(context, extensionId, {
      enabled: true,
      position: null,
      blacklist: [],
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
        buttonBox!.x < buttonCenter!.x + 30 &&
        buttonBox!.x + buttonBox!.width > buttonCenter!.x - 30;
      const overlapsY =
        buttonBox!.y < buttonCenter!.y + 30 &&
        buttonBox!.y + buttonBox!.height > buttonCenter!.y - 30;
      expect(overlapsX && overlapsY).toBe(false);
    }

    // 头部内的收起入口可点击；球也回到「打开聊天」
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
      .poll(
        async () => {
          const stored = await readFloatingButtonSettings(context, extensionId);
          return {
            position: stored.position ?? null,
            panelSize: stored.panelSize ?? null,
          };
        },
        { timeout: 5000 },
      )
      .toEqual({ position: null, panelSize: null });
  });
});

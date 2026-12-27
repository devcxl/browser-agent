/**
 * 浮动控件会话恢复 E2E：跨站/刷新恢复、标签隔离与禁用站点
 *
 * 前置条件：npm run build:chrome 生成 dist/chrome-mv3/
 * 运行方式：npx playwright test e2e/tests/floating-widget-session.spec.ts
 */

import { test, expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import {
  HOST_ID,
  MOCK_PROVIDER,
  RESTORE_SITE_A,
  RESTORE_SITE_B,
  RESTORE_SITE_BLOCKED,
  RESTORE_TITLE,
  createFloatingPage,
  expectRestoredPanel,
  inspectShadow,
  launchFloatingWidgetContext,
  mockWidgetChat,
  openPanel,
  panelFrames,
  seedFloatingButtonSettings,
  seedStorage,
  waitForEmbeddedFrame,
} from '../helpers/floating-widget';

test.describe('浮动控件会话恢复 E2E：跨站/刷新恢复、标签隔离与禁用站点', () => {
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

  test('同一标签页跨站/刷新/前进后退恢复会话、消息与草稿，且不重发消息', async () => {
    test.setTimeout(120000);
    await seedStorage(context, extensionId, {
      providers: [MOCK_PROVIDER],
      floatingButtonSettings: {
        enabled: true,
        position: null,
        blacklist: [],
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
      });
    }
  });
});

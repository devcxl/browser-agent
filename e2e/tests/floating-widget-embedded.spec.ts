/**
 * 浮动控件嵌入交互 E2E：头部、抽屉设置与单页选择器
 *
 * 前置条件：npm run build:chrome 生成 dist/chrome-mv3/
 * 运行方式：npx playwright test e2e/tests/floating-widget-embedded.spec.ts
 */

import { test, expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import {
  HOST_ID,
  MOCK_PROVIDER,
  RESTORE_SITE_A,
  createFloatingPage,
  inspectShadow,
  launchFloatingWidgetContext,
  openPanel,
  readStorageKey,
  seedFloatingButtonSettings,
  seedStorage,
} from '../helpers/floating-widget';

test.describe('浮动控件嵌入交互 E2E：头部、抽屉设置与单页选择器', () => {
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

  test('嵌入头部展示会话标题与当前网页，展开入口按运行时能力启用或解释不可用原因', async () => {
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

  test('嵌入操作网页控件：折叠态、底部弹层、当前页/候选互斥、固定与取消固定', async () => {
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
      await expect(trigger).toHaveAttribute('data-state', 'follow');
      await expect(frame.getByTestId('page-target-trigger-label')).toContainText('Example Domain');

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
      expect(await frame.getByTestId('page-target-control').count()).toBe(1);
      expect(await frame.getByTestId('chat-header').count()).toBe(0);

      // 打开 @ 标签选择器，再打开单页选择器：@ 菜单被互斥关闭，弹层出现
      await frame.getByTestId('add-context-button').click();
      await expect(frame.getByTestId('mention-tab-picker')).toBeVisible();
      await trigger.click();
      await expect(frame.getByTestId('mention-tab-picker')).toHaveCount(0);
      const sheet = frame.getByTestId('page-target-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('选择操作网页');
      const follow = frame.getByTestId('page-target-follow-current');
      await expect(follow).toContainText('Example Domain');
      await expect(follow).toHaveAttribute('aria-pressed', 'true');

      // 候选只列当前窗口其他可操作网页，不重复当前页
      const picker = frame.getByTestId('page-target-picker');
      await expect(picker).toBeVisible();
      await expect(picker).toContainText('站点 A');
      expect(await picker.textContent()).not.toContain('Example Domain');

      // 固定候选：核验通过后关闭弹层并更新折叠态
      await picker.getByRole('button', { name: /站点 A/ }).click();
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toHaveAttribute('data-state', 'pinned');
      await expect(frame.getByTestId('page-target-trigger-label')).toContainText('站点 A');
      await expect(frame.getByTestId('page-target-trigger-tag')).toHaveText('已固定');

      // 重新打开：已选目标带勾选，定位可用；取消固定回到跟随当前页
      await trigger.click();
      await expect(frame.getByTestId('page-target-option-selected')).toHaveText('已选');
      await expect(frame.getByTestId('page-target-locate')).toBeEnabled();
      await frame.getByTestId('page-target-unpin').click();
      await expect(sheet).toHaveCount(0);
      await expect(trigger).toHaveAttribute('data-state', 'follow');
      await expect(frame.getByTestId('page-target-trigger-label')).toContainText('Example Domain');

      // 再次打开：跟随当前页为已选态；Esc 仅关闭弹层不关浮窗
      await trigger.click();
      await expect(frame.getByTestId('page-target-follow-current')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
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
});

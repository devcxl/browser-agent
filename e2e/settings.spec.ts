import { test as base, expect, chromium, type Page, type BrowserContext } from '@playwright/test';
import path from 'path';
import { createMockResponder, noSkillResponse } from './helpers/mock-llm';

const EXTENSION_PATH = path.resolve(import.meta.dirname, '../dist/chrome-mv3');
const SIDEPANEL_PATH = 'sidepanel.html';

const MOCK_PROVIDER = {
  id: 'mock-provider',
  name: 'Mock Provider',
  providerId: 'mock',
  endpoint: 'https://mock-api.example.com/v1',
  api: 'https://mock-api.example.com/v1',
  npm: '@ai-sdk/openai-compatible',
  apiKey: 'sk-mock-key',
  isLocalTrusted: false,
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

type TestFixtures = {
  extensionContext: BrowserContext;
  extensionId: string;
};

const test = base.extend<TestFixtures>({
  extensionContext: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--lang=zh-CN',
      ],
    });
    await use(context);
    await context.close();
  },
  extensionId: async ({ extensionContext }, use) => {
    let worker = extensionContext.serviceWorkers()[0] ?? null;
    if (!worker) {
      worker = await extensionContext.waitForEvent('serviceworker', { timeout: 15000 });
    }
    await use(worker.url().split('/')[2]!);
  },
});

async function seedStorage(
  context: BrowserContext,
  extensionId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(
    (seed) =>
      new Promise<void>((resolve) => {
        chrome.storage.local.set(seed, resolve);
      }),
    data,
  );
  await page.close();
}

async function openSidepanel(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
  await page.waitForLoadState('domcontentloaded');
  return page;
}

async function mockChat(context: BrowserContext): Promise<void> {
  // Agent 运行在后台 Service Worker，模型请求由其发起；page.route 拦截不到
  // Service Worker 的请求，必须在 context 级别注册。
  await context.route('**/v1/chat/completions', async (route) => {
    const request = route.request().postDataJSON() as { stream?: boolean };
    if (request.stream) {
      await createMockResponder([noSkillResponse])(route);
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'mock-classifier',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '{"toolCategories":{}}' },
            finish_reason: 'stop',
          },
        ],
      }),
    });
  });
}

test.describe('Settings workspace', () => {
  test('keeps conversation, draft and returns from settings in wide and drawer layouts', async ({
    extensionContext,
    extensionId,
  }) => {
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      jevSettings: { enabled: false, apiKey: '' },
    });

    const page = await openSidepanel(extensionContext, extensionId);
    await mockChat(extensionContext);

    const input = page.getByTestId('message-input');
    await input.fill('帮我比较两台相机');
    await input.press('Enter');
    await expect(page.locator('[data-testid="message-bubble"]').last()).toContainText(
      '有什么可以帮你的',
      { timeout: 20000 },
    );

    // 留下草稿并滚动到聊天历史（阅读位置）
    await input.fill('未发送的草稿');
    const scroller = page.getByTestId('chat-scroll-container');
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    const scrollBefore = await scroller.evaluate((el) => el.scrollTop);

    // 常驻布局：进入设置，左栏四组九项 + 底部返回
    await page.getByTestId('settings-button').click();
    await expect(page.getByTestId('settings-panel')).toBeVisible();
    await expect(page.getByTestId('settings-nav')).toBeVisible();
    await expect(page.locator('[data-testid^="settings-"][data-testid$="-tab"]')).toHaveCount(10);
    await expect(page.getByTestId('chat-header-title')).toHaveText('外观');
    await page.getByTestId('settings-data-tab').click();
    await expect(page.getByTestId('export-all-button')).toBeVisible();

    await page.getByTestId('settings-return-button').click();
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    await expect(page.getByTestId('message-input')).toHaveValue('未发送的草稿');
    await expect(scroller).toBeVisible();
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(scrollBefore);

    // 抽屉布局：窄视图下从抽屉进入设置分类并返回会话
    await page.setViewportSize({ width: 420, height: 640 });
    await expect(page.getByTestId('drawer-toggle')).toBeVisible();
    await page.getByTestId('drawer-toggle').click();
    await expect(page.getByTestId('conversation-nav')).toBeVisible();
    await page.getByTestId('settings-button').click();
    await expect(page.getByTestId('settings-nav-shell')).toHaveAttribute('data-mode', 'drawer');
    await expect(page.getByTestId('settings-nav')).toBeVisible();
    await page.getByTestId('settings-agent-tab').click();
    await expect(page.getByTestId('agent-system-prompt-input')).toBeVisible();
    await expect(page.getByTestId('settings-nav-shell')).toHaveAttribute('aria-hidden', 'true');

    await page.getByTestId('drawer-toggle').click();
    await page.getByTestId('settings-return-button').click();
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    await expect(page.getByTestId('message-input')).toHaveValue('未发送的草稿');
  });
});

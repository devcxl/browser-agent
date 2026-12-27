import { test as base, expect, chromium, type Page, type BrowserContext } from '@playwright/test';
import path from 'path';
import { createMockResponder, extractLatestToolResultTexts } from './helpers/mock-llm';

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
  isLocal: true,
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
    let workers = extensionContext.serviceWorkers();
    let worker = workers.length > 0 ? workers[0] : null;
    if (!worker) {
      worker = await extensionContext.waitForEvent('serviceworker', { timeout: 15000 });
    }
    const id = worker.url().split('/')[2];
    await use(id);
  },
});

async function seedStorage(
  context: BrowserContext,
  extensionId: string,
  data: Record<string, unknown>,
) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
  await page.waitForLoadState('domcontentloaded');
  let builtinReady = false;
  for (let attempt = 0; attempt < 150 && !builtinReady; attempt += 1) {
    builtinReady = await page.evaluate(async () => {
      const result = await chrome.storage.local.get('builtin_skills_version');
      return (result as Record<string, unknown>).builtin_skills_version !== undefined;
    });
    if (!builtinReady) await page.waitForTimeout(100);
  }
  if (!builtinReady) throw new Error('等待内置技能注册超时');
  await page.evaluate((d) => {
    return new Promise<void>((resolve) => {
      chrome.storage.local.set(d, () => resolve());
    });
  }, data);
  await page.close();
}

function toolCallsResponse(
  ...toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>
) {
  return {
    id: 'mock-chat-' + Date.now(),
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant' as const,
          content: null,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          })),
        },
        finish_reason: 'tool_calls' as const,
      },
    ],
  };
}

function stopResponse(content: string) {
  return {
    id: 'mock-chat-' + Date.now(),
    choices: [
      {
        index: 0,
        message: { role: 'assistant' as const, content },
        finish_reason: 'stop' as const,
      },
    ],
  };
}

function parseCodeRunResult(requestBody: string): {
  success?: boolean;
  data?: {
    ok?: boolean;
    stdout?: string;
    stderr?: string;
    result?: unknown;
    error?: { reason?: string; message?: string };
    toolCalls?: Array<{ name?: string; ok?: boolean }>;
  };
} {
  const toolResults = extractLatestToolResultTexts(JSON.parse(requestBody));
  const text = toolResults.at(-1)?.text ?? '';
  expect(text).not.toBe('');
  return JSON.parse(text) as ReturnType<typeof parseCodeRunResult>;
}

test.describe('Code Mode E2E', () => {
  test('mock 模型发起 code_run → 确认预览 → 只读工具桥接调用 → 结果返回', async ({
    extensionContext,
    extensionId,
  }) => {
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true },
    });

    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');

    const code =
      "const tabs = await tools.tab_search({}); console.log('tabs=' + tabs.length); return tabs.length;";
    const capturedRequests: string[] = [];
    const responder = createMockResponder([
      toolCallsResponse({ id: 'call_code_1', name: 'code_run', args: { code, timeoutMs: 10000 } }),
      stopResponse('Code Mode 完成'),
    ]);
    await extensionContext.route('**/v1/chat/completions', async (route) => {
      capturedRequests.push(route.request().postData() ?? '');
      await responder(route);
    });

    const input = page.locator('[data-testid="message-input"]');
    await input.fill('用代码统计当前窗口标签页数量');
    await input.press('Enter');

    // 高风险工具确认弹窗展示代码预览、大小、超时与可调用工具
    const dialog = page.locator('[data-testid="confirm-dialog"]');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-testid="confirm-code-preview-code"]')).toContainText(
      'tools.tab_search',
    );
    await expect(page.locator('[data-testid="confirm-code-preview-size"]')).toContainText('字节');
    await expect(page.locator('[data-testid="confirm-code-preview-timeout"]')).toContainText(
      '10000',
    );
    await expect(page.locator('[data-testid="confirm-code-preview"]')).toContainText('tab_search');

    await page.locator('[data-testid="confirm-button"]').click();
    await expect(dialog).toBeHidden({ timeout: 15000 });

    await expect(page.locator('[data-testid="message-bubble"]').last()).toContainText(
      'Code Mode 完成',
      {
        timeout: 20000,
      },
    );

    // 第二次模型请求应携带 code_run 的真实执行结果（只读工具桥接成功）
    expect(capturedRequests.length).toBeGreaterThanOrEqual(2);
    const codeResult = parseCodeRunResult(capturedRequests[1]!);
    expect(codeResult.success).toBe(true);
    expect(codeResult.data?.ok).toBe(true);
    expect(codeResult.data?.stdout).toContain('tabs=');
    expect(codeResult.data?.result).toBe(2);
    expect(codeResult.data?.toolCalls?.some((c) => c.name === 'tab_search' && c.ok)).toBe(true);
  });

  test('拒绝 code_run 确认时不执行脚本', async ({ extensionContext, extensionId }) => {
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true },
    });

    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');

    const capturedRequests: string[] = [];
    const responder = createMockResponder([
      toolCallsResponse({
        id: 'call_code_2',
        name: 'code_run',
        args: { code: "console.log(['should','not','run'].join('-')); return 1;" },
      }),
      stopResponse('已取消'),
    ]);
    await extensionContext.route('**/v1/chat/completions', async (route) => {
      capturedRequests.push(route.request().postData() ?? '');
      await responder(route);
    });

    const input = page.locator('[data-testid="message-input"]');
    await input.fill('用代码整理标签页');
    await input.press('Enter');

    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible({ timeout: 15000 });
    await page.locator('[data-testid="cancel-button"]').click();
    await expect(page.locator('[data-testid="message-bubble"]').last()).toContainText('已取消', {
      timeout: 15000,
    });
    expect(capturedRequests[1] ?? '').not.toContain('should-not-run');
  });

  test('code_run 参数校验失败返回 invalid-params 且不执行脚本', async ({
    extensionContext,
    extensionId,
  }) => {
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true },
    });

    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');

    const capturedRequests: string[] = [];
    const responder = createMockResponder([
      toolCallsResponse({
        id: 'call_code_3',
        name: 'code_run',
        args: { code: 'console.log("CODE_RUN_SHOULD_NOT_EXECUTE")', timeoutMs: 0 },
      }),
      stopResponse('参数校验已拒绝'),
    ]);
    await extensionContext.route('**/v1/chat/completions', async (route) => {
      capturedRequests.push(route.request().postData() ?? '');
      await responder(route);
    });

    const input = page.locator('[data-testid="message-input"]');
    await input.fill('用代码执行脚本');
    await input.press('Enter');

    const dialog = page.locator('[data-testid="confirm-dialog"]');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    await page.locator('[data-testid="confirm-button"]').click();
    await expect(dialog).toBeHidden({ timeout: 15000 });

    await expect(page.locator('[data-testid="message-bubble"]').last()).toContainText(
      '参数校验已拒绝',
      { timeout: 20000 },
    );
    const second = capturedRequests[1] ?? '';
    expect(second).toContain('timeoutMs 必须是正数');
    expect(second).toContain('invalid-params');
    expect(second).not.toContain('\\"stdout\\":');
  });

  test('code_run 内调用写工具被拒绝且不产生副作用', async ({ extensionContext, extensionId }) => {
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true },
    });

    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');

    const code =
      "let blocked = ''; try { tools.tab_open({ url: 'https://example.com/' }); } catch (e) { blocked = String(e && e.message || e); } console.log('BLOCKED=' + blocked); return 'done';";
    const capturedRequests: string[] = [];
    const responder = createMockResponder([
      toolCallsResponse({
        id: 'call_code_write',
        name: 'code_run',
        args: { code, timeoutMs: 10000 },
      }),
      stopResponse('写工具被拒绝'),
    ]);
    await extensionContext.route('**/v1/chat/completions', async (route) => {
      capturedRequests.push(route.request().postData() ?? '');
      await responder(route);
    });

    const input = page.locator('[data-testid="message-input"]');
    await input.fill('用代码整理标签页');
    await input.press('Enter');
    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible({ timeout: 15000 });
    await page.locator('[data-testid="confirm-button"]').click();
    await expect(page.locator('[data-testid="message-bubble"]').last()).toContainText(
      '写工具被拒绝',
      {
        timeout: 20000,
      },
    );

    expect(capturedRequests.length).toBeGreaterThanOrEqual(2);
    const codeResult = parseCodeRunResult(capturedRequests[1]!);
    expect(codeResult.success).toBe(true);
    expect(codeResult.data?.ok).toBe(true);
    expect(codeResult.data?.result).toBe('done');
    expect(codeResult.data?.stdout).toContain('BLOCKED=');
    expect(extensionContext.pages().some((p) => p.url().includes('example.com'))).toBe(false);
  });

  test('code_run 超时返回结构化 timeout 错误且不挂起', async ({
    extensionContext,
    extensionId,
  }) => {
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true },
    });

    const page = await extensionContext.newPage();
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');

    const capturedRequests: string[] = [];
    const responder = createMockResponder([
      toolCallsResponse({
        id: 'call_code_timeout',
        name: 'code_run',
        args: { code: 'while (true) {}', timeoutMs: 100 },
      }),
      stopResponse('超时已返回'),
    ]);
    await extensionContext.route('**/v1/chat/completions', async (route) => {
      capturedRequests.push(route.request().postData() ?? '');
      await responder(route);
    });

    const input = page.locator('[data-testid="message-input"]');
    await input.fill('用代码整理标签页');
    await input.press('Enter');
    await expect(page.locator('[data-testid="confirm-dialog"]')).toBeVisible({ timeout: 15000 });
    await page.locator('[data-testid="confirm-button"]').click();
    await expect(page.locator('[data-testid="message-bubble"]').last()).toContainText(
      '超时已返回',
      {
        timeout: 20000,
      },
    );

    expect(capturedRequests.length).toBeGreaterThanOrEqual(2);
    const codeResult = parseCodeRunResult(capturedRequests[1]!);
    expect(codeResult.success).toBe(true);
    expect(codeResult.data?.ok).toBe(false);
    expect(codeResult.data?.error?.reason).toBe('timeout');
  });
});

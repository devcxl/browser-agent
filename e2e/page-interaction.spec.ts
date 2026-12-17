import {
  test as base,
  expect,
  chromium,
  type Page,
  type BrowserContext,
  type CDPSession,
} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractLatestToolResultTexts,
  sseTextResponse,
  sseToolCallsResponse,
} from './helpers/mock-llm';

const EXTENSION_PATH = path.resolve(import.meta.dirname, '../dist/chrome-mv3');
const SIDEPANEL_PATH = 'sidepanel.html';
const FIXTURE_DIR = path.resolve(import.meta.dirname, 'fixtures');
const FORM_HTML = fs.readFileSync(path.join(FIXTURE_DIR, 'page-interaction.html'), 'utf8');
const NEXT_HTML = fs.readFileSync(path.join(FIXTURE_DIR, 'page-next.html'), 'utf8');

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
  let builtinReady = false;
  for (let attempt = 0; attempt < 150 && !builtinReady; attempt += 1) {
    builtinReady = await page.evaluate(async () => {
      const result = await chrome.storage.local.get('builtin_skills_version');
      return (result as Record<string, unknown>).builtin_skills_version !== undefined;
    });
    if (!builtinReady) await page.waitForTimeout(100);
  }
  if (!builtinReady) throw new Error('等待内置技能注册超时');
  await page.evaluate(
    (seed) =>
      new Promise<void>((resolve) => {
        chrome.storage.local.set(seed, () => resolve());
      }),
    data,
  );
  await page.close();
}

async function routeFixtures(context: BrowserContext): Promise<void> {
  await context.route('https://page-tools.test/**', async (route) => {
    const url = route.request().url();
    const html = url.includes('/next') ? NEXT_HTML : FORM_HTML;
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
  });
}

async function openFixture(context: BrowserContext, pathname: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`https://page-tools.test${pathname}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  return page;
}

async function openSidepanel(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByTestId('message-input')).toBeVisible({ timeout: 15000 });
  return page;
}

async function selectFixturePageTarget(sidepanel: Page): Promise<void> {
  await sidepanel.getByTestId('page-target-choose').click();
  const option = sidepanel
    .locator('[data-testid^="page-target-option-"]')
    .filter({ hasText: '页面交互测试' })
    .first();
  await expect(option).toBeVisible({ timeout: 10000 });
  await option.click();
  await expect(sidepanel.getByTestId('page-target-label')).toContainText('页面交互测试', {
    timeout: 10000,
  });
}

interface CdpNode {
  nodeName: string;
  nodeId: number;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: CdpNode[];
  contentDocument?: CdpNode;
}

function cdpNodeAttributes(node: CdpNode): Record<string, string> {
  const attrs: Record<string, string> = {};
  const list = node.attributes ?? [];
  for (let i = 0; i < list.length; i += 2) attrs[list[i]!] = list[i + 1]!;
  return attrs;
}

function cdpHasClass(node: CdpNode, name: string): boolean {
  return (cdpNodeAttributes(node)['class'] ?? '').split(/\s+/).includes(name);
}

function findCdpNode(root: CdpNode, predicate: (node: CdpNode) => boolean): CdpNode | null {
  if (predicate(root)) return root;
  for (const child of root.children ?? []) {
    const hit = findCdpNode(child, predicate);
    if (hit) return hit;
  }
  for (const shadow of root.shadowRoots ?? []) {
    const hit = findCdpNode(shadow, predicate);
    if (hit) return hit;
  }
  if (root.contentDocument) {
    const hit = findCdpNode(root.contentDocument, predicate);
    if (hit) return hit;
  }
  return null;
}

/** 穿透 closed shadow root 点击悬浮球 */
async function clickFloatingBall(page: Page, cdp: CDPSession): Promise<void> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as {
    root: CdpNode;
  };
  const button = findCdpNode(
    root,
    (node) => node.nodeName === 'BUTTON' && cdpHasClass(node, 'float-btn'),
  );
  if (!button) throw new Error('未找到悬浮球按钮');
  const box = (await cdp.send('DOM.getBoxModel', { nodeId: button.nodeId })) as {
    model: { content: number[] };
  };
  const quad = box.model.content;
  const centerX = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4;
  const centerY = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4;
  await page.mouse.click(centerX, centerY);
}

async function waitForFloatingFrame(page: Page) {
  await expect
    .poll(() => page.frames().filter((frame) => frame.url().includes('/sidepanel.html')).length, {
      timeout: 15000,
    })
    .toBeGreaterThan(0);
  return page.frames().find((frame) => frame.url().includes('/sidepanel.html'))!;
}

interface SnapshotItemLite {
  ref: string;
  role: string;
  name: string;
  tag: string;
  inputType?: string;
}

interface MockBody {
  stream?: boolean;
  messages?: Array<{ role?: string; content?: unknown }>;
}

function lastUserText(body: MockBody): string {
  const messages = [...(body.messages ?? [])].reverse();
  for (const message of messages) {
    if (message.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content;
    if (Array.isArray(message.content)) {
      return (message.content as Array<{ text?: string }>).map((part) => part.text ?? '').join(' ');
    }
  }
  return '';
}

function snapshotItems(body: MockBody): SnapshotItemLite[] {
  const results = extractLatestToolResultTexts(body);
  for (let index = results.length - 1; index >= 0; index -= 1) {
    const text = results[index]!.text.trim();
    try {
      const parsed = JSON.parse(text) as {
        data?: { items?: unknown };
        items?: unknown;
      };
      const items = parsed?.data?.items ?? parsed?.items;
      if (Array.isArray(items)) return items as SnapshotItemLite[];
    } catch {
      // 非 JSON 结果或失败结果跳过
    }
  }
  return [];
}

function pickRef(
  items: SnapshotItemLite[],
  predicate: (item: SnapshotItemLite) => boolean,
  label: string,
): string {
  const item = items.find(predicate);
  if (!item) {
    const summary = items.map((i) => `${i.tag}:${i.role}:${i.name}`).join(',');
    throw new Error(`mock 未找到 ${label}；快照项：${summary}`);
  }
  return item.ref;
}

function classifierJson(): string {
  return JSON.stringify({
    id: 'mock-classifier',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: '["page"]' },
        finish_reason: 'stop',
      },
    ],
  });
}

type MockNext =
  | { text: string }
  | { toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> };

async function installDynamicMockLlm(
  context: BrowserContext,
  respond: (body: MockBody) => MockNext | Promise<MockNext>,
  capturedBodies: string[],
): Promise<void> {
  await context.route('**/v1/chat/completions', async (route) => {
    const raw = route.request().postData() ?? '';
    capturedBodies.push(raw);
    let body: MockBody;
    try {
      body = JSON.parse(raw) as MockBody;
    } catch {
      body = {};
    }
    if (body.stream !== true) {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        body: classifierJson(),
      });
      return;
    }
    const next = await respond(body);
    const sse =
      'toolCalls' in next ? sseToolCallsResponse(next.toolCalls) : sseTextResponse(next.text);
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      body: sse,
    });
  });
}

const YOLO_SETTINGS = {
  maxToolRounds: 30,
  contextWindowTokens: 128000,
  systemPrompt: '',
  yoloMode: true,
};

test.describe('页面交互工具端到端旅程', () => {
  test('填写/选择/按键/滚动、敏感字段硬拒绝与接管、高级交互降级提示', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixtures(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: YOLO_SETTINGS,
    });

    const fixture = await openFixture(extensionContext, '/form');
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixturePageTarget(sidepanel);

    const captured: string[] = [];
    const state = { step: 0 };
    let callSeq = 0;
    const call = (name: string, args: Record<string, unknown>) => ({
      id: `call_${callSeq++}`,
      name,
      args,
    });

    await installDynamicMockLlm(
      extensionContext,
      (body) => {
        const step = state.step++;
        if (step === 0) return { toolCalls: [call('page_snapshot', {})] };
        const items = snapshotItems(body);
        if (step === 1) {
          const ref = pickRef(items, (i) => i.tag === 'input' && i.name === '姓名', '姓名输入框');
          return {
            toolCalls: [call('page_type', { ref, text: '张三', mode: 'replace' })],
          };
        }
        if (step === 2) {
          const ref = pickRef(items, (i) => i.tag === 'select', '城市下拉框');
          return { toolCalls: [call('page_select', { ref, value: 'sh' })] };
        }
        if (step === 3) {
          const ref = pickRef(items, (i) => i.inputType === 'checkbox', '同意条款复选框');
          return { toolCalls: [call('page_select', { ref, checked: true })] };
        }
        if (step === 4) {
          const ref = pickRef(items, (i) => i.tag === 'button' && i.name === '提交', '提交按钮');
          return { toolCalls: [call('page_press_key', { ref, key: 'Enter' })] };
        }
        if (step === 5) {
          const ref = pickRef(
            items,
            (i) => i.tag === 'button' && i.name === '列表项',
            '列表项按钮',
          );
          return {
            toolCalls: [call('page_scroll', { ref, direction: 'down', amount: 120 })],
          };
        }
        if (step === 6) {
          const ref = pickRef(items, (i) => i.inputType === 'password', '密码输入框');
          return {
            toolCalls: [call('page_type', { ref, text: 'secret-password', mode: 'replace' })],
          };
        }
        if (step === 7) {
          return {
            toolCalls: [
              call('task_request_handover', {
                reason: 'other',
                instructions: '请在页面中手动填写密码后继续。',
              }),
            ],
          };
        }
        if (step === 8) {
          return { toolCalls: [call('page_click', { selector: '#complex' })] };
        }
        // 中间穿插成功调用重置连续失败熔断计数（阈值 3）
        if (step === 9) return { toolCalls: [call('page_snapshot', {})] };
        if (step === 10) {
          return { toolCalls: [call('page_click', { selector: '#confirm-btn' })] };
        }
        if (step === 11) return { toolCalls: [call('page_snapshot', {})] };
        if (step === 12) {
          return { toolCalls: [call('page_click', { selector: '#inner-frame' })] };
        }
        if (step === 13) return { toolCalls: [call('page_snapshot', {})] };
        if (step === 14) {
          return { toolCalls: [call('page_click', { selector: '#file-upload' })] };
        }
        return { text: '页面交互旅程完成' };
      },
      captured,
    );

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请完成页面表单交互测试');
    await input.press('Enter');

    // 敏感字段硬拒绝后转接管：接管卡出现，用户点击完成继续
    const handoverCard = sidepanel.getByTestId('handover-card');
    await expect(handoverCard).toBeVisible({ timeout: 25000 });
    await expect(handoverCard.getByTestId('handover-instructions')).toContainText('手动填写密码');
    await handoverCard.getByTestId('handover-complete').click();

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('页面交互旅程完成', {
      timeout: 30000,
    });

    // 真实页面状态：受控 setter + input/change + 按键/滚动
    await expect(fixture.locator('#name')).toHaveValue('张三');
    await expect(fixture.locator('#city')).toHaveValue('sh');
    await expect(fixture.locator('#agree')).toBeChecked();
    await expect(fixture.locator('#password')).toHaveValue('');
    await expect(fixture.locator('#events')).toContainText('name:张三');
    await expect(fixture.locator('#events')).toContainText('city:sh');
    await expect(fixture.locator('#events')).toContainText('agree:true');
    await expect(fixture.locator('#events')).toContainText('key:Enter');
    await expect
      .poll(async () => fixture.locator('#list').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);

    const joined = captured.join('\n');
    expect(joined).toContain('sensitive-field');
    expect(joined).toContain('unsupported-interaction');
    expect(joined).toContain('native-dialog-required');
    expect(joined).toContain('iframe-unsupported');
    expect(joined).toContain('file-upload-requires-handover');
    // 边界拦截成功时不应实际触发内联 confirm / 点击处理器
    await expect(fixture.locator('#events')).not.toContainText('confirm-clicked');
  });

  test('页面导航等待完成、旧 ref 失效与 page_history 返回/刷新', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixtures(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: YOLO_SETTINGS,
    });

    const fixture = await openFixture(extensionContext, '/form');
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixturePageTarget(sidepanel);

    const captured: string[] = [];
    const state = { step: 0 };
    let callSeq = 0;
    let oldNameRef = '';
    let oldRefResultText = '';
    const call = (name: string, args: Record<string, unknown>) => ({
      id: `nav_${callSeq++}`,
      name,
      args,
    });

    await installDynamicMockLlm(
      extensionContext,
      (body) => {
        const step = state.step++;
        const items = snapshotItems(body);
        if (step === 0) return { toolCalls: [call('page_snapshot', {})] };
        if (step === 1) {
          oldNameRef = pickRef(items, (i) => i.tag === 'input' && i.name === '姓名', '姓名输入框');
          return {
            toolCalls: [
              call('page_navigate', { url: 'https://page-tools.test/next', timeoutMs: 8000 }),
            ],
          };
        }
        if (step === 2) {
          return {
            toolCalls: [
              call('page_type', { ref: oldNameRef, text: '旧ref不可用', mode: 'replace' }),
            ],
          };
        }
        if (step === 3) {
          oldRefResultText = extractLatestToolResultTexts(body).at(-1)?.text ?? '';
          return { toolCalls: [call('page_snapshot', {})] };
        }
        if (step === 4) {
          const ref = pickRef(
            items,
            (i) => i.tag === 'input' && i.name === '下一步姓名',
            '下一步姓名输入框',
          );
          return { toolCalls: [call('page_type', { ref, text: '李四', mode: 'replace' })] };
        }
        if (step === 5) {
          return { toolCalls: [call('page_history', { action: 'back', timeoutMs: 8000 })] };
        }
        if (step === 6) {
          return { toolCalls: [call('page_history', { action: 'reload', timeoutMs: 8000 })] };
        }
        return { text: '导航旅程完成' };
      },
      captured,
    );

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请导航到下一页并返回');
    await input.press('Enter');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('导航旅程完成', {
      timeout: 35000,
    });
    await expect.poll(() => fixture.url()).toBe('https://page-tools.test/form');
    expect(oldNameRef).not.toBe('');

    const joined = captured.join('\n');
    expect(joined).toContain('page_navigate');
    expect(joined).toContain('page_history');
    // 旧 ref 在导航后被拒绝并要求重新快照
    expect(oldRefResultText).toMatch(/旧页面快照 ref 已失效|快照已失效|重新.*page_snapshot/);
  });

  test('批准计划后提交类按键 Enter 仍需逐次确认并展示 preflight', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixtures(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: {
        version: 1,
        sites: { 'page-tools.test': { read: 'allow', act: 'allow', updatedAt: Date.now() } },
      },
    });

    const fixture = await openFixture(extensionContext, '/form');
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixturePageTarget(sidepanel);

    const captured: string[] = [];
    const perUserCount = new Map<string, number>();
    let callSeq = 0;
    const call = (name: string, args: Record<string, unknown>) => ({
      id: `plan_${callSeq++}`,
      name,
      args,
    });

    await installDynamicMockLlm(
      extensionContext,
      (body) => {
        const user = lastUserText(body);
        const count = perUserCount.get(user) ?? 0;
        perUserCount.set(user, count + 1);

        if (user.includes('先提交计划')) {
          if (count === 0) {
            return {
              toolCalls: [
                call('task_propose_plan', {
                  goal: '在页面提交按钮上发送 Enter 按键',
                  sites: ['page-tools.test'],
                  allowedTools: ['page_press_key'],
                  steps: [
                    {
                      description: '向提交按钮发送 Enter',
                      tool: 'page_press_key',
                      sideEffect: 'write',
                    },
                  ],
                  expectedChanges: ['提交按钮收到 Enter 键盘事件'],
                }),
              ],
            };
          }
          return { text: '计划已提交，请批准后继续。' };
        }
        if (user.includes('执行提交')) {
          if (count === 0) return { toolCalls: [call('page_snapshot', {})] };
          if (count === 1) {
            const items = snapshotItems(body);
            const ref = pickRef(items, (i) => i.tag === 'button' && i.name === '提交', '提交按钮');
            return { toolCalls: [call('page_press_key', { ref, key: 'Enter' })] };
          }
          return { text: '提交按键已发送' };
        }
        return { text: '完成' };
      },
      captured,
    );

    const input = sidepanel.getByTestId('message-input');
    await input.fill('先提交计划');
    await input.press('Enter');
    await expect(sidepanel.getByTestId('plan-card')).toBeVisible({ timeout: 20000 });
    await expect(sidepanel.getByTestId('plan-approve')).toBeVisible();
    await sidepanel.getByTestId('plan-approve').click();
    await expect(sidepanel.getByTestId('plan-status')).toContainText('已批准');

    await input.fill('执行提交');
    await input.press('Enter');

    const dialog = sidepanel.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible({ timeout: 20000 });
    await expect(dialog).toContainText('page_press_key');
    await expect(dialog.getByTestId('affected-item').first()).toContainText('key Enter');
    await dialog.getByTestId('confirm-button').click();

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('提交按键已发送', {
      timeout: 25000,
    });
    await expect(fixture.locator('#events')).toContainText('key:Enter');
    expect(captured.length).toBeGreaterThan(0);
  });

  test('浮窗单页选择器与页面交互工具联合验证', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixtures(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: YOLO_SETTINGS,
      floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
    });

    const fixture = await openFixture(extensionContext, '/form');
    await expect(fixture.locator('#ba-floating-host')).toHaveCount(1, { timeout: 15000 });
    const cdp = await extensionContext.newCDPSession(fixture);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await clickFloatingBall(fixture, cdp);
    const floatingFrame = await waitForFloatingFrame(fixture);
    await expect(floatingFrame.getByTestId('message-input')).toBeVisible({ timeout: 15000 });

    // 在浮窗单页选择器中显式选择当前网页作为操作目标
    const trigger = floatingFrame.getByTestId('page-target-trigger');
    await expect(trigger).toHaveText('操作目标 · 未选择');
    await trigger.click();
    await expect(floatingFrame.getByTestId('page-target-sheet')).toBeVisible();
    await expect(floatingFrame.getByTestId('page-target-current-card')).toContainText(
      '页面交互测试',
    );
    await floatingFrame.getByTestId('page-target-use-current').click();
    await expect(floatingFrame.getByTestId('page-target-sheet')).toHaveCount(0);
    await expect(trigger).toHaveText('操作目标 · 页面交互测试');
    await expect(trigger).toHaveAttribute('data-state', 'valid');

    // 页面交互工具按显式目标工作：#483 的 page_snapshot → page_type 联合验证
    const captured: string[] = [];
    const state = { step: 0 };
    let callSeq = 0;
    const call = (name: string, args: Record<string, unknown>) => ({
      id: `joint_${callSeq++}`,
      name,
      args,
    });
    await installDynamicMockLlm(
      extensionContext,
      (body) => {
        const step = state.step++;
        if (step === 0) return { toolCalls: [call('page_snapshot', {})] };
        const items = snapshotItems(body);
        if (step === 1) {
          const ref = pickRef(
            items,
            (i) => i.tag === 'input' && i.name === '姓名',
            '姓名输入框',
          );
          return {
            toolCalls: [call('page_type', { ref, text: '联合验证', mode: 'replace' })],
          };
        }
        return { text: '联合验证完成' };
      },
      captured,
    );

    const input = floatingFrame.getByTestId('message-input');
    await input.fill('请填写页面上的姓名');
    await input.press('Enter');

    await expect(floatingFrame.getByTestId('message-bubble').last()).toContainText(
      '联合验证完成',
      { timeout: 30000 },
    );
    await expect(fixture.locator('#name')).toHaveValue('联合验证');
    await expect(fixture.locator('#events')).toContainText('name:联合验证');
    await expect(trigger).toHaveText('操作目标 · 页面交互测试');
    const joined = captured.join('\n');
    expect(joined).toContain('page_snapshot');
    expect(joined).toContain('page_type');
  });
});

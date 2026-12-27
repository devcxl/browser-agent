/**
 * 扩展 E2E 共享夹具与辅助函数。
 *
 * 统一扩展上下文启动、chrome.storage seed、侧边栏打开与动态 mock LLM，
 * 供新增 spec 与拆分后的浮动控件 spec 复用，避免每个文件重复同一套模板。
 */

import {
  test as base,
  expect,
  chromium,
  type BrowserContext,
  type Page,
  type Route,
} from '@playwright/test';
import path from 'node:path';
import { extractLatestToolResultTexts, sseTextResponse, sseToolCallsResponse } from './mock-llm';

export const EXTENSION_PATH = path.resolve(import.meta.dirname, '../../dist/chrome-mv3');
export const SIDEPANEL_PATH = 'sidepanel.html';

/** 本地 Provider：不触发远程敏感数据外发授权，适合页面工具与策略类用例 */
export const MOCK_PROVIDER_LOCAL = {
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

/** 远程 Provider：敏感工具结果会触发数据外发授权弹窗 */
export const MOCK_PROVIDER_REMOTE = {
  ...MOCK_PROVIDER_LOCAL,
  id: 'mock-remote-provider',
  name: 'Mock Remote Provider',
  isLocal: false,
};

export type ExtensionFixtures = {
  extensionContext: BrowserContext;
  extensionId: string;
};

export const test = base.extend<ExtensionFixtures>({
  extensionContext: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        // 扩展 UI 文案跟随浏览器 UI 语言（标准 _locales）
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

/** 在扩展页写入 chrome.storage；等待内置技能注册完成，避免 seed 被启动流程覆盖。 */
export async function seedStorage(
  context: BrowserContext,
  extensionId: string,
  data: Record<string, unknown>,
  options: { waitBuiltin?: boolean } = {},
): Promise<void> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');
    if (options.waitBuiltin !== false) {
      let builtinReady = false;
      for (let attempt = 0; attempt < 150 && !builtinReady; attempt += 1) {
        builtinReady = await page.evaluate(async () => {
          const result = await chrome.storage.local.get('builtin_skills_version');
          return (result as Record<string, unknown>).builtin_skills_version !== undefined;
        });
        if (!builtinReady) await page.waitForTimeout(100);
      }
      if (!builtinReady) throw new Error('等待内置技能注册超时');
    }
    await page.evaluate(
      (seed) =>
        new Promise<void>((resolve) => {
          chrome.storage.local.set(seed, () => resolve());
        }),
      data,
    );
  } finally {
    await page.close();
  }
}

export async function readStorage(
  context: BrowserContext,
  extensionId: string,
  keys: string[] | string,
): Promise<Record<string, unknown>> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
    await page.waitForLoadState('domcontentloaded');
    return await page.evaluate(
      (requested) =>
        new Promise<Record<string, unknown>>((resolve) => {
          chrome.storage.local.get(requested, (result) => resolve(result));
        }),
      keys,
    );
  } finally {
    await page.close();
  }
}

export async function openSidepanel(
  context: BrowserContext,
  extensionId: string,
  options: { waitInput?: boolean } = {},
): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${SIDEPANEL_PATH}`);
  await page.waitForLoadState('domcontentloaded');
  if (options.waitInput !== false) {
    await expect(page.getByTestId('message-input')).toBeVisible({ timeout: 15000 });
  }
  return page;
}

export interface MockBody {
  stream?: boolean;
  messages?: Array<{ role?: string; content?: unknown }>;
}

export type MockNext =
  | { text: string }
  | { toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> };

export function lastUserText(body: MockBody): string {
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

/** 计划批准后的自动续跑请求没有新 user 消息，用续跑系统提示识别。 */
export function hasPlanContinuationPrompt(body: MockBody): boolean {
  return (body.messages ?? []).some((message) => {
    if (message.role !== 'system') return false;
    const text =
      typeof message.content === 'string'
        ? message.content
        : Array.isArray(message.content)
          ? (message.content as Array<{ text?: string }>).map((part) => part.text ?? '').join(' ')
          : '';
    return text.includes('计划已批准，继续执行');
  });
}

export interface SnapshotItemLite {
  ref: string;
  role: string;
  name: string;
  tag: string;
  inputType?: string;
}

export interface SnapshotPayload {
  full?: boolean;
  items?: SnapshotItemLite[];
  removed?: string[];
  snapshot?: SnapshotPayload;
}

export function snapshotItems(body: MockBody): SnapshotItemLite[] {
  const results = extractLatestToolResultTexts(body);
  let items = new Map<string, SnapshotItemLite>();
  for (const result of results) {
    const text = result.text.trim();
    try {
      const parsed = JSON.parse(text) as {
        data?: SnapshotPayload & { items?: unknown };
        items?: unknown;
        full?: boolean;
        removed?: unknown;
      };
      const outer = parsed?.data ?? parsed;
      const payload: SnapshotPayload | undefined =
        outer && typeof outer === 'object'
          ? outer.snapshot && typeof outer.snapshot === 'object'
            ? outer.snapshot
            : (outer as SnapshotPayload)
          : undefined;
      if (!payload || !Array.isArray(payload.items)) continue;
      if (payload.full === false) {
        for (const ref of payload.removed ?? []) items.delete(ref);
        for (const item of payload.items) items.set(item.ref, item);
      } else {
        items = new Map(payload.items.map((item) => [item.ref, item]));
      }
    } catch {
      // 非 JSON 结果或失败结果跳过
    }
  }
  return [...items.values()];
}

export function pickRef(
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

export function classifierJson(categories = ['page']): string {
  return JSON.stringify({
    id: 'mock-classifier',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: JSON.stringify(categories) },
        finish_reason: 'stop',
      },
    ],
  });
}

export interface MockRequestTracker {
  bodies: string[];
  parsed: MockBody[];
}

/** 动态 mock LLM：非流式请求返回工具分类 JSON，流式请求交给 respond 生成 SSE。 */
export async function installDynamicMockLlm(
  context: BrowserContext,
  respond: (body: MockBody) => MockNext | Promise<MockNext>,
  tracker: MockRequestTracker = { bodies: [], parsed: [] },
): Promise<MockRequestTracker> {
  await context.route('**/v1/chat/completions', async (route: Route) => {
    const raw = route.request().postData() ?? '';
    tracker.bodies.push(raw);
    let body: MockBody;
    try {
      body = JSON.parse(raw) as MockBody;
    } catch {
      body = {};
    }
    tracker.parsed.push(body);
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
  return tracker;
}

/** 供响应器复用的模型请求正文解析（非流式标题生成请求也计入 tracker） */
export function isTitleRequest(raw: string): boolean {
  return raw.includes('生成一个准确、简洁的会话标题');
}

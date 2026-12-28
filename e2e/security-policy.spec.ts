/**
 * 安全 / 站点策略 / 审批 / 数据外发授权组合 E2E。
 *
 * 基于真实构建产物与 mock SSE，验证 Guardrail 与站点策略在浏览器运行时的
 * 实际拦截效果：被拒绝的操作不产生页面副作用，授权弹窗与策略持久化符合预期。
 *
 * 前置条件：npm run build:chrome
 */

import { expect, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  MOCK_PROVIDER_LOCAL,
  MOCK_PROVIDER_REMOTE,
  hasPlanContinuationPrompt,
  installDynamicMockLlm,
  lastUserText,
  openSidepanel,
  pickRef,
  seedStorage,
  snapshotItems,
  test,
  type MockBody,
} from './helpers/extension';

const FIXTURE_HTML = fs.readFileSync(
  path.resolve(import.meta.dirname, 'fixtures/page-interaction.html'),
  'utf8',
);

const SITE = 'page-tools.test';
const FIXTURE_URL = 'https://page-tools.test/form';

async function routeFixture(context: BrowserContext): Promise<void> {
  await context.route('https://page-tools.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE_HTML }),
  );
}

async function openFixture(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(FIXTURE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  return page;
}

async function selectFixtureTarget(sidepanel: Page): Promise<void> {
  await sidepanel.getByTestId('page-target-trigger').click();
  const option = sidepanel
    .locator('[data-testid^="page-target-option-"]')
    .filter({ hasText: '页面交互测试' })
    .first();
  await expect(option).toBeVisible({ timeout: 10000 });
  await option.click();
  await expect(sidepanel.getByTestId('page-target-trigger-label')).toContainText('页面交互测试', {
    timeout: 10000,
  });
}

function sitePolicyEntry(read: 'allow' | 'ask' | 'block', act: 'allow' | 'ask' | 'block') {
  return { version: 1, sites: { [SITE]: { read, act, updatedAt: Date.now() } } };
}

const SNAPSHOT_ITEMS_MARKER = '\\"items\\":[';
const SNAPSHOT_REF_MARKER = '\\"ref\\":\\"s';

function streamBodies(bodies: string[]): string[] {
  return bodies.filter((raw) => {
    try {
      return (JSON.parse(raw) as { stream?: boolean }).stream === true;
    } catch {
      return false;
    }
  });
}

test.describe('安全与策略组合 E2E', () => {
  test('只读模式优先于 YOLO：变更工具不暴露且不产生副作用', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: {
        theme: 'system',
        sidebarExpanded: true,
        reasoningAutoExpand: false,
        readOnlyMode: true,
      },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: true,
      },
      sitePolicy: sitePolicyEntry('allow', 'allow'),
    });

    const fixture = await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);
    await expect(sidepanel.getByTestId('mode-status-read-only')).toHaveText('只读模式');

    let callSeq = 0;
    let step = 0;
    const tracker = await installDynamicMockLlm(extensionContext, (body: MockBody) => {
      const current = step++;
      if (current === 0)
        return { toolCalls: [{ id: `ro_${callSeq++}`, name: 'page_snapshot', args: {} }] };
      if (current === 1) {
        const ref = pickRef(
          snapshotItems(body),
          (item) => item.tag === 'input' && item.name === '姓名',
          '姓名输入框',
        );
        return {
          toolCalls: [
            {
              id: `ro_${callSeq++}`,
              name: 'page_type',
              args: { ref, text: '只读禁止写入', mode: 'replace' },
            },
          ],
        };
      }
      return { text: '只读验证完成' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请尝试填写姓名');
    await input.press('Enter');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('只读验证完成', {
      timeout: 20000,
    });
    await expect(fixture.locator('#name')).toHaveValue('');
    await expect(fixture.locator('#events')).not.toContainText('name:只读禁止写入');
    await expect(sidepanel.getByTestId('confirm-dialog')).toHaveCount(0);

    // 只读模式优先于 YOLO：变更工具不会出现在暴露给模型的工具集里
    const streamed = streamBodies(tracker.bodies);
    expect(streamed.length).toBeGreaterThanOrEqual(2);
    expect(streamed[0]).toContain('## 只读模式');
    const firstRequest = JSON.parse(streamed[0]!) as {
      tools?: Array<{ function?: { name?: string } }>;
    };
    const toolNames = (firstRequest.tools ?? []).map((tool) => tool.function?.name);
    expect(toolNames).toContain('page_snapshot');
    expect(toolNames).not.toContain('page_type');
  });

  test('站点策略 ask：用户选择阻止站点后不读取页面且策略持久化为 block', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: sitePolicyEntry('ask', 'allow'),
    });

    const fixture = await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);

    let step = 0;
    const tracker = await installDynamicMockLlm(extensionContext, () => {
      if (step++ === 0) {
        return { toolCalls: [{ id: 'site_block_1', name: 'page_snapshot', args: {} }] };
      }
      return { text: '站点已被阻止' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请读取页面快照');
    await input.press('Enter');

    const dialog = sidepanel.getByTestId('confirm-dialog');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    await expect(dialog.getByTestId('confirm-site')).toBeVisible();
    await expect(dialog.getByTestId('confirm-site-key')).toHaveText(SITE);
    await expect(dialog.getByTestId('confirm-site')).toContainText('读取');
    await dialog.getByTestId('site-block').click();
    await expect(dialog).toBeHidden({ timeout: 10000 });

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('站点已被阻止', {
      timeout: 20000,
    });
    expect(tracker.bodies.join('\n')).toContain(`站点 ${SITE} 已被用户阻止`);
    const second = streamBodies(tracker.bodies)[1] ?? '';
    expect(second).not.toContain(SNAPSHOT_ITEMS_MARKER);
    expect(second).not.toContain(SNAPSHOT_REF_MARKER);

    const stored = await readSitePolicy(sidepanel);
    expect(stored.sites[SITE]).toMatchObject({ read: 'block', act: 'allow' });
    await expect(fixture.locator('#name')).toHaveValue('');
  });

  test('站点策略 block：直接拒绝不弹确认，也不外发页面内容', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: sitePolicyEntry('block', 'block'),
    });

    await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);

    let step = 0;
    const tracker = await installDynamicMockLlm(extensionContext, () => {
      if (step++ === 0) {
        return { toolCalls: [{ id: 'site_blocked_1', name: 'page_snapshot', args: {} }] };
      }
      return { text: '策略已阻止读取' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请读取页面快照');
    await input.press('Enter');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('策略已阻止读取', {
      timeout: 20000,
    });
    await expect(sidepanel.getByTestId('confirm-dialog')).toHaveCount(0);
    expect(tracker.bodies.join('\n')).toContain(`站点 ${SITE} 已被站点策略阻止`);
    const second = streamBodies(tracker.bodies)[1] ?? '';
    expect(second).not.toContain(SNAPSHOT_ITEMS_MARKER);
    expect(second).not.toContain(SNAPSHOT_REF_MARKER);
  });

  test('YOLO 模式跳过站点 block 与计划门槛，变更操作直接执行且不弹确认', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: true,
      },
      sitePolicy: sitePolicyEntry('block', 'block'),
    });

    const fixture = await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);
    await expect(sidepanel.getByTestId('mode-status-yolo')).toHaveText('YOLO 模式');

    let callSeq = 0;
    let step = 0;
    await installDynamicMockLlm(extensionContext, (body) => {
      const current = step++;
      if (current === 0) {
        return { toolCalls: [{ id: `yolo_${callSeq++}`, name: 'page_snapshot', args: {} }] };
      }
      if (current === 1) {
        const ref = pickRef(
          snapshotItems(body),
          (item) => item.tag === 'input' && item.name === '姓名',
          '姓名输入框',
        );
        return {
          toolCalls: [
            {
              id: `yolo_${callSeq++}`,
              name: 'page_type',
              args: { ref, text: 'YOLO写入', mode: 'replace' },
            },
          ],
        };
      }
      return { text: 'YOLO 完成' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请填写姓名');
    await input.press('Enter');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('YOLO 完成', {
      timeout: 20000,
    });
    await expect(fixture.locator('#name')).toHaveValue('YOLO写入');
    await expect(fixture.locator('#events')).toContainText('name:YOLO写入');
    await expect(sidepanel.getByTestId('confirm-dialog')).toHaveCount(0);
  });

  test('已批准计划不覆盖站点策略 block：续跑写操作仍被拒绝', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: sitePolicyEntry('allow', 'block'),
    });

    const fixture = await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);

    const perUserCount = new Map<string, number>();
    let continuationCalls = 0;
    let callSeq = 0;
    const call = (name: string, args: Record<string, unknown>) => ({
      id: `plan_block_${callSeq++}`,
      name,
      args,
    });
    const tracker = await installDynamicMockLlm(extensionContext, (body) => {
      if (hasPlanContinuationPrompt(body)) {
        const current = continuationCalls++;
        if (current === 0) return { toolCalls: [call('page_snapshot', {})] };
        if (current === 1) {
          const ref = pickRef(
            snapshotItems(body),
            (item) => item.tag === 'input' && item.name === '姓名',
            '姓名输入框',
          );
          return { toolCalls: [call('page_type', { ref, text: '计划写入', mode: 'replace' })] };
        }
        return { text: '计划续跑完成' };
      }
      const user = lastUserText(body);
      const count = perUserCount.get(user) ?? 0;
      perUserCount.set(user, count + 1);
      if (count === 0) {
        return {
          toolCalls: [
            call('task_propose_plan', {
              goal: '向页面姓名输入框写入文本',
              sites: [SITE],
              allowedTools: ['page_type'],
              steps: [
                {
                  description: '填写姓名输入框',
                  tool: 'page_type',
                  sideEffect: 'write',
                },
              ],
              expectedChanges: ['姓名输入框写入计划写入'],
            }),
          ],
        };
      }
      return { text: '计划已提交，请批准后继续。' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('先提交计划');
    await input.press('Enter');
    await expect(sidepanel.getByTestId('plan-card')).toBeVisible({ timeout: 20000 });
    await sidepanel.getByTestId('plan-approve').click();
    await expect(sidepanel.getByTestId('plan-status')).toContainText('已批准');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('计划续跑完成', {
      timeout: 25000,
    });
    await expect(fixture.locator('#name')).toHaveValue('');
    await expect(sidepanel.getByTestId('confirm-dialog')).toHaveCount(0);
    expect(tracker.bodies.join('\n')).toContain(`站点 ${SITE} 已被站点策略阻止`);
  });

  test('数据外发授权：拒绝后敏感页面内容不发送给远程 Provider', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_REMOTE],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: sitePolicyEntry('allow', 'allow'),
    });

    const fixture = await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);

    let step = 0;
    const tracker = await installDynamicMockLlm(extensionContext, () => {
      if (step++ === 0) {
        return { toolCalls: [{ id: 'grant_deny_1', name: 'page_snapshot', args: {} }] };
      }
      return { text: '已取消外发' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请读取页面快照');
    await input.press('Enter');

    const dialog = sidepanel.getByTestId('data-grant-dialog');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    await expect(dialog.getByTestId('data-grant-preview')).toContainText('页面正文');
    await expect(dialog.getByTestId('data-grant-preview')).toContainText('page_snapshot');
    await dialog.getByTestId('data-grant-cancel').click();
    await expect(dialog).toBeHidden({ timeout: 10000 });

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('已取消外发', {
      timeout: 20000,
    });
    const second = streamBodies(tracker.bodies)[1] ?? '';
    expect(second).toContain('敏感数据需会话授权才能发送给远程 Provider');
    expect(second).not.toContain(SNAPSHOT_ITEMS_MARKER);
    expect(second).not.toContain(SNAPSHOT_REF_MARKER);
    await expect(fixture.locator('#name')).toHaveValue('');
  });

  test('数据外发授权：本会话授权后外发成功且后续请求不再重复弹窗', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixture(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_REMOTE],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: sitePolicyEntry('allow', 'allow'),
    });

    await openFixture(extensionContext);
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectFixtureTarget(sidepanel);

    let step = 0;
    const tracker = await installDynamicMockLlm(extensionContext, (body) => {
      const current = step++;
      if (current === 0) {
        return { toolCalls: [{ id: 'grant_session_1', name: 'page_snapshot', args: {} }] };
      }
      if (current === 1) return { text: '外发已授权' };
      if (current === 2) {
        // 第二轮用户消息会再次携带上一轮敏感工具结果；若授权未持久化会再次弹窗
        expect(lastUserText(body)).toContain('继续');
        return { text: '继续完成' };
      }
      return { text: '继续完成' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请读取页面快照');
    await input.press('Enter');

    const dialog = sidepanel.getByTestId('data-grant-dialog');
    await expect(dialog).toBeVisible({ timeout: 15000 });
    await dialog.getByTestId('data-grant-session').click();
    await expect(dialog).toBeHidden({ timeout: 10000 });

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('外发已授权', {
      timeout: 20000,
    });
    const second = streamBodies(tracker.bodies)[1] ?? '';
    expect(second).toContain(SNAPSHOT_ITEMS_MARKER);
    expect(second).toContain('姓名');

    await input.fill('继续');
    await input.press('Enter');
    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('继续完成', {
      timeout: 20000,
    });
    await expect(sidepanel.getByTestId('data-grant-dialog')).toHaveCount(0);
  });
});

async function readSitePolicy(page: Page): Promise<{
  sites: Record<string, { read: string; act: string }>;
}> {
  return page.evaluate(async () => {
    const result = await chrome.storage.local.get('sitePolicy');
    return (
      (result.sitePolicy as { sites: Record<string, { read: string; act: string }> }) ?? {
        sites: {},
      }
    );
  });
}

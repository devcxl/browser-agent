/**
 * 多标签目标绑定与跨站只读续跑 E2E。
 *
 * 覆盖：显式选中的非活动标签作为页面工具唯一操作目标；
 * 预期跨站导航后仅允许只读步骤续跑，后续写操作被 Guardrail 拒绝且不产生副作用。
 *
 * 前置条件：npm run build:chrome
 */

import { expect, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  MOCK_PROVIDER_LOCAL,
  installDynamicMockLlm,
  openSidepanel,
  pickRef,
  seedStorage,
  snapshotItems,
  test,
} from './helpers/extension';

const FIXTURE_DIR = path.resolve(import.meta.dirname, 'fixtures');
const FORM_HTML = fs.readFileSync(path.join(FIXTURE_DIR, 'page-interaction.html'), 'utf8');
const NEXT_HTML = fs.readFileSync(path.join(FIXTURE_DIR, 'page-next.html'), 'utf8');

const SITE_A = 'page-tools.test';
const SITE_B = 'other-tools.test';

async function routeFixtures(context: BrowserContext): Promise<void> {
  await context.route('https://page-tools.test/**', (route) => {
    const html = route.request().url().includes('/next') ? NEXT_HTML : FORM_HTML;
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
  });
  await context.route('https://other-tools.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: NEXT_HTML }),
  );
}

async function openFixture(context: BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('load');
  return page;
}

async function selectTargetByTitle(sidepanel: Page, title: string): Promise<void> {
  await sidepanel.getByTestId('page-target-trigger').click();
  const option = sidepanel
    .locator('[data-testid^="page-target-option-"]')
    .filter({ hasText: title })
    .first();
  await expect(option).toBeVisible({ timeout: 10000 });
  await option.click();
  await expect(sidepanel.getByTestId('page-target-trigger-label')).toContainText(title, {
    timeout: 10000,
  });
}

test.describe('多标签目标绑定与跨站续跑 E2E', () => {
  test('显式选中的非活动标签作为唯一操作目标，不影响其他标签', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixtures(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: true,
      },
    });

    const formPage = await openFixture(extensionContext, 'https://page-tools.test/form');
    const nextPage = await openFixture(extensionContext, 'https://page-tools.test/next');
    await formPage.bringToFront();
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectTargetByTitle(sidepanel, '导航完成页');

    let callSeq = 0;
    let step = 0;
    await installDynamicMockLlm(extensionContext, (body) => {
      const current = step++;
      if (current === 0) {
        return { toolCalls: [{ id: `multi_${callSeq++}`, name: 'page_snapshot', args: {} }] };
      }
      if (current === 1) {
        const ref = pickRef(
          snapshotItems(body),
          (item) => item.tag === 'input' && item.name === '下一步姓名',
          '下一步姓名输入框',
        );
        return {
          toolCalls: [
            {
              id: `multi_${callSeq++}`,
              name: 'page_type',
              args: { ref, text: '多标签目标写入', mode: 'replace' },
            },
          ],
        };
      }
      return { text: '多标签目标完成' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请填写选中的标签页');
    await input.press('Enter');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('多标签目标完成', {
      timeout: 25000,
    });
    await expect(nextPage.locator('#next-name')).toHaveValue('多标签目标写入');
    await expect(nextPage.locator('#next-events')).toContainText('next-name:多标签目标写入');
    await expect(formPage.locator('#name')).toHaveValue('');
    await expect(formPage.locator('#events')).not.toContainText('多标签目标写入');
  });

  test('跨站预期导航后只读续跑：允许只读快照，拒绝后续写工具且不产生副作用', async ({
    extensionContext,
    extensionId,
  }) => {
    await routeFixtures(extensionContext);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      agentSettings: {
        maxToolRounds: 20,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: false,
      },
      sitePolicy: {
        version: 1,
        sites: {
          [SITE_A]: { read: 'allow', act: 'allow', updatedAt: Date.now() },
          [SITE_B]: { read: 'allow', act: 'allow', updatedAt: Date.now() },
        },
      },
    });

    const fixture = await openFixture(extensionContext, 'https://page-tools.test/form');
    const sidepanel = await openSidepanel(extensionContext, extensionId);
    await selectTargetByTitle(sidepanel, '页面交互测试');

    let callSeq = 0;
    let step = 0;
    const tracker = await installDynamicMockLlm(extensionContext, (body) => {
      const current = step++;
      if (current === 0) {
        return { toolCalls: [{ id: `cross_${callSeq++}`, name: 'page_snapshot', args: {} }] };
      }
      if (current === 1) {
        return {
          toolCalls: [
            {
              id: `cross_${callSeq++}`,
              name: 'page_navigate',
              args: { url: 'https://other-tools.test/next', timeoutMs: 8000 },
            },
          ],
        };
      }
      if (current === 2) {
        return { toolCalls: [{ id: `cross_${callSeq++}`, name: 'page_snapshot', args: {} }] };
      }
      if (current === 3) {
        const ref = pickRef(
          snapshotItems(body),
          (item) => item.tag === 'input' && item.name === '下一步姓名',
          '下一步姓名输入框',
        );
        return {
          toolCalls: [
            {
              id: `cross_${callSeq++}`,
              name: 'page_type',
              args: { ref, text: '跨站写入', mode: 'replace' },
            },
          ],
        };
      }
      return { text: '跨站只读续跑完成' };
    });

    const input = sidepanel.getByTestId('message-input');
    await input.fill('请导航到下一页并读取');
    await input.press('Enter');

    await expect(sidepanel.getByTestId('message-bubble').last()).toContainText('跨站只读续跑完成', {
      timeout: 35000,
    });
    await expect
      .poll(() => fixture.url(), { timeout: 10000 })
      .toBe('https://other-tools.test/next');
    await expect(fixture.locator('#next-name')).toHaveValue('');
    await expect(fixture.locator('#next-events')).not.toContainText('next-name:跨站写入');
    const joined = tracker.bodies.join('\n');
    expect(joined).toContain('page_navigate');
    expect(joined).toContain('page_snapshot');
    // 跨站续跑后的新页面快照已返回给模型，但后续请求只暴露只读工具
    expect(joined).toContain('下一步姓名');
    const streamed = tracker.bodies
      .filter((raw) => {
        try {
          return (JSON.parse(raw) as { stream?: boolean }).stream === true;
        } catch {
          return false;
        }
      })
      .map(
        (raw) =>
          JSON.parse(raw) as {
            tools?: Array<{ function?: { name?: string } }>;
          },
      );
    const toolNamesByRequest = streamed.map((request) =>
      (request.tools ?? []).map((tool) => tool.function?.name ?? ''),
    );
    expect(toolNamesByRequest[0]).toContain('page_type');
    expect(
      toolNamesByRequest.some(
        (names) =>
          names.includes('page_snapshot') &&
          !names.includes('page_type') &&
          !names.includes('page_navigate'),
      ),
    ).toBe(true);
  });
});

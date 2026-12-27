/**
 * 扩展生命周期与存储恢复 E2E。
 *
 * 覆盖：配置（chrome.storage）与 IndexedDB 会话在扩展页关闭/重载后恢复，
 * 以及 Service Worker 终止/重启后会话仍可继续对话。
 *
 * 前置条件：npm run build:chrome
 */

import { expect } from '@playwright/test';
import { MOCK_PROVIDER_LOCAL, openSidepanel, seedStorage, test } from './helpers/extension';
import { RESTORE_TITLE, mockWidgetChat } from './helpers/floating-widget';

test.describe('扩展生命周期与存储恢复 E2E', () => {
  test('关闭并重载扩展页后配置与 IndexedDB 会话恢复', async ({ extensionContext, extensionId }) => {
    test.setTimeout(90000);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: {
        theme: 'system',
        sidebarExpanded: true,
        reasoningAutoExpand: false,
        readOnlyMode: false,
      },
      skills: [],
    });

    const page = await openSidepanel(extensionContext, extensionId);
    await mockWidgetChat(page);
    const input = page.getByTestId('message-input');
    await input.fill('生命周期测试消息');
    await input.press('Enter');
    await expect(page.getByTestId('message-bubble').last()).toContainText(
      '你好！我是 Browser Agent。',
      { timeout: 20000 },
    );
    await expect(page.getByTestId('chat-header-title')).toHaveText(RESTORE_TITLE, {
      timeout: 20000,
    });

    // 通过设置页修改配置并保存：验证配置写入 chrome.storage 后能跨页面恢复
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-agent-tab').click();
    await page.getByTestId('read-only-mode-switch').click();
    await page.getByTestId('settings-save-button').click();
    await expect(page.getByTestId('settings-save-indicator')).toContainText('已保存');
    await page.getByTestId('settings-return-button').click();
    await expect(page.getByTestId('mode-status-read-only')).toHaveText('只读模式');

    const storedBefore = await page.evaluate(async () => {
      const prefs = await chrome.storage.local.get('preferences');
      return (prefs.preferences as { readOnlyMode?: boolean }).readOnlyMode;
    });
    expect(storedBefore).toBe(true);

    await page.close();

    // 重新打开扩展页：activeConversationId 与 IndexedDB 会话恢复，只读配置仍生效
    const reopened = await openSidepanel(extensionContext, extensionId);
    await expect(reopened.getByTestId('mode-status-read-only')).toHaveText('只读模式');
    await expect(reopened.getByTestId('chat-header-title')).toHaveText(RESTORE_TITLE, {
      timeout: 20000,
    });
    await expect(reopened.getByText('你好！我是 Browser Agent。')).toBeVisible({
      timeout: 20000,
    });
    await expect(reopened.getByText('生命周期测试消息', { exact: true })).toBeVisible({
      timeout: 20000,
    });

    // 整页重载后同样恢复，且不重复创建用户消息
    await reopened.reload({ waitUntil: 'domcontentloaded' });
    await expect(reopened.getByTestId('mode-status-read-only')).toHaveText('只读模式');
    await expect(reopened.getByTestId('chat-header-title')).toHaveText(RESTORE_TITLE, {
      timeout: 20000,
    });
    await expect(reopened.getByText('你好！我是 Browser Agent。')).toBeVisible({
      timeout: 20000,
    });
    await expect(reopened.getByText('生命周期测试消息', { exact: true })).toHaveCount(1);
  });

  test('Service Worker 终止并重启后会话仍可继续对话', async ({ extensionContext, extensionId }) => {
    test.setTimeout(90000);
    await seedStorage(extensionContext, extensionId, {
      providers: [MOCK_PROVIDER_LOCAL],
      preferences: {
        theme: 'system',
        sidebarExpanded: true,
        reasoningAutoExpand: false,
        readOnlyMode: false,
      },
      skills: [],
    });

    const page = await openSidepanel(extensionContext, extensionId);
    await mockWidgetChat(page);
    const input = page.getByTestId('message-input');
    await input.fill('重启前的消息');
    await input.press('Enter');
    await expect(page.getByTestId('message-bubble').last()).toContainText(
      '你好！我是 Browser Agent。',
      { timeout: 20000 },
    );
    await expect(page.getByTestId('chat-header-title')).toHaveText(RESTORE_TITLE, {
      timeout: 20000,
    });

    // 通过扩展页的 CDP 会话终止扩展 Service Worker，并用 CDP 状态确认停止后重启
    const pageCdp = await extensionContext.newCDPSession(page);
    const statuses: string[] = [];
    pageCdp.on('ServiceWorker.workerVersionUpdated', (event) => {
      for (const version of event.versions) {
        if (version.scriptURL.includes(`/${extensionId}/background`)) {
          statuses.push(version.runningStatus);
        }
      }
    });
    await pageCdp.send('ServiceWorker.enable');
    await expect.poll(() => statuses.includes('running'), { timeout: 10000 }).toBe(true);
    statuses.length = 0;
    await pageCdp.send('ServiceWorker.stopAllWorkers');
    await expect.poll(() => statuses.includes('stopped'), { timeout: 10000 }).toBe(true);
    await expect.poll(() => statuses.at(-1), { timeout: 15000 }).toBe('running');
    await pageCdp.detach();
    await page.close();

    const reopened = await openSidepanel(extensionContext, extensionId);

    await expect(reopened.getByTestId('chat-header-title')).toHaveText(RESTORE_TITLE, {
      timeout: 20000,
    });
    await expect(reopened.getByText('你好！我是 Browser Agent。')).toBeVisible({
      timeout: 20000,
    });

    const nextInput = reopened.getByTestId('message-input');
    await nextInput.fill('重启后的消息');
    await nextInput.press('Enter');
    await expect(reopened.getByTestId('message-bubble').last()).toContainText(
      '你好！我是 Browser Agent。',
      { timeout: 20000 },
    );
    await expect(reopened.getByText('重启后的消息', { exact: true })).toBeVisible({
      timeout: 20000,
    });
  });
});

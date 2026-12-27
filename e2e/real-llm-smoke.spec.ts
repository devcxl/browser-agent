/**
 * 真实模型冒烟（默认跳过）。
 *
 * 仅在显式设置 REAL_LLM_E2E=1 且提供真实 Provider 配置时运行：
 * - REAL_LLM_ENDPOINT：OpenAI-compatible Base URL
 * - REAL_LLM_API_KEY：API Key（只从环境变量读取，不写入代码或日志）
 * - REAL_LLM_MODEL：可选模型 ID
 *
 * 只断言收到一条非空真实回复，不做细粒度 UI 断言；PR 默认 CI 不触发。
 */

import { expect } from '@playwright/test';
import { isLocalEndpoint } from '../src/shared/policy';
import { openSidepanel, seedStorage, test } from './helpers/extension';

const ENABLED = process.env.REAL_LLM_E2E === '1';

test.describe('真实模型冒烟（REAL_LLM_E2E=1）', () => {
  test.skip(!ENABLED, '默认跳过：设置 REAL_LLM_E2E=1 并提供 REAL_LLM_* 环境变量后运行');

  test('真实 Provider 返回一条非空回复', async ({ extensionContext, extensionId }) => {
    test.setTimeout(120000);
    const endpoint = process.env.REAL_LLM_ENDPOINT?.trim() ?? '';
    const apiKey = process.env.REAL_LLM_API_KEY?.trim() ?? '';
    const model = process.env.REAL_LLM_MODEL?.trim() || 'gpt-4o-mini';
    expect(endpoint, '缺少 REAL_LLM_ENDPOINT').not.toBe('');
    expect(apiKey, '缺少 REAL_LLM_API_KEY').not.toBe('');

    await seedStorage(extensionContext, extensionId, {
      providers: [
        {
          id: 'real-llm-smoke',
          name: 'Real LLM Smoke',
          providerId: 'real-llm-smoke',
          endpoint,
          api: endpoint,
          npm: '@ai-sdk/openai-compatible',
          apiKey,
          isLocal: isLocalEndpoint(endpoint),
          defaultModelId: model,
          models: {
            [model]: {
              id: model,
              name: model,
              limit: { context: 128000, output: 4096 },
              defaults: { maxOutputTokens: 4096 },
            },
          },
        },
      ],
      preferences: { theme: 'system', sidebarExpanded: true, reasoningAutoExpand: false },
      skills: [],
      agentSettings: {
        maxToolRounds: 4,
        contextWindowTokens: 128000,
        systemPrompt: '',
        yoloMode: true,
      },
    });

    const page = await openSidepanel(extensionContext, extensionId);
    const input = page.getByTestId('message-input');
    await input.fill('请只回复 OK 两个字母，不要调用任何工具。');
    await input.press('Enter');

    const bubbles = page.getByTestId('message-bubble');
    await expect(bubbles).toHaveCount(2, { timeout: 90000 });
    await expect
      .poll(async () => (await bubbles.last().innerText()).trim().length, { timeout: 90000 })
      .toBeGreaterThan(0);
  });
});

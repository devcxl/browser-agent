import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LlmClient } from '../llm-client';
import type { ProviderConfig, ChatCompletionRequest } from '@/shared/types';

const h = vi.hoisted(() => ({
  generateText: vi.fn(),
  createLanguageModel: vi.fn(),
}));

vi.mock('ai', () => ({
  generateText: h.generateText,
}));

vi.mock('../language-model', () => ({
  createLanguageModel: h.createLanguageModel,
}));

function makeConfig(): ProviderConfig {
  return {
    id: 'test-provider',
    name: 'Test',
    providerId: 'openai',
    endpoint: 'https://api.test.com/v1',
    apiKey: 'sk-test-key',
    isLocal: false,
  };
}

describe('LlmClient 分支覆盖', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.createLanguageModel.mockResolvedValue({ modelId: 'mock-model' });
  });

  it('把 tool 角色映射为 assistant，并为缺失 content 填充空字符串', async () => {
    h.generateText.mockResolvedValue({
      text: 'ok',
      finishReason: 'stop',
      response: { id: 'id-1' },
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const client = new LlmClient(makeConfig(), 'gpt-4');
    const request = {
      model: 'gpt-4',
      messages: [
        { role: 'tool', content: 'tool-result' },
        { role: 'user', content: undefined },
        { role: 'system', content: 'sys' },
      ],
    } as unknown as ChatCompletionRequest;

    await client.chat(request);

    expect(h.generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          { role: 'assistant', content: 'tool-result' },
          { role: 'user', content: '' },
          { role: 'system', content: 'sys' },
        ],
      }),
    );
  });

  it('response 缺失与 usage token 缺失时回退为空 id 与 0', async () => {
    h.generateText.mockResolvedValue({
      text: 'hello',
      finishReason: 'other',
      response: undefined,
      usage: { inputTokens: undefined, outputTokens: undefined },
    });
    const client = new LlmClient(makeConfig(), 'gpt-4');

    const result = await client.chat({
      model: 'gpt-4',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(result.id).toBe('');
    expect(result.choices[0]!.finish_reason).toBe('stop');
    expect(result.usage).toEqual({
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    });
  });

  it('response 存在但 id 缺失、仅部分 usage 字段存在时正确回退', async () => {
    h.generateText.mockResolvedValue({
      text: 'hello',
      finishReason: 'stop',
      response: {},
      usage: { inputTokens: 7, outputTokens: undefined },
    });
    const client = new LlmClient(makeConfig(), 'gpt-4');

    const result = await client.chat({
      model: 'gpt-4',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(result.id).toBe('');
    expect(result.usage).toEqual({
      prompt_tokens: 7,
      completion_tokens: 0,
      total_tokens: 7,
    });
  });
});

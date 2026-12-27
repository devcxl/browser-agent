import { afterEach, describe, expect, it, vi } from 'vitest';
import { JEV_MODEL, JevApiClient, type JevNoulQuestion } from '../jev-api-client';

const questions: Record<string, JevNoulQuestion> = {
  工作: {
    type: 'noul',
    instructions: 'Is this tab about work?',
    criteria: { true: 'Work related.', false: 'Not work related.' },
  },
};

function createValidResponse() {
  return {
    model: JEV_MODEL,
    answers: {
      工作: { type: 'noul', noul: 0.5 },
    },
  };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe('JevApiClient 分支覆盖', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('空 API Key 直接以 configuration 失败且不发起请求', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = new JevApiClient(fetchMock);

    await expect(client.classifyWithQuestions('state', questions, '   ')).rejects.toMatchObject({
      reason: 'configuration',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('http 失败且缺少 status 时不重试', async () => {
    const response = { ok: false, status: undefined } as unknown as Response;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
    const client = new JevApiClient(fetchMock);

    await expect(
      client.classifyWithQuestions('state', questions, 'ts-key', { maxRetries: 1 }),
    ).rejects.toMatchObject({ reason: 'http', status: undefined });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('调用方传入已取消的 signal 时立即返回 cancelled', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      if (init?.signal?.aborted) {
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      }
      return Promise.resolve(createJsonResponse(createValidResponse()));
    });
    const client = new JevApiClient(fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(
      client.classifyWithQuestions('state', questions, 'ts-key', {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ reason: 'cancelled' });
  });

  it('answers 不是对象时返回 invalid_response', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(createJsonResponse({ model: JEV_MODEL, answers: 'not-object' }));
    const client = new JevApiClient(fetchMock);

    await expect(client.classifyWithQuestions('state', questions, 'ts-key')).rejects.toMatchObject({
      reason: 'invalid_response',
    });
  });
});

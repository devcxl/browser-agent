import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOOL_CATEGORY_DESCRIPTIONS } from '@/shared/tool-categories';
import type { ToolCategory } from '@/shared/types/tool';
import {
  JEV_API_ENDPOINT,
  JEV_MODEL,
  JEV_REQUEST_TIMEOUT_MS,
  JEV_RETRY_BASE_DELAY_MS,
  JevApiClient,
  type JevNoulQuestion,
} from '../jev-api-client';

const categories = Object.keys(TOOL_CATEGORY_DESCRIPTIONS) as ToolCategory[];

function createValidResponse(overrides: Partial<Record<ToolCategory, number>> = {}, model = JEV_MODEL) {
  return {
    model,
    answers: Object.fromEntries(categories.map((category) => [category, {
      type: 'noul',
      noul: overrides[category] ?? 0.01,
    }])),
    usage: { input_tokens: 20, output_tokens: 10 },
  };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe('JevApiClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('posts the minimum state with a pinned model and bounded category questions', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse(createValidResponse()));
    const client = new JevApiClient(fetchMock);

    const result = await client.classify('Please inspect my recent activity.', 'ts-secret');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(JEV_API_ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ts-secret');
    expect(init?.redirect).toBe('error');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: JEV_MODEL, state: 'Please inspect my recent activity.' });
    expect(Object.keys(body.questions).sort()).toEqual([...categories].sort());
    for (const category of categories) {
      expect(body.questions[category]).toMatchObject({
        type: 'noul',
        instructions: expect.any(String),
        criteria: { true: TOOL_CATEGORY_DESCRIPTIONS[category], false: expect.any(String) },
      });
    }
    expect(result.model).toBe(JEV_MODEL);
    expect(result.probabilities.history).toBe(0.01);
  });

  it('binds the default browser fetch to the global receiver', async () => {
    let fetchReceiver: unknown;
    const fetchMock = vi.fn(function (this: unknown) {
      fetchReceiver = this;
      return Promise.resolve(createJsonResponse(createValidResponse()));
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    await new JevApiClient().classify('Check my history.', 'ts-secret');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchReceiver).toBe(globalThis);
  });

  it('does not write the user message or API key to diagnostics', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse(createValidResponse()));
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const userMessage = 'private-user-message-49ad';
    const apiKey = 'ts-private-key-138e';

    try {
      await new JevApiClient(fetchMock).classify(userMessage, apiKey);

      const diagnosticLog = debugSpy.mock.calls.flat().join(' ');
      expect(diagnosticLog).not.toContain(userMessage);
      expect(diagnosticLog).not.toContain(apiKey);
    } finally {
      debugSpy.mockRestore();
    }
  });

  it.each([
    ['wrong model version', createValidResponse({}, 'jev-latest')],
    ['missing category answer', { ...createValidResponse(), answers: {} }],
    ['unknown category answer', {
      ...createValidResponse(),
      answers: { ...createValidResponse().answers, unknown: { type: 'noul', noul: 1 } },
    }],
    ['wrong answer type', {
      ...createValidResponse(),
      answers: { ...createValidResponse().answers, history: { type: 'choice', choice: 'history' } },
    }],
    ['non-probability value', {
      ...createValidResponse(),
      answers: { ...createValidResponse().answers, history: { type: 'noul', noul: 1.1 } },
    }],
  ])('rejects %s responses', async (_label, responseBody) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse(responseBody));
    const client = new JevApiClient(fetchMock);

    await expect(client.classify('Check my history.', 'ts-secret')).rejects.toMatchObject({
      reason: 'invalid_response',
    });
  });

  it('does not retry a rate-limited request', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse({}, 429));
    const client = new JevApiClient(fetchMock);

    await expect(client.classify('Check my history.', 'ts-secret')).rejects.toMatchObject({ reason: 'http' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts the request when the caller cancels', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const client = new JevApiClient(fetchMock);
    const controller = new AbortController();
    const request = client.classify('Check my history.', 'ts-secret', controller.signal);
    controller.abort();

    await expect(request).rejects.toMatchObject({ reason: 'cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts the request at the fixed timeout', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const client = new JevApiClient(fetchMock);
    const request = client.classify('Check my history.', 'ts-secret');
    const rejection = expect(request).rejects.toMatchObject({ reason: 'timeout' });

    await vi.advanceTimersByTimeAsync(JEV_REQUEST_TIMEOUT_MS);

    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});


describe('JevApiClient 通用 Noul 问题分类', () => {
  const questions: Record<string, JevNoulQuestion> = {
    工作: {
      type: 'noul',
      instructions: 'Is this tab about work?',
      criteria: { true: 'Work related.', false: 'Not work related.' },
    },
    学习: {
      type: 'noul',
      instructions: 'Is this tab about study?',
      criteria: { true: 'Study related.', false: 'Not study related.' },
    },
  };

  function createCustomResponse(overrides: Record<string, number> = {}, model = JEV_MODEL) {
    return {
      model,
      answers: Object.fromEntries(
        Object.keys(questions).map((name) => [
          name,
          { type: 'noul', noul: overrides[name] ?? 0.01 },
        ]),
      ),
    };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('发送任意问题集合并解析为概率表', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse(createCustomResponse({ 工作: 0.92, 学习: 0.08 })),
    );
    const client = new JevApiClient(fetchMock);

    const result = await client.classifyWithQuestions('{"hostname":"a.com","title":"周报"}', questions, 'ts-key');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({
      model: JEV_MODEL,
      state: '{"hostname":"a.com","title":"周报"}',
      questions,
    });
    expect(result).toEqual({
      model: JEV_MODEL,
      probabilities: { 工作: 0.92, 学习: 0.08 },
    });
  });

  it.each([
    ['缺少问题答案', { model: JEV_MODEL, answers: { 工作: { type: 'noul', noul: 1 } } }],
    [
      '多出未知答案',
      {
        model: JEV_MODEL,
        answers: {
          工作: { type: 'noul', noul: 1 },
          学习: { type: 'noul', noul: 0 },
          未知: { type: 'noul', noul: 0 },
        },
      },
    ],
    [
      '概率越界',
      {
        model: JEV_MODEL,
        answers: {
          工作: { type: 'noul', noul: 1.2 },
          学习: { type: 'noul', noul: 0 },
        },
      },
    ],
  ])('通用分类拒绝%s响应', async (_label, body) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse(body));
    const client = new JevApiClient(fetchMock);

    await expect(
      client.classifyWithQuestions('state', questions, 'ts-key'),
    ).rejects.toMatchObject({ reason: 'invalid_response' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 529, 500, 503])('对 HTTP %i 最多退避重试一次后成功', async (status) => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({}, status))
      .mockResolvedValueOnce(createJsonResponse(createCustomResponse()));
    const client = new JevApiClient(fetchMock);

    const request = client.classifyWithQuestions('state', questions, 'ts-key', { maxRetries: 1 });
    await vi.advanceTimersByTimeAsync(JEV_RETRY_BASE_DELAY_MS);
    const result = await request;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.probabilities['工作']).toBe(0.01);
  });

  it('网络错误最多退避重试一次', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(createJsonResponse(createCustomResponse()));
    const client = new JevApiClient(fetchMock);

    const request = client.classifyWithQuestions('state', questions, 'ts-key', { maxRetries: 1 });
    await vi.advanceTimersByTimeAsync(JEV_RETRY_BASE_DELAY_MS);
    await expect(request).resolves.toMatchObject({ model: JEV_MODEL });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('重试一次后仍失败则停止', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse({}, 500));
    const client = new JevApiClient(fetchMock);

    const request = client.classifyWithQuestions('state', questions, 'ts-key', { maxRetries: 1 });
    const rejection = expect(request).rejects.toMatchObject({ reason: 'http', status: 500 });
    await vi.advanceTimersByTimeAsync(JEV_RETRY_BASE_DELAY_MS);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['402', () => createJsonResponse({}, 402), 'http'],
    ['400', () => createJsonResponse({}, 400), 'http'],
    ['无效响应', () => createJsonResponse({ model: JEV_MODEL, answers: {} }), 'invalid_response'],
  ])('%s 不重试', async (_label, makeResponse, reason) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(makeResponse());
    const client = new JevApiClient(fetchMock);

    await expect(
      client.classifyWithQuestions('state', questions, 'ts-key', { maxRetries: 1 }),
    ).rejects.toMatchObject({ reason });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('超时不重试', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const client = new JevApiClient(fetchMock);

    const request = client.classifyWithQuestions('state', questions, 'ts-key', { maxRetries: 1 });
    const rejection = expect(request).rejects.toMatchObject({ reason: 'timeout' });
    await vi.advanceTimersByTimeAsync(JEV_REQUEST_TIMEOUT_MS);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('重试退避期间取消则不继续请求', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(createJsonResponse({}, 500));
    const client = new JevApiClient(fetchMock);
    const controller = new AbortController();

    const request = client.classifyWithQuestions('state', questions, 'ts-key', {
      maxRetries: 1,
      signal: controller.signal,
    });
    const rejection = expect(request).rejects.toMatchObject({ reason: 'cancelled' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CODE_MODE_RUNNER_PAGE,
  CODE_MODE_RUNNER_PORT,
  type CodeModeExecutionResult,
  type CodeModeRunnerPortLike,
} from '../types';
import {
  CodeModeOffscreenExecutor,
  createDefaultCodeModeExecutor,
  type CodeModeOffscreenChromeLike,
} from '../offscreen-executor';
import { CodeModeWorkerExecutor } from '../worker-executor';

class FakePort implements CodeModeRunnerPortLike {
  name = CODE_MODE_RUNNER_PORT;
  sender?: { id?: string; url?: string };
  sent: unknown[] = [];
  disconnected = false;
  private messageListeners: Array<(message: unknown) => void> = [];
  private disconnectListeners: Array<() => void> = [];
  onMessage = {
    addListener: (listener: (message: unknown) => void) => {
      this.messageListeners.push(listener);
    },
  };
  onDisconnect = {
    addListener: (listener: () => void) => {
      this.disconnectListeners.push(listener);
    },
  };

  constructor(sender?: { id?: string; url?: string }) {
    this.sender = sender;
  }

  postMessage(message: unknown): void {
    this.sent.push(message);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emitMessage(message: unknown): void {
    for (const listener of [...this.messageListeners]) listener(message);
  }

  emitDisconnect(): void {
    for (const listener of [...this.disconnectListeners]) listener();
  }
}

interface FakeChromeHarness {
  chrome: CodeModeOffscreenChromeLike;
  ports: FakePort[];
  connectPort: (port?: FakePort) => FakePort;
  onConnectListeners: Set<(port: CodeModeRunnerPortLike) => void>;
}

function createFakeChrome(
  overrides: {
    hasDocument?: () => Promise<boolean>;
    createDocument?: (params: {
      url: string;
      reasons: string[];
      justification: string;
    }) => Promise<void>;
    closeDocument?: () => Promise<void>;
    runtimeId?: string;
  } = {},
): FakeChromeHarness {
  const listeners = new Set<(port: CodeModeRunnerPortLike) => void>();
  const ports: FakePort[] = [];
  const chrome: CodeModeOffscreenChromeLike = {
    runtime: {
      id: overrides.runtimeId ?? 'test-ext',
      getURL: (path: string) => `chrome-extension://test-ext/${path}`,
      onConnect: {
        addListener: (listener) => listeners.add(listener),
        removeListener: (listener) => listeners.delete(listener),
      },
    },
    offscreen: {
      hasDocument: overrides.hasDocument ?? vi.fn(async () => false),
      createDocument:
        overrides.createDocument ??
        vi.fn(async () => {
          // no-op
        }),
      closeDocument: overrides.closeDocument ?? vi.fn(async () => {}),
    },
  };
  const connectPort = (port?: FakePort) => {
    const target =
      port ??
      new FakePort({
        id: overrides.runtimeId ?? 'test-ext',
        url: `chrome-extension://test-ext/${CODE_MODE_RUNNER_PAGE}`,
      });
    ports.push(target);
    for (const listener of listeners) listener(target);
    return target;
  };
  return { chrome, ports, connectPort, onConnectListeners: listeners };
}

function result(overrides: Partial<CodeModeExecutionResult> = {}): CodeModeExecutionResult {
  return {
    ok: true,
    exitCode: 0,
    stdout: 'ok\n',
    stderr: '',
    elapsedMs: 3,
    toolCalls: [],
    ...overrides,
  };
}

const baseRequest = {
  source: 'return 1',
  timeoutMs: 5000,
  toolNames: ['tab_search'],
  callTool: vi.fn(async () => ({ ok: true as const, result: { tabs: 1 } })),
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CodeModeOffscreenExecutor', () => {
  it('无 offscreen 能力时返回 unsupported，不创建文档', async () => {
    const executor = new CodeModeOffscreenExecutor({
      chrome: { runtime: createFakeChrome().chrome.runtime },
    });
    const res = await executor.execute(baseRequest);
    expect(res).toMatchObject({
      ok: false,
      error: { reason: 'unsupported' },
    });
  });

  it('参数校验失败、缺少回调或已取消时直接失败', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({ chrome: harness.chrome });
    expect(await executor.execute({ ...baseRequest, source: '' })).toMatchObject({
      ok: false,
      error: { reason: 'invalid-script' },
    });
    expect(await executor.execute({ ...baseRequest, callTool: undefined as never })).toMatchObject({
      ok: false,
      error: { reason: 'invalid-script' },
    });
    const controller = new AbortController();
    controller.abort();
    expect(await executor.execute({ ...baseRequest, signal: controller.signal })).toMatchObject({
      ok: false,
      error: { reason: 'aborted' },
    });
    expect(harness.chrome.offscreen?.createDocument).not.toHaveBeenCalled();
  });

  it('创建 offscreen 文档并转发执行、桥接工具调用与结果', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({ chrome: harness.chrome });
    const callTool = vi.fn(async (name: string, args: unknown) => ({
      ok: true as const,
      result: { name, args },
    }));
    const promise = executor.execute({ ...baseRequest, callTool });
    await vi.waitFor(() => expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalled());
    expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalledWith({
      url: CODE_MODE_RUNNER_PAGE,
      reasons: ['WORKERS'],
      justification: expect.any(String),
    });
    const port = harness.connectPort();
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    const runMessage = port.sent[0] as { type: string; requestId: string };
    expect(runMessage).toMatchObject({
      type: 'run',
      request: { source: 'return 1', timeoutMs: 5000, toolNames: ['tab_search'] },
    });

    port.emitMessage({
      type: 'host-call',
      requestId: runMessage.requestId,
      callId: 1,
      name: 'tab_search',
      argsJson: '{"q":1}',
    });
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledWith('tab_search', { q: 1 }));
    await vi.waitFor(() => expect(port.sent.length).toBe(2));
    expect(port.sent[1]).toMatchObject({
      type: 'host-result',
      requestId: runMessage.requestId,
      callId: 1,
      payload: '{"ok":true,"result":{"name":"tab_search","args":{"q":1}}}',
    });

    port.emitMessage({
      type: 'result',
      requestId: runMessage.requestId,
      result: result({ result: 1 }),
    });
    await expect(promise).resolves.toMatchObject({ ok: true, result: 1 });
    executor.dispose();
  });

  it('桥接调用处理非法参数、异常与序列化失败', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({ chrome: harness.chrome });
    const callTool = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true, result: BigInt(1) })
      .mockResolvedValue({ ok: true, result: { ok: true } });
    const promise = executor.execute({ ...baseRequest, callTool });
    await vi.waitFor(() => expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalled());
    const port = harness.connectPort();
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    const { requestId } = port.sent[0] as { requestId: string };

    port.emitMessage({
      type: 'host-call',
      requestId,
      callId: 1,
      name: 'tab_search',
      argsJson: 'not-json',
    });
    await vi.waitFor(() => expect(port.sent.length).toBe(2));
    expect(JSON.parse((port.sent[1] as { payload: string }).payload)).toMatchObject({
      ok: false,
      code: 'invalid-params',
    });

    port.emitMessage({
      type: 'host-call',
      requestId,
      callId: 2,
      name: 'tab_search',
      argsJson: '{}',
    });
    await vi.waitFor(() => expect(port.sent.length).toBe(3));
    expect(JSON.parse((port.sent[2] as { payload: string }).payload)).toMatchObject({
      ok: false,
      code: 'tool-error',
      error: 'boom',
    });

    port.emitMessage({
      type: 'host-call',
      requestId,
      callId: 3,
      name: 'tab_search',
      argsJson: '{}',
    });
    await vi.waitFor(() => expect(port.sent.length).toBe(4));
    expect(JSON.parse((port.sent[3] as { payload: string }).payload)).toMatchObject({
      ok: false,
      code: 'tool-error',
    });

    // 超过调用上限后直接返回 limit
    for (let callId = 4; callId <= 21; callId += 1) {
      port.emitMessage({
        type: 'host-call',
        requestId,
        callId,
        name: 'tab_search',
        argsJson: '{}',
      });
    }
    await vi.waitFor(() => expect(port.sent.length).toBe(22));
    const payloads = port.sent
      .filter((msg) => (msg as { type: string }).type === 'host-result')
      .map((msg) => JSON.parse((msg as { payload: string }).payload));
    expect(payloads.some((payload) => payload?.code === 'limit')).toBe(true);

    // 未知 requestId 的消息与无效消息被忽略
    port.emitMessage({
      type: 'host-call',
      requestId: 'missing',
      callId: 99,
      name: 'x',
      argsJson: '{}',
    });
    port.emitMessage({ type: 'result', requestId: 'missing', result: result() });
    port.emitMessage(null);

    port.emitMessage({ type: 'result', requestId, result: result({ toolCalls: [] }) });
    const finalResult = await promise;
    expect(finalResult.ok).toBe(true);
    expect(finalResult.toolCalls).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'tab_search', ok: false })]),
    );
  });

  it('中止与硬超时会发送 cancel 并返回结构化失败', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({
      chrome: harness.chrome,
      hardTimeoutGraceMs: 0,
    });
    const controller = new AbortController();
    const abortPromise = executor.execute({ ...baseRequest, signal: controller.signal });
    await vi.waitFor(() => expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalled());
    const port = harness.connectPort();
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    const { requestId } = port.sent[0] as { requestId: string };
    controller.abort();
    await expect(abortPromise).resolves.toMatchObject({
      ok: false,
      error: { reason: 'aborted' },
    });
    expect(port.sent.some((msg) => (msg as { type: string }).type === 'cancel')).toBe(true);

    const timeoutPromise = executor.execute({ ...baseRequest, timeoutMs: 10 });
    await vi.waitFor(() =>
      expect(
        port.sent.some(
          (msg) =>
            (msg as { requestId?: string }).requestId !== requestId &&
            (msg as { type: string }).type === 'run',
        ),
      ).toBe(true),
    );
    await expect(timeoutPromise).resolves.toMatchObject({
      ok: false,
      error: { reason: 'timeout' },
    });
    expect(
      port.sent.filter((msg) => (msg as { type: string }).type === 'cancel').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('拒绝非 runner 端口并忽略旧端口消息', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({ chrome: harness.chrome });
    const wrongName = new FakePort({
      id: 'test-ext',
      url: `chrome-extension://test-ext/${CODE_MODE_RUNNER_PAGE}`,
    });
    wrongName.name = 'other';
    for (const listener of harness.onConnectListeners) listener(wrongName);
    expect(wrongName.disconnected).toBe(true);

    const wrongSender = harness.connectPort(
      new FakePort({
        id: 'other-ext',
        url: `chrome-extension://test-ext/${CODE_MODE_RUNNER_PAGE}`,
      }),
    );
    expect(wrongSender.disconnected).toBe(true);

    const wrongUrl = harness.connectPort(
      new FakePort({ id: 'test-ext', url: 'https://example.com/code-mode-runner.html' }),
    );
    expect(wrongUrl.disconnected).toBe(true);

    const badUrl = harness.connectPort(new FakePort({ id: 'test-ext', url: 'not a url' }));
    expect(badUrl.disconnected).toBe(true);

    const port = harness.connectPort();
    const promise = executor.execute(baseRequest);
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    const { requestId } = port.sent[0] as { requestId: string };

    // 新端口替换旧端口
    const next = harness.connectPort();
    expect(port.disconnected).toBe(true);
    next.emitMessage({ type: 'result', requestId, result: result() });
    await expect(promise).resolves.toMatchObject({ ok: true });
    executor.dispose();
  });

  it('端口断开使进行中请求失败，并可在重连后继续执行', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({ chrome: harness.chrome });
    const promise = executor.execute(baseRequest);
    await vi.waitFor(() => expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalled());
    const port = harness.connectPort();
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    port.emitDisconnect();
    await expect(promise).resolves.toMatchObject({
      ok: false,
      error: { reason: 'runtime', message: expect.stringContaining('断开') },
    });

    const nextPromise = executor.execute(baseRequest);
    await vi.waitFor(() =>
      expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalledTimes(2),
    );
    const nextPort = harness.connectPort();
    await vi.waitFor(() => expect(nextPort.sent.length).toBe(1));
    const { requestId } = nextPort.sent[0] as { requestId: string };
    nextPort.emitMessage({ type: 'result', requestId, result: result() });
    await expect(nextPromise).resolves.toMatchObject({ ok: true });
  });

  it('处理已存在文档、陈旧文档重建与创建错误', async () => {
    const harness = createFakeChrome({
      hasDocument: vi.fn(async () => true),
      closeDocument: vi.fn(async () => {}),
    });
    const createDocument = harness.chrome.offscreen!.createDocument as ReturnType<typeof vi.fn>;
    createDocument.mockImplementation(async () => {
      harness.connectPort();
    });
    const closeDocument = harness.chrome.offscreen!.closeDocument as ReturnType<typeof vi.fn>;
    const executor = new CodeModeOffscreenExecutor({
      chrome: harness.chrome,
      connectTimeoutMs: 10,
    });
    // 第一次等待超时后关闭旧文档并重建；重建 createDocument 时连接端口
    const promise = executor.execute(baseRequest);
    await vi.waitFor(() => expect(closeDocument).toHaveBeenCalled());
    await vi.waitFor(() => expect(harness.ports.length).toBe(1));
    const port = harness.ports[0]!;
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    const { requestId } = port.sent[0] as { requestId: string };
    port.emitMessage({ type: 'result', requestId, result: result() });
    await expect(promise).resolves.toMatchObject({ ok: true });

    // createDocument 报“已存在”错误时按已存在处理
    const existingHarness = createFakeChrome({
      hasDocument: undefined,
      createDocument: vi.fn(async () => {
        throw new Error('Only a single offscreen document may be created.');
      }),
    });
    const existingExecutor = new CodeModeOffscreenExecutor({
      chrome: existingHarness.chrome,
      connectTimeoutMs: 50,
    });
    const existingPromise = existingExecutor.execute(baseRequest);
    await vi.waitFor(() =>
      expect(existingHarness.chrome.offscreen?.createDocument).toHaveBeenCalled(),
    );
    const existingPort = existingHarness.connectPort();
    await vi.waitFor(() => expect(existingPort.sent.length).toBe(1));
    const existingReq = existingPort.sent[0] as { requestId: string };
    existingPort.emitMessage({
      type: 'result',
      requestId: existingReq.requestId,
      result: result(),
    });
    await expect(existingPromise).resolves.toMatchObject({ ok: true });

    // 其他创建错误 → unsupported
    const failHarness = createFakeChrome({
      createDocument: vi.fn(async () => {
        throw new Error('permission denied');
      }),
    });
    const failExecutor = new CodeModeOffscreenExecutor({ chrome: failHarness.chrome });
    await expect(failExecutor.execute(baseRequest)).resolves.toMatchObject({
      ok: false,
      error: { reason: 'unsupported' },
    });
  });

  it('连接超时返回 unsupported 并清理等待者', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({
      chrome: harness.chrome,
      connectTimeoutMs: 10,
    });
    const res = await executor.execute(baseRequest);
    expect(res).toMatchObject({ ok: false, error: { reason: 'unsupported' } });
  });

  it('dispose 移除监听、断开端口并使进行中请求失败', async () => {
    const harness = createFakeChrome();
    const executor = new CodeModeOffscreenExecutor({ chrome: harness.chrome });
    const promise = executor.execute(baseRequest);
    await vi.waitFor(() => expect(harness.chrome.offscreen?.createDocument).toHaveBeenCalled());
    const port = harness.connectPort();
    await vi.waitFor(() => expect(port.sent.length).toBe(1));
    executor.dispose();
    expect(port.disconnected).toBe(true);
    expect(harness.onConnectListeners.size).toBe(0);
    await expect(promise).resolves.toMatchObject({
      ok: false,
      error: { reason: 'runtime', message: expect.stringContaining('关闭') },
    });
  });

  it('默认执行器按上下文选择 Worker 或 offscreen', () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('chrome', undefined);
    expect(createDefaultCodeModeExecutor()).toBeInstanceOf(CodeModeWorkerExecutor);

    const harness = createFakeChrome();
    vi.stubGlobal('chrome', harness.chrome);
    expect(createDefaultCodeModeExecutor()).toBeInstanceOf(CodeModeOffscreenExecutor);

    vi.stubGlobal('Worker', function FakeWorker() {});
    expect(createDefaultCodeModeExecutor()).toBeInstanceOf(CodeModeWorkerExecutor);
  });
});

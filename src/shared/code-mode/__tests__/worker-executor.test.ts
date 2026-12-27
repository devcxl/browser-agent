import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCodeModeFailure,
  type CodeModeExecutionResult,
  type CodeModeHostToWorkerMessage,
  type CodeModeWorkerToHostMessage,
} from '../types';
import { CodeModeWorkerExecutor } from '../worker-executor';

class FakeWorker {
  onmessage: ((event: MessageEvent<CodeModeWorkerToHostMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: CodeModeHostToWorkerMessage[] = [];
  terminated = false;

  constructor(
    private readonly behavior?: {
      onPost?: (message: CodeModeHostToWorkerMessage, worker: FakeWorker) => void;
    },
  ) {}

  postMessage(message: CodeModeHostToWorkerMessage): void {
    this.posted.push(message);
    this.behavior?.onPost?.(message, this);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(message: CodeModeWorkerToHostMessage): void {
    this.onmessage?.({ data: message } as MessageEvent<CodeModeWorkerToHostMessage>);
  }

  emitHostCall(callId: number, name = 'tab_search', argsJson = '{"query":"x"}'): void {
    this.emit({ type: 'host-call', callId, name, argsJson });
  }

  emitResult(result: Partial<CodeModeExecutionResult>): void {
    this.emit({
      type: 'result',
      result: {
        ok: true,
        exitCode: 0,
        stdout: 'hi\n',
        stderr: '',
        elapsedMs: 1,
        toolCalls: [],
        ...result,
      },
    });
  }
}

function okResult(result: unknown): { ok: true; result: unknown } {
  return { ok: true, result };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CodeModeWorkerExecutor', () => {
  it('发送归一化请求，处理宿主桥接并返回最终结果', async () => {
    const callTool = vi.fn(async () => okResult({ items: [] }));
    let worker: FakeWorker | undefined;
    const fake = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') {
          queueMicrotask(() => {
            self.emitHostCall(1);
          });
        } else if (message.type === 'host-result') {
          expect(message.callId).toBe(1);
          self.emitResult({
            stdout: 'done\n',
            toolCalls: [{ name: 'tab_search', ok: true, elapsedMs: 2 }],
          });
        }
      },
    });
    worker = fake;
    const executor = new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker });

    const result = await executor.execute({
      source: 'await tools.tab_search({query:"x"})',
      timeoutMs: 999_999,
      toolNames: ['tab_search', 'tab_search', 'page_snapshot'],
      callTool,
    });

    expect(worker.terminated).toBe(true);
    expect(fake.posted[0]).toEqual({
      type: 'run',
      request: {
        source: 'await tools.tab_search({query:"x"})',
        timeoutMs: 60_000,
        toolNames: ['tab_search', 'page_snapshot'],
      },
    });
    expect(callTool).toHaveBeenCalledWith('tab_search', { query: 'x' });
    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('done\n');
    expect(result.toolCalls).toEqual([{ name: 'tab_search', ok: true, elapsedMs: 2 }]);
  });

  it('桥接结果失败或抛错时回传结构化错误并记录概况', async () => {
    const callTool = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: false, code: 'requires-manual-call', error: '需要确认' });
    const payloads: string[] = [];
    const fake = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') {
          queueMicrotask(() => {
            self.emitHostCall(1);
            self.emitHostCall(2, 'page_snapshot', '{}');
          });
        } else if (message.type === 'host-result') {
          payloads.push(message.payload);
          if (payloads.length === 2) {
            self.emitResult({
              ok: false,
              exitCode: -1,
              error: { reason: 'runtime', message: 'x' },
            });
          }
        }
      },
    });
    const executor = new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker });

    const result = await executor.execute({
      source: 'x',
      toolNames: ['tab_search', 'page_snapshot'],
      callTool,
    });

    expect(JSON.parse(payloads[0]!)).toEqual({
      ok: false,
      code: 'tool-error',
      error: 'boom',
    });
    expect(JSON.parse(payloads[1]!)).toEqual({
      ok: false,
      code: 'requires-manual-call',
      error: '需要确认',
    });
    expect(result.ok).toBe(false);
    expect(result.toolCalls).toEqual([
      { name: 'tab_search', ok: false, elapsedMs: expect.any(Number) },
      { name: 'page_snapshot', ok: false, elapsedMs: expect.any(Number) },
    ]);
  });

  it('非法 argsJson 回传错误且不调用桥接', async () => {
    const callTool = vi.fn(async () => okResult(null));
    const payloads: string[] = [];
    const fake = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') {
          queueMicrotask(() => self.emitHostCall(1, 'tab_search', '{bad'));
        } else if (message.type === 'host-result') {
          payloads.push(message.payload);
          self.emitResult({});
        }
      },
    });
    await new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker }).execute({
      source: 'x',
      toolNames: ['tab_search'],
      callTool,
    });

    expect(callTool).not.toHaveBeenCalled();
    expect(JSON.parse(payloads[0]!)).toEqual({
      ok: false,
      code: 'invalid-params',
      error: '工具参数不是合法 JSON',
    });
  });

  it('超过调用上限时回传 limit 错误且不调用桥接', async () => {
    const callTool = vi.fn(async () => okResult(null));
    const payloads: string[] = [];
    const fake = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') {
          queueMicrotask(() => {
            for (let i = 0; i < 21; i += 1) self.emitHostCall(i + 1);
            setTimeout(() => self.emitResult({}), 20);
          });
        } else if (message.type === 'host-result') {
          payloads.push(message.payload);
        }
      },
    });
    await new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker }).execute({
      source: 'x',
      toolNames: ['tab_search'],
      callTool,
    });

    expect(callTool).toHaveBeenCalledTimes(20);
    expect(payloads).toHaveLength(21);
    expect(payloads.filter((payload) => JSON.parse(payload).code === 'limit')).toHaveLength(1);
  });

  it('硬超时终止 Worker 并返回 timeout', async () => {
    const fake = new FakeWorker();
    const executor = new CodeModeWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
      hardTimeoutGraceMs: 5,
    });

    const result = await executor.execute({
      source: 'while(true){}',
      timeoutMs: 15,
      toolNames: [],
      callTool: async () => okResult(null),
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
    expect(fake.terminated).toBe(true);
  });

  it('AbortSignal 取消执行并终止 Worker', async () => {
    const fake = new FakeWorker();
    const executor = new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker });
    const controller = new AbortController();

    const pending = executor.execute({
      source: 'while(true){}',
      timeoutMs: 5000,
      toolNames: [],
      signal: controller.signal,
      callTool: async () => okResult(null),
    });
    controller.abort();
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('aborted');
    expect(fake.terminated).toBe(true);
  });

  it('预先取消的 signal 立即返回 aborted 且不创建 Worker', async () => {
    const controller = new AbortController();
    controller.abort();
    const createWorker = vi.fn();
    const executor = new CodeModeWorkerExecutor({ createWorker });
    const result = await executor.execute({
      source: '1',
      toolNames: [],
      signal: controller.signal,
      callTool: async () => okResult(null),
    });
    expect(result.error?.reason).toBe('aborted');
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('非法请求返回 invalid-script', async () => {
    const executor = new CodeModeWorkerExecutor();
    const result = await executor.execute({
      source: '',
      toolNames: [],
      callTool: async () => okResult(null),
    });
    expect(result.error?.reason).toBe('invalid-script');
  });

  it('callTool 不是函数时返回 invalid-script', async () => {
    const executor = new CodeModeWorkerExecutor();
    const result = await executor.execute({
      source: '1',
      toolNames: [],
      callTool: null as never,
    });
    expect(result.error?.reason).toBe('invalid-script');
  });

  it('WebAssembly 不可用时返回 unsupported', async () => {
    vi.stubGlobal('WebAssembly', undefined);
    const executor = new CodeModeWorkerExecutor({
      createWorker: () => new FakeWorker() as unknown as Worker,
    });
    const result = await executor.execute({
      source: '1',
      toolNames: [],
      callTool: async () => okResult(null),
    });
    expect(result.error?.reason).toBe('unsupported');
  });

  it('Worker 不可用或创建失败时返回 unsupported', async () => {
    const noWorker = new CodeModeWorkerExecutor();
    const previousWorker = globalThis.Worker;
    vi.stubGlobal('Worker', undefined);
    const result1 = await noWorker.execute({
      source: '1',
      toolNames: [],
      callTool: async () => okResult(null),
    });
    expect(result1.error?.reason).toBe('unsupported');
    vi.stubGlobal('Worker', previousWorker);

    const throwing = new CodeModeWorkerExecutor({
      createWorker: () => {
        throw new Error('denied');
      },
    });
    const result2 = await throwing.execute({
      source: '1',
      toolNames: [],
      callTool: async () => okResult(null),
    });
    expect(result2.error?.reason).toBe('unsupported');
    expect(result2.error?.message).toContain('denied');
  });

  it('Worker 异常与消息解析失败返回 runtime', async () => {
    const fake1 = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run')
          queueMicrotask(() => self.onerror?.({ message: 'boom' } as ErrorEvent));
      },
    });
    const result1 = await new CodeModeWorkerExecutor({
      createWorker: () => fake1 as unknown as Worker,
    }).execute({ source: '1', toolNames: [], callTool: async () => okResult(null) });
    expect(result1.error?.reason).toBe('runtime');
    expect(result1.error?.message).toContain('boom');

    const fake2 = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') queueMicrotask(() => self.onmessageerror?.({} as MessageEvent));
      },
    });
    const result2 = await new CodeModeWorkerExecutor({
      createWorker: () => fake2 as unknown as Worker,
    }).execute({ source: '1', toolNames: [], callTool: async () => okResult(null) });
    expect(result2.error?.reason).toBe('runtime');
  });

  it('postMessage 启动失败返回 unsupported', async () => {
    const fake = new FakeWorker();
    fake.postMessage = () => {
      throw new Error('closed');
    };
    const result = await new CodeModeWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    }).execute({ source: '1', toolNames: [], callTool: async () => okResult(null) });
    expect(result.error?.reason).toBe('unsupported');
  });

  it('忽略非对象消息与未知类型', async () => {
    const fake = new FakeWorker();
    const executor = new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker });
    const pending = executor.execute({
      source: '1',
      timeoutMs: 20,
      toolNames: [],
      callTool: async () => okResult(null),
    });
    fake.onmessage?.({ data: null } as MessageEvent);
    fake.onmessage?.({ data: { type: 'other' } } as MessageEvent);
    const result = await pending;
    expect(result.error?.reason).toBe('timeout');
  });

  it('桥接结果不可序列化时回传 tool-error', async () => {
    const payloads: string[] = [];
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const fake = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') {
          queueMicrotask(() => self.emitHostCall(1));
        } else if (message.type === 'host-result') {
          payloads.push(message.payload);
          self.emitResult({});
        }
      },
    });
    await new CodeModeWorkerExecutor({ createWorker: () => fake as unknown as Worker }).execute({
      source: '1',
      toolNames: ['tab_search'],
      callTool: async () => okResult(cyclic),
    });
    expect(JSON.parse(payloads[0]!)).toEqual({
      ok: false,
      code: 'tool-error',
      error: '工具结果无法序列化',
    });
  });

  it('结果缺少 toolCalls 时使用主线程记录', async () => {
    const fake = new FakeWorker({
      onPost: (message, self) => {
        if (message.type === 'run') queueMicrotask(() => self.emitHostCall(1));
        else if (message.type === 'host-result') {
          self.emit({
            type: 'result',
            result: {
              ok: true,
              exitCode: 0,
              stdout: '',
              stderr: '',
              elapsedMs: 1,
            } as CodeModeExecutionResult,
          });
        }
      },
    });
    const result = await new CodeModeWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    }).execute({
      source: '1',
      toolNames: ['tab_search'],
      callTool: async () => okResult({ x: 1 }),
    });
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.ok).toBe(true);
  });

  it('保留 createCodeModeFailure 默认 toolCalls 空数组', () => {
    expect(createCodeModeFailure('runtime', 'x').toolCalls).toEqual([]);
  });
});

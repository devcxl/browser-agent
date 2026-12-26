import { describe, expect, it, vi } from 'vitest';
import { QuickJsWorkerExecutor, createScriptExecutor } from '../worker-script-executor';
import type { ScriptExecutionResult, WorkerResultMessage, WorkerRunMessage } from '../types';

class FakeWorker {
  onmessage: ((event: MessageEvent<WorkerResultMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: WorkerRunMessage[] = [];
  terminated = false;

  constructor(
    private readonly behavior?: {
      onPost?: (message: WorkerRunMessage, worker: FakeWorker) => void;
    },
  ) {}

  postMessage(message: WorkerRunMessage): void {
    this.posted.push(message);
    this.behavior?.onPost?.(message, this);
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(result: ScriptExecutionResult): void {
    this.onmessage?.({
      data: { type: 'result', result },
    } as MessageEvent<WorkerResultMessage>);
  }

  emitError(message = 'worker failed'): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

const okResult: ScriptExecutionResult = {
  ok: true,
  exitCode: 0,
  stdout: 'hi\n',
  stderr: '',
  elapsedMs: 1,
};

describe('QuickJsWorkerExecutor', () => {
  it('通过 postMessage 发送归一化请求并返回 Worker 结果', async () => {
    const fake = new FakeWorker({
      onPost: (message, worker) => {
        queueMicrotask(() => worker.respond(okResult));
      },
    });
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    });

    const result = await executor.execute({
      source: 'console.log("hi")',
      path: 'scripts/hi.js',
      args: ['a'],
      stdin: 'in',
      timeoutMs: 999_999,
    });

    expect(result).toEqual(okResult);
    expect(fake.posted).toHaveLength(1);
    expect(fake.posted[0]?.type).toBe('run');
    expect(fake.posted[0]?.request).toEqual({
      source: 'console.log("hi")',
      path: 'scripts/hi.js',
      args: ['a'],
      stdin: 'in',
      timeoutMs: 60_000,
    });
    expect(fake.terminated).toBe(true);
  });

  it('硬超时终止 Worker 并返回 timeout', async () => {
    const fake = new FakeWorker();
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
      hardTimeoutGraceMs: 5,
    });

    const result = await executor.execute({
      source: 'while(true){}',
      path: 'scripts/loop.js',
      timeoutMs: 15,
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(-1);
    expect(result.error?.reason).toBe('timeout');
    expect(fake.terminated).toBe(true);
  });

  it('AbortSignal 取消执行并终止 Worker', async () => {
    const fake = new FakeWorker();
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
      hardTimeoutGraceMs: 1000,
    });
    const controller = new AbortController();

    const pending = executor.execute({
      source: 'while(true){}',
      path: 'scripts/loop.js',
      timeoutMs: 5000,
      signal: controller.signal,
    });
    controller.abort();
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
    expect(result.error?.message).toContain('取消');
    expect(fake.terminated).toBe(true);
  });

  it('已取消的信号直接返回失败且不创建 Worker', async () => {
    const factory = vi.fn();
    const executor = new QuickJsWorkerExecutor({
      createWorker: factory,
    });
    const controller = new AbortController();
    controller.abort();

    const result = await executor.execute({
      source: '1',
      path: 'scripts/a.js',
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
    expect(factory).not.toHaveBeenCalled();
  });

  it('Worker 不可用时 fail closed 返回 unsupported', async () => {
    const executor = new QuickJsWorkerExecutor();
    const result = await executor.execute({
      source: '1',
      path: 'scripts/a.js',
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(-1);
    expect(result.error?.reason).toBe('unsupported');
  });

  it('Worker 创建抛错返回 unsupported', async () => {
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => {
        throw new Error('blocked by CSP');
      },
    });

    const result = await executor.execute({ source: '1', path: 'scripts/a.js' });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('unsupported');
    expect(result.error?.message).toContain('blocked by CSP');
  });

  it('Worker onerror / 消息反序列化失败返回 unsupported 并终止 Worker', async () => {
    const fakeError = new FakeWorker();
    const executor1 = new QuickJsWorkerExecutor({
      createWorker: () => fakeError as unknown as Worker,
    });
    const pending1 = executor1.execute({ source: '1', path: 'scripts/a.js' });
    fakeError.emitError('load failed');
    const result1 = await pending1;
    expect(result1.error?.reason).toBe('unsupported');
    expect(result1.error?.message).toContain('load failed');
    expect(fakeError.terminated).toBe(true);

    const fakeMessageError = new FakeWorker();
    const executor2 = new QuickJsWorkerExecutor({
      createWorker: () => fakeMessageError as unknown as Worker,
    });
    const pending2 = executor2.execute({ source: '1', path: 'scripts/a.js' });
    fakeMessageError.onmessageerror?.({} as MessageEvent);
    const result2 = await pending2;
    expect(result2.error?.reason).toBe('unsupported');
    expect(fakeMessageError.terminated).toBe(true);
  });

  it('postMessage 抛错返回 unsupported', async () => {
    const fake = new FakeWorker();
    fake.postMessage = () => {
      throw new Error('clone failed');
    };
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    });

    const result = await executor.execute({ source: '1', path: 'scripts/a.js' });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('unsupported');
    expect(result.error?.message).toContain('clone failed');
  });

  it('WebAssembly 不可用时返回 unsupported', async () => {
    const original = globalThis.WebAssembly;
    vi.stubGlobal('WebAssembly', undefined);
    try {
      const executor = new QuickJsWorkerExecutor({
        createWorker: () => new FakeWorker() as unknown as Worker,
      });
      const result = await executor.execute({ source: '1', path: 'scripts/a.js' });
      expect(result.ok).toBe(false);
      expect(result.error?.reason).toBe('unsupported');
      expect(result.error?.message).toContain('WebAssembly');
    } finally {
      vi.stubGlobal('WebAssembly', original);
    }
  });

  it('忽略非法 Worker 消息并等待后续合法结果', async () => {
    const fake = new FakeWorker({
      onPost: (_message, worker) => {
        worker.onmessage?.({ data: null } as unknown as MessageEvent<WorkerResultMessage>);
        worker.onmessage?.({
          data: { type: 'other' },
        } as unknown as MessageEvent<WorkerResultMessage>);
        queueMicrotask(() => worker.respond(okResult));
      },
    });
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    });

    const result = await executor.execute({ source: '1', path: 'scripts/a.js' });

    expect(result).toEqual(okResult);
  });

  it('terminate 抛错不影响结果返回', async () => {
    const fake = new FakeWorker({
      onPost: (_message, worker) => {
        queueMicrotask(() => worker.respond(okResult));
      },
    });
    fake.terminate = () => {
      throw new Error('terminate failed');
    };
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    });

    const result = await executor.execute({ source: '1', path: 'scripts/a.js' });

    expect(result).toEqual(okResult);
  });

  it('createScriptExecutor 返回 QuickJsWorkerExecutor', () => {
    expect(createScriptExecutor()).toBeInstanceOf(QuickJsWorkerExecutor);
  });

  it('全局 Worker 可用时使用默认 Worker 工厂', async () => {
    class StubWorker extends FakeWorker {
      constructor(_url: URL, _options?: WorkerOptions) {
        super({
          onPost: (_message, worker) => {
            queueMicrotask(() => worker.respond(okResult));
          },
        });
      }
    }
    vi.stubGlobal('Worker', StubWorker);
    try {
      const executor = new QuickJsWorkerExecutor();
      const result = await executor.execute({ source: '1', path: 'scripts/a.js' });
      expect(result).toEqual(okResult);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Worker 重复回传消息时只结算一次', async () => {
    const fake = new FakeWorker({
      onPost: (_message, worker) => {
        queueMicrotask(() => {
          worker.respond(okResult);
          worker.respond({ ...okResult, stdout: 'second\n' });
        });
      },
    });
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    });

    const result = await executor.execute({ source: '1', path: 'scripts/a.js' });

    expect(result.stdout).toBe('hi\n');
  });

  it('Worker onerror 无 message 时仍返回 unsupported', async () => {
    const fake = new FakeWorker();
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => fake as unknown as Worker,
    });
    const pending = executor.execute({ source: '1', path: 'scripts/a.js' });
    fake.onerror?.({} as ErrorEvent);
    const result = await pending;
    expect(result.error?.reason).toBe('unsupported');
  });

  it('非 Error 异常也会转换为 unsupported', async () => {
    const executor = new QuickJsWorkerExecutor({
      createWorker: () => {
        throw 'blocked';
      },
    });
    const result = await executor.execute({ source: '1', path: 'scripts/a.js' });
    expect(result.error?.reason).toBe('unsupported');
    expect(result.error?.message).toContain('blocked');
  });

  it('非法请求在创建 Worker 前返回 invalid-script', async () => {
    const factory = vi.fn();
    const executor = new QuickJsWorkerExecutor({
      createWorker: factory,
    });

    const result = await executor.execute({ source: '1', path: 'scripts/run.py' });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('invalid-script');
    expect(factory).not.toHaveBeenCalled();
  });
});

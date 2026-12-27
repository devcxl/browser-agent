import { describe, expect, it } from 'vitest';
import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import { executeNormalizedScript } from '../quickjs-core';
import type { NormalizedScriptRequest } from '../validation';

function makeHandle() {
  return { dispose: () => undefined };
}

function request(overrides: Partial<NormalizedScriptRequest> = {}): NormalizedScriptRequest {
  return {
    source: '1',
    path: 'scripts/a.js',
    isModule: false,
    args: [],
    stdin: '',
    timeoutMs: 1000,
    ...overrides,
  };
}

interface MockModuleOptions {
  bootstrapResult?: () => unknown;
  evalResult?: () => unknown;
  newContextError?: unknown;
  onMainEval?: (interruptHandler: () => boolean) => unknown;
}

function makeMockModule(options: MockModuleOptions = {}): QuickJSWASMModule {
  let interruptHandler = () => false;
  const context = {
    newObject: () => makeHandle(),
    newFunction: () => makeHandle(),
    defineProp: () => undefined,
    newArray: () => makeHandle(),
    newString: () => makeHandle(),
    setProp: () => undefined,
    evalCode: (code: string) => {
      if (code.includes('Object.freeze(args)')) {
        return options.bootstrapResult ? options.bootstrapResult() : { value: makeHandle() };
      }
      if (options.onMainEval) {
        return options.onMainEval(interruptHandler);
      }
      return options.evalResult ? options.evalResult() : { value: makeHandle() };
    },
    dump: () => undefined,
    getString: () => '',
    dispose: () => undefined,
  };

  const runtime = {
    setModuleLoader: () => undefined,
    newContext: () => {
      if (options.newContextError !== undefined) throw options.newContextError;
      return context;
    },
    dispose: () => undefined,
  };

  return {
    newRuntime: (runtimeOptions: { interruptHandler?: () => boolean }) => {
      if (runtimeOptions?.interruptHandler) interruptHandler = runtimeOptions.interruptHandler;
      return runtime;
    },
  } as unknown as QuickJSWASMModule;
}

describe('quickjs-core 分支覆盖', () => {
  it('bootstrap evalCode 返回 error 时释放错误句柄', () => {
    let disposed = 0;
    const module = makeMockModule({
      bootstrapResult: () => ({
        error: {
          dispose: () => {
            disposed++;
          },
        },
      }),
    });
    const result = executeNormalizedScript(module, request());
    expect(result.ok).toBe(true);
    expect(disposed).toBe(1);
  });

  it('bootstrap evalCode 返回 value=undefined 且无 error 时不释放', () => {
    const module = makeMockModule({
      bootstrapResult: () => ({ value: undefined }),
    });
    const result = executeNormalizedScript(module, request());
    expect(result.ok).toBe(true);
  });

  it('主脚本成功但 value 缺失时直接返回成功', () => {
    let disposed = 0;
    const module = makeMockModule({
      evalResult: () => ({
        value: undefined,
        dispose: () => {
          disposed++;
        },
      }),
    });
    const result = executeNormalizedScript(module, request());
    expect(result.ok).toBe(true);
    expect(disposed).toBe(0);
  });

  it('宿主抛出非 Error 值时转换为 runtime 错误并保留文本', () => {
    const module = makeMockModule({ newContextError: 'host string failure' });
    const result = executeNormalizedScript(module, request());
    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('runtime');
    expect(result.error?.message).toBe('host string failure');
  });

  it('宿主异常发生时已超时则返回 timeout 与超时文案', () => {
    const startedAt = Date.now() - 10_000;
    const module = makeMockModule({
      onMainEval: (interruptHandler) => {
        // 触发中断处理器：deadline 已过期，timedOut 置位后宿主抛出异常
        interruptHandler();
        throw new Error('host failure after timeout');
      },
    });
    const result = executeNormalizedScript(module, request({ timeoutMs: 50 }), startedAt);
    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
    expect(result.error?.message).toBe('脚本执行超时（50ms）');
  });
});

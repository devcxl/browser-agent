import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import type { WorkerResultMessage, WorkerRunMessage } from '../types';
import { loadTestQuickJsModule } from './helpers/quickjs-test-module';

const mocks = vi.hoisted(() => ({ loadQuickJsModule: vi.fn() }));
vi.mock('../quickjs-module-browser', () => ({
  loadQuickJsModule: mocks.loadQuickJsModule,
}));

interface FakeScope {
  onmessage: ((event: MessageEvent<WorkerRunMessage>) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
}

let scope: FakeScope;
let realModule: QuickJSWASMModule;

beforeAll(async () => {
  realModule = await loadTestQuickJsModule();
  scope = { onmessage: null, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.resetModules();
  await import('../quickjs-worker');
}, 30_000);

beforeEach(() => {
  scope.postMessage.mockClear();
  mocks.loadQuickJsModule.mockReset();
});

function send(data: unknown): void {
  scope.onmessage?.({ data } as MessageEvent<WorkerRunMessage>);
}

async function waitForResult(): Promise<WorkerResultMessage> {
  await vi.waitFor(() => expect(scope.postMessage).toHaveBeenCalled());
  return scope.postMessage.mock.calls[0]?.[0] as WorkerResultMessage;
}

describe('quickjs-worker 消息桥', () => {
  it('执行合法脚本并回传结果', async () => {
    mocks.loadQuickJsModule.mockResolvedValue(realModule);
    send({
      type: 'run',
      request: { source: `console.log('worker', 2)`, path: 'scripts/w.js' },
    });
    const message = await waitForResult();
    expect(message.type).toBe('result');
    expect(message.result.ok).toBe(true);
    expect(message.result.stdout).toBe('worker 2\n');
  });

  it('非法请求直接返回 invalid-script，不加载 QuickJS', async () => {
    send({ type: 'run', request: { source: '1', path: 'scripts/bad.py' } });
    const message = await waitForResult();
    expect(message.result.error?.reason).toBe('invalid-script');
    expect(mocks.loadQuickJsModule).not.toHaveBeenCalled();
  });

  it('忽略非 run 消息', async () => {
    send({ type: 'other' });
    send(null);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(scope.postMessage).not.toHaveBeenCalled();
  });

  it('QuickJS 模块加载失败返回 unsupported（fail closed）', async () => {
    mocks.loadQuickJsModule.mockRejectedValue(new Error('wasm instantiate failed'));
    send({ type: 'run', request: { source: '1', path: 'scripts/w.js' } });
    const message = await waitForResult();
    expect(message.result.ok).toBe(false);
    expect(message.result.error?.reason).toBe('unsupported');
    expect(message.result.error?.message).toContain('wasm instantiate failed');
  });

  it('模块加载失败按阶段分类为 unsupported，不依赖错误文案正则', async () => {
    mocks.loadQuickJsModule.mockRejectedValue(new Error('network down'));
    send({ type: 'run', request: { source: '1', path: 'scripts/w.js' } });
    const message = await waitForResult();
    expect(message.result.error?.reason).toBe('unsupported');
    expect(message.result.error?.message).toContain('network down');
  });

  it('QuickJS 模块加载抛出非 Error 值时返回 unsupported', async () => {
    mocks.loadQuickJsModule.mockRejectedValue('wasm unavailable');
    send({ type: 'run', request: { source: '1', path: 'scripts/w.js' } });
    const message = await waitForResult();
    expect(message.result.ok).toBe(false);
    expect(message.result.error?.reason).toBe('unsupported');
    expect(message.result.error?.message).toContain('wasm unavailable');
  });

  it('执行期内部异常返回 runtime', async () => {
    const broken = {
      newRuntime: () => {
        throw new Error('boom');
      },
    } as unknown as QuickJSWASMModule;
    mocks.loadQuickJsModule.mockResolvedValue(broken);
    send({ type: 'run', request: { source: '1', path: 'scripts/w.js' } });
    const message = await waitForResult();
    expect(message.result.ok).toBe(false);
    expect(message.result.error?.reason).toBe('runtime');
    expect(message.result.error?.message).toContain('boom');
  });
});

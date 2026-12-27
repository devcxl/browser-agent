import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickJSAsyncWASMModule } from 'quickjs-emscripten-core';
import type {
  CodeModeHostResultMessage,
  CodeModeHostToWorkerMessage,
  CodeModeWorkerToHostMessage,
} from '../types';
import { loadCodeModeTestModule } from './helpers/code-mode-test-module';

const mocks = vi.hoisted(() => ({ loadCodeModeModule: vi.fn() }));
vi.mock('../quickjs-module-browser', () => ({
  loadCodeModeModule: mocks.loadCodeModeModule,
}));

interface FakeScope {
  onmessage: ((event: MessageEvent<CodeModeHostToWorkerMessage>) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
}

let scope: FakeScope;
let realModule: QuickJSAsyncWASMModule;

beforeAll(async () => {
  realModule = await loadCodeModeTestModule();
  scope = { onmessage: null, postMessage: vi.fn() };
  vi.stubGlobal('self', scope);
  vi.resetModules();
  await import('../worker');
}, 30_000);

beforeEach(() => {
  scope.postMessage.mockClear();
  mocks.loadCodeModeModule.mockReset();
});

function send(data: unknown): void {
  scope.onmessage?.({ data } as MessageEvent<CodeModeHostToWorkerMessage>);
}

function posted(): CodeModeWorkerToHostMessage[] {
  return scope.postMessage.mock.calls.map((call) => call[0] as CodeModeWorkerToHostMessage);
}

async function waitForMessage<T extends CodeModeWorkerToHostMessage>(
  predicate: (message: CodeModeWorkerToHostMessage) => boolean,
  timeout = 5000,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const found = posted().find(predicate);
    if (found) return found as T;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待 worker 消息超时');
}

async function runWithHost(
  request: { source: string; timeoutMs?: number; toolNames: string[] },
  handler: (name: string, argsJson: string) => string,
): Promise<CodeModeWorkerToHostMessage> {
  send({ type: 'run', request: { timeoutMs: 5000, ...request } });
  for (let i = 0; i < 100; i += 1) {
    const hostCall = posted().find((m) => m.type === 'host-call');
    const result = posted().find((m) => m.type === 'result');
    if (result) return result;
    if (hostCall && hostCall.type === 'host-call') {
      const alreadyHandled = handledIds.has(hostCall.callId);
      if (!alreadyHandled) {
        handledIds.add(hostCall.callId);
        send({
          type: 'host-result',
          callId: hostCall.callId,
          payload: handler(hostCall.name, hostCall.argsJson),
        } satisfies CodeModeHostResultMessage);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待 worker 结果超时');
}

const handledIds = new Set<number>();

beforeEach(() => {
  handledIds.clear();
});

describe('Code Mode Worker 消息桥', () => {
  it('执行脚本并通过 host-call/host-result 桥接工具调用', async () => {
    mocks.loadCodeModeModule.mockResolvedValue(realModule);
    const message = await runWithHost(
      {
        source: `const data = await tools.tab_search({ query: 'x' }); console.log(data.items.join(',')); return data.total;`,
        toolNames: ['tab_search'],
      },
      (name, argsJson) => {
        expect(name).toBe('tab_search');
        expect(JSON.parse(argsJson)).toEqual({ query: 'x' });
        return JSON.stringify({ ok: true, result: { items: ['a', 'b'], total: 2 } });
      },
    );

    expect(message.type).toBe('result');
    if (message.type !== 'result') return;
    expect(message.result.ok).toBe(true);
    expect(message.result.stdout).toBe('a,b\n');
    expect(message.result.result).toBe(2);
    expect(message.result.toolCalls).toHaveLength(1);
  });

  it('非法请求直接返回 invalid-script，不加载 QuickJS', async () => {
    send({ type: 'run', request: { source: '', timeoutMs: 1000, toolNames: [] } });
    const message = await waitForMessage((m) => m.type === 'result');
    expect(message.type).toBe('result');
    if (message.type === 'result') expect(message.result.error?.reason).toBe('invalid-script');
    expect(mocks.loadCodeModeModule).not.toHaveBeenCalled();
  });

  it('QuickJS 模块加载失败返回 unsupported（fail closed）', async () => {
    mocks.loadCodeModeModule.mockRejectedValue(new Error('wasm instantiate failed'));
    send({
      type: 'run',
      request: { source: '1', timeoutMs: 1000, toolNames: [] },
    });
    const message = await waitForMessage((m) => m.type === 'result');
    expect(message.type).toBe('result');
    if (message.type === 'result') {
      expect(message.result.ok).toBe(false);
      expect(message.result.error?.reason).toBe('unsupported');
      expect(message.result.error?.message).toContain('wasm instantiate failed');
    }
  });

  it('忽略非 run 消息与未知 callId 的 host-result', async () => {
    send({ type: 'other' });
    send(null);
    send({ type: 'host-result', callId: 999, payload: '{}' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scope.postMessage).not.toHaveBeenCalled();
  });
});

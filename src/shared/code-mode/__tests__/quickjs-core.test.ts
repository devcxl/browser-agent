import { beforeAll, describe, expect, it } from 'vitest';
import type { QuickJSAsyncWASMModule } from 'quickjs-emscripten-core';
import { executeCodeModeScript } from '../quickjs-core';
import { MAX_CODE_MODE_TOOL_CALLS } from '../types';
import { loadCodeModeTestModule } from './helpers/code-mode-test-module';

let quickjs: QuickJSAsyncWASMModule;

beforeAll(async () => {
  quickjs = await loadCodeModeTestModule();
}, 30_000);

function hostOk(result: unknown): string {
  return JSON.stringify({ ok: true, result });
}

function hostError(code: string, error: string): string {
  return JSON.stringify({ ok: false, code, error });
}

describe('Code Mode QuickJS asyncify 执行核心', () => {
  it('执行脚本、映射 console 输出并返回脚本 return 值', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `console.log('hello', 42); console.warn('warn'); console.error('err'); return { total: 3 };`,
        timeoutMs: 5000,
        toolNames: [],
      },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('hello 42\n');
    expect(result.stderr).toBe('warn\nerr\n');
    expect(result.result).toEqual({ total: 3 });
    expect(result.toolCalls).toEqual([]);
  });

  it('同步调用 tools.<name> 与 await 调用都能桥接宿主结果并记录概况', async () => {
    const calls: Array<{ name: string; args: unknown }> = [];
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `
          const first = tools.tab_search({ query: 'a' });
          const second = await tools.tab_search({ query: 'b' });
          console.log(first.total + second.total);
          return [first.total, second.total];
        `,
        timeoutMs: 5000,
        toolNames: ['tab_search'],
      },
      async (name, argsJson) => {
        calls.push({ name, args: JSON.parse(argsJson) });
        await new Promise((resolve) => setTimeout(resolve, 5));
        const query = (JSON.parse(argsJson) as { query: string }).query;
        return hostOk({ total: query === 'a' ? 1 : 2 });
      },
    );

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('3\n');
    expect(result.result).toEqual([1, 2]);
    expect(calls).toEqual([
      { name: 'tab_search', args: { query: 'a' } },
      { name: 'tab_search', args: { query: 'b' } },
    ]);
    expect(result.toolCalls).toHaveLength(2);
    expect(result.toolCalls.every((call) => call.name === 'tab_search' && call.ok)).toBe(true);
  });

  it('工具错误抛出带 code 的 Error，未捕获时分类为 runtime 并保留错误码', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `tools.page_snapshot({});`,
        timeoutMs: 5000,
        toolNames: ['page_snapshot'],
      },
      async () => hostError('requires-manual-call', '需要确认'),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('runtime');
    expect(result.error?.message).toContain('requires-manual-call');
    expect(result.error?.message).toContain('需要确认');
    expect(result.toolCalls).toEqual([
      { name: 'page_snapshot', ok: false, elapsedMs: expect.any(Number) },
    ]);
  });

  it('脚本可捕获工具错误并继续执行', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `
          try {
            tools.page_snapshot({});
          } catch (error) {
            console.log('caught', error.code);
          }
          return 'done';
        `,
        timeoutMs: 5000,
        toolNames: ['page_snapshot'],
      },
      async () => hostError('requires-manual-call', '需要确认'),
    );

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('caught requires-manual-call\n');
    expect(result.result).toBe('done');
  });

  it('桥接调用次数超过上限时返回 limit 错误', async () => {
    let hostCalls = 0;
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `
          for (let i = 0; i < ${MAX_CODE_MODE_TOOL_CALLS + 1}; i += 1) {
            tools.time_get({});
          }
        `,
        timeoutMs: 5000,
        toolNames: ['time_get'],
      },
      async () => {
        hostCalls += 1;
        return hostOk(1);
      },
    );

    expect(hostCalls).toBe(MAX_CODE_MODE_TOOL_CALLS);
    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('limit');
    expect(result.toolCalls).toHaveLength(MAX_CODE_MODE_TOOL_CALLS);
  });

  it('语法错误分类为 syntax', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      { source: 'const = ;', timeoutMs: 5000, toolNames: [] },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('syntax');
  });

  it('死循环按超时中断并返回 timeout', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      { source: 'while (true) {}', timeoutMs: 50, toolNames: [] },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
  }, 10_000);

  it('永不 resolve 的 Promise 在超时后返回 timeout', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      { source: 'await new Promise(() => {});', timeoutMs: 60, toolNames: [] },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
  }, 10_000);

  it('沙箱只暴露 tools 与 console，不暴露网络/扩展 API/模块解析', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `
          console.log(typeof fetch, typeof XMLHttpRequest, typeof require);
          console.log(typeof browser, typeof chrome, typeof document, typeof window);
          console.log(typeof __codeModeHostCall, Object.isFrozen(tools), typeof tools.tab_search);
        `,
        timeoutMs: 5000,
        toolNames: ['tab_search'],
      },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe(
      'undefined undefined undefined\n' +
        'undefined undefined undefined undefined\n' +
        'undefined true function\n',
    );
  });

  it('tools 对象与属性不可被脚本覆盖', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      {
        source: `
          const original = tools;
          try { tools = {}; } catch (error) { console.log('assign', error.name); }
          tools.tab_search = null;
          console.log(tools === original, typeof tools.tab_search);
        `,
        timeoutMs: 5000,
        toolNames: ['tab_search'],
      },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('true function\n');
  });

  it('不合法请求返回 invalid-script', async () => {
    const result = await executeCodeModeScript(
      quickjs,
      { source: '', timeoutMs: 5000, toolNames: [] },
      async () => hostOk(null),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('invalid-script');
  });
});

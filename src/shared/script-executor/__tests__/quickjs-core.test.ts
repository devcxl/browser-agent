import { beforeAll, describe, expect, it } from 'vitest';
import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import { executeQuickJsScript } from '../quickjs-core';
import { loadTestQuickJsModule } from './helpers/quickjs-test-module';

let quickjs: QuickJSWASMModule;

beforeAll(async () => {
  quickjs = await loadTestQuickJsModule();
}, 30_000);

describe('QuickJS 脚本执行核心', () => {
  it('执行脚本并映射 console 输出到 stdout/stderr', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `console.log('hello', 42); console.warn('warn'); console.error('err');`,
      path: 'scripts/demo.js',
    });

    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('hello 42\n');
    expect(result.stderr).toBe('warn\nerr\n');
    expect(result.error).toBeUndefined();
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('只读注入 args 与 stdin', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `
        console.log(args.join('|'));
        console.log(stdin);
        console.log(Object.isFrozen(args));
        args = ['x'];
        console.log(args.length);
      `,
      path: 'scripts/args.js',
      args: ['a', 'b'],
      stdin: 'input text',
    });

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('a|b\ninput text\ntrue\n2\n');
  });

  it('语法错误分类为 syntax', () => {
    const result = executeQuickJsScript(quickjs, {
      source: 'const = ;',
      path: 'scripts/broken.js',
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(-1);
    expect(result.error?.reason).toBe('syntax');
  });

  it('运行时错误分类为 runtime 且保留已有输出', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `console.log('before'); throw new Error('boom');`,
      path: 'scripts/throw.js',
    });

    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(-1);
    expect(result.stdout).toBe('before\n');
    expect(result.error?.reason).toBe('runtime');
    expect(result.error?.message).toContain('boom');
  });

  it('沙箱不暴露网络/文件系统/扩展 API/DOM/定时器', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `
        console.log(typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof require);
        console.log(typeof process, typeof browser, typeof chrome, typeof document, typeof window);
        console.log(typeof setTimeout, typeof setInterval, typeof Deno, typeof Bun);
      `,
      path: 'scripts/sandbox.js',
    });

    expect(result.ok).toBe(true);
    expect(result.stdout).toBe(
      'undefined undefined undefined undefined\n' +
        'undefined undefined undefined undefined undefined\n' +
        'undefined undefined undefined undefined\n',
    );
  });

  it('.mjs 中 import 返回结构化 unsupported 错误', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `import x from './other.mjs'; console.log(x);`,
      path: 'scripts/mod.mjs',
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('unsupported');
  });

  it('require 调用返回结构化 unsupported 错误', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `const fs = require('fs');`,
      path: 'scripts/req.mjs',
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('unsupported');
  });

  it('超时中断死循环并返回 timeout', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `while (true) {}`,
      path: 'scripts/loop.js',
      timeoutMs: 50,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('timeout');
    expect(result.elapsedMs).toBeLessThan(2000);
  });

  it('内存超限返回 memory', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `const chunks = []; while (true) { chunks.push(new Uint8Array(1024 * 1024).fill(1)); }`,
      path: 'scripts/mem.js',
      timeoutMs: 3000,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('memory');
  });

  it('栈溢出返回 runtime', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `function f() { return f(); } f();`,
      path: 'scripts/stack.js',
    });

    expect(result.ok).toBe(false);
    expect(result.error?.reason).toBe('runtime');
  });

  it('stdout 超过 256KB 时截断并标记 truncated，不影响成功', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `const s = 'x'.repeat(1024); for (let i = 0; i < 400; i++) console.log(s);`,
      path: 'scripts/out.js',
    });

    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.stdout.length).toBe(256 * 1024);
  });

  it('stderr 同样按 256KB 截断', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `const s = 'e'.repeat(1024); for (let i = 0; i < 400; i++) console.error(s);`,
      path: 'scripts/err.js',
    });

    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.stderr.length).toBe(256 * 1024);
  });

  it('非法路径/超限输入返回 invalid-script', () => {
    expect(
      executeQuickJsScript(quickjs, { source: '1', path: 'scripts/run.py' }).error?.reason,
    ).toBe('invalid-script');

    expect(
      executeQuickJsScript(quickjs, {
        source: '1',
        path: 'scripts/a.js',
        args: Array.from({ length: 33 }, () => 'a'),
      }).error?.reason,
    ).toBe('invalid-script');

    expect(
      executeQuickJsScript(quickjs, {
        source: '1',
        path: 'scripts/a.js',
        stdin: 'x'.repeat(64 * 1024 + 1),
      }).error?.reason,
    ).toBe('invalid-script');
  });

  it('抛出非 Error 值时的错误读取与分类', () => {
    const plain = executeQuickJsScript(quickjs, {
      source: `throw 'plain failure';`,
      path: 'scripts/throw-string.js',
    });
    expect(plain.ok).toBe(false);
    expect(plain.error?.reason).toBe('runtime');
    expect(plain.error?.message).toBe('plain failure');

    const empty = executeQuickJsScript(quickjs, {
      source: `throw undefined;`,
      path: 'scripts/throw-undef.js',
    });
    expect(empty.ok).toBe(false);
    expect(empty.error?.reason).toBe('runtime');

    const custom = executeQuickJsScript(quickjs, {
      source: `throw { name: 'Custom', message: 'Custom: detail' };`,
      path: 'scripts/throw-custom.js',
    });
    expect(custom.ok).toBe(false);
    expect(custom.error?.message).toBe('Custom: detail');

    const customNonString = executeQuickJsScript(quickjs, {
      source: `throw { name: 'Custom', message: 123 };`,
      path: 'scripts/throw-custom2.js',
    });
    expect(customNonString.ok).toBe(false);
    expect(customNonString.error?.message).toContain('Custom:');

    const syntaxInMessage = executeQuickJsScript(quickjs, {
      source: `throw { message: 'SyntaxError: fake' };`,
      path: 'scripts/throw-syntax-msg.js',
    });
    expect(syntaxInMessage.ok).toBe(false);
    expect(syntaxInMessage.error?.reason).toBe('syntax');
  });

  it('console 格式化对象/undefined/null/布尔值', () => {
    const result = executeQuickJsScript(quickjs, {
      source: `console.log({ a: 1 }, undefined, null, true);`,
      path: 'scripts/format.js',
    });
    expect(result.ok).toBe(true);
    expect(result.stdout).toBe('{"a":1} undefined null true\n');
  });

  it('宿主侧内存错误与内部异常转换为结构化结果并忽略清理异常', () => {
    const makeBrokenModule = (options: {
      newContextError?: string;
      disposeError?: boolean;
    }): QuickJSWASMModule =>
      ({
        newRuntime: () => ({
          setModuleLoader: () => {},
          newContext: () => {
            if (options.newContextError) throw new Error(options.newContextError);
            return {
              newObject: () => ({ dispose: () => {} }),
              dispose: () => {
                if (options.disposeError) throw new Error('context dispose failed');
              },
            };
          },
          dispose: () => {
            if (options.disposeError) throw new Error('runtime dispose failed');
          },
        }),
      }) as unknown as QuickJSWASMModule;

    const oom = executeQuickJsScript(makeBrokenModule({ newContextError: 'out of memory' }), {
      source: '1',
      path: 'scripts/a.js',
    });
    expect(oom.error?.reason).toBe('memory');

    const runtimeErr = executeQuickJsScript(
      makeBrokenModule({ newContextError: 'boom', disposeError: true }),
      { source: '1', path: 'scripts/a.js' },
    );
    expect(runtimeErr.ok).toBe(false);
    expect(runtimeErr.error?.reason).toBe('runtime');
    expect(runtimeErr.error?.message).toContain('boom');

    const cleanupOnly = executeQuickJsScript(makeBrokenModule({ disposeError: true }), {
      source: '1',
      path: 'scripts/a.js',
    });
    expect(cleanupOnly).toBeDefined();
  });

  it('timeoutMs 超过上限时限制为 60s，非法值返回 invalid-script', () => {
    expect(
      executeQuickJsScript(quickjs, { source: '1', path: 'scripts/a.js', timeoutMs: 0 }).error
        ?.reason,
    ).toBe('invalid-script');
    const result = executeQuickJsScript(quickjs, {
      source: 'console.log(1)',
      path: 'scripts/a.js',
      timeoutMs: 999_999,
    });
    expect(result.ok).toBe(true);
  });
});

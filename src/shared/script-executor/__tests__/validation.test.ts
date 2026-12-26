import { describe, expect, it } from 'vitest';
import { validateScriptRequest } from '../validation';

describe('validateScriptRequest', () => {
  it('默认归一化：script.js、非模块、空 args/stdin、10s 超时', () => {
    const result = validateScriptRequest({ source: '1' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request).toMatchObject({
      source: '1',
      path: 'script.js',
      isModule: false,
      args: [],
      stdin: '',
      timeoutMs: 10_000,
    });
  });

  it('识别 .mjs 模块并限制最大 60s 超时', () => {
    const result = validateScriptRequest({
      source: '1',
      path: 'scripts/a.mjs',
      args: ['x', 'y'],
      stdin: 'input',
      timeoutMs: 120_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request.isModule).toBe(true);
    expect(result.request.args).toEqual(['x', 'y']);
    expect(result.request.stdin).toBe('input');
    expect(result.request.timeoutMs).toBe(60_000);
  });

  it.each([
    ['请求不是对象', null],
    ['source 不是字符串', { source: 1 }],
    ['路径为空', { source: '1', path: '' }],
    ['路径不是字符串', { source: '1', path: 123 }],
    ['路径扩展名不支持', { source: '1', path: 'scripts/a.py' }],
    ['args 不是数组', { source: '1', args: 'a' }],
    ['args 元素不是字符串', { source: '1', args: [1] }],
    ['args 超过 32 个', { source: '1', args: Array.from({ length: 33 }, () => 'a') }],
    ['args 总长度超过 4KB', { source: '1', args: ['x'.repeat(4097)] }],
    ['stdin 不是字符串', { source: '1', stdin: 1 }],
    ['stdin 超过 64KB', { source: '1', stdin: 'x'.repeat(64 * 1024 + 1) }],
    ['timeoutMs 非数字', { source: '1', timeoutMs: '1000' }],
    ['timeoutMs 为 0', { source: '1', timeoutMs: 0 }],
    ['timeoutMs 为 NaN', { source: '1', timeoutMs: Number.NaN }],
    ['signal 非法', { source: '1', signal: 'x' }],
  ])('%s -> invalid-script', (_name, input) => {
    const result = validateScriptRequest(input as never);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.result.ok).toBe(false);
    expect(result.result.exitCode).toBe(-1);
    expect(result.result.error?.reason).toBe('invalid-script');
  });
});

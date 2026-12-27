import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CODE_MODE_TIMEOUT_MS,
  MAX_CODE_MODE_SOURCE_BYTES,
  MAX_CODE_MODE_TIMEOUT_MS,
} from '../types';
import { validateCodeModeInput, validateCodeModeWorkerRequest } from '../validation';

describe('Code Mode 输入校验', () => {
  it('接受合法代码并使用默认超时', () => {
    expect(validateCodeModeInput({ code: 'return 1;' })).toEqual({
      ok: true,
      source: 'return 1;',
      timeoutMs: DEFAULT_CODE_MODE_TIMEOUT_MS,
    });
  });

  it('超时超过上限时截断到最大值', () => {
    expect(validateCodeModeInput({ code: '1', timeoutMs: 999_999 })).toEqual({
      ok: true,
      source: '1',
      timeoutMs: MAX_CODE_MODE_TIMEOUT_MS,
    });
  });

  it.each([
    [{ code: undefined }, 'code 必须是字符串'],
    [{ code: '   ' }, 'code 不能为空'],
    [{ code: 'x'.repeat(MAX_CODE_MODE_SOURCE_BYTES + 1) }, 'code 不能超过'],
    [{ code: '1', timeoutMs: 0 }, 'timeoutMs 必须是正数'],
    [{ code: '1', timeoutMs: Number.NaN }, 'timeoutMs 必须是正数'],
    [{ code: '1', timeoutMs: '10' }, 'timeoutMs 必须是正数'],
  ])('非法输入返回明确错误：%o', (input, message) => {
    const result = validateCodeModeInput(input as { code?: unknown; timeoutMs?: unknown });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });

  it('worker 请求校验：规范化 toolNames 并去重', () => {
    const result = validateCodeModeWorkerRequest({
      source: '1',
      timeoutMs: 100,
      toolNames: ['tab_search', 'tab_search', 'page_snapshot'],
    });
    expect(result).toEqual({
      ok: true,
      request: {
        source: '1',
        timeoutMs: 100,
        toolNames: ['tab_search', 'page_snapshot'],
      },
    });
  });

  it.each([
    [null, '执行请求无效'],
    [{ source: '1', toolNames: 'x' }, 'toolNames 必须是字符串数组'],
    [{ source: '1', toolNames: [1] }, 'toolNames 必须是字符串数组'],
    [{ source: '1', toolNames: ['  '] }, 'toolNames 必须是字符串数组'],
  ])('worker 请求非法：%o', (input, message) => {
    const result = validateCodeModeWorkerRequest(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });
});

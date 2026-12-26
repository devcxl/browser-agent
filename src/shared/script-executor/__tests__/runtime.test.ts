import { afterEach, describe, expect, it } from 'vitest';
import { getScriptExecutor, setScriptExecutor } from '../runtime';
import type { ScriptExecutor } from '../types';

afterEach(() => {
  setScriptExecutor(undefined);
});

describe('脚本执行器运行时单例', () => {
  it('默认返回同一个 QuickJsWorkerExecutor 实例', () => {
    const first = getScriptExecutor();
    const second = getScriptExecutor();
    expect(first).toBe(second);
  });

  it('支持注入自定义执行器', () => {
    const fake: ScriptExecutor = {
      execute: async () => ({
        ok: true,
        exitCode: 0,
        stdout: '',
        stderr: '',
        elapsedMs: 0,
      }),
    };
    setScriptExecutor(fake);
    expect(getScriptExecutor()).toBe(fake);
    setScriptExecutor(undefined);
    expect(getScriptExecutor()).not.toBe(fake);
  });
});

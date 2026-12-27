import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@/shared/types';
import {
  setCodeModeExecutor,
  type CodeModeExecutionRequest,
  type CodeModeExecutionResult,
  type CodeModeExecutor,
  type CodeModeToolBridgeResult,
} from '@/shared/code-mode';
import { createCodeRunTool } from '../code-run-tool';

function tool(overrides: Partial<ToolDefinition> & Pick<ToolDefinition, 'name'>): ToolDefinition {
  return {
    description: `${overrides.name} 描述`,
    schema: { type: 'object', properties: {} },
    category: 'tabs',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn(async () => ({ success: true, data: null })),
    ...overrides,
  };
}

function okExecution(overrides: Partial<CodeModeExecutionResult> = {}): CodeModeExecutionResult {
  return {
    ok: true,
    exitCode: 0,
    stdout: 'ok\n',
    stderr: '',
    elapsedMs: 1,
    toolCalls: [],
    ...overrides,
  };
}

function createFakeExecutor(
  handler?: (request: CodeModeExecutionRequest) => Promise<CodeModeExecutionResult>,
): { executor: CodeModeExecutor; requests: CodeModeExecutionRequest[] } {
  const requests: CodeModeExecutionRequest[] = [];
  const executor: CodeModeExecutor = {
    execute: vi.fn(async (request) => {
      requests.push(request);
      return handler ? handler(request) : okExecution();
    }),
  };
  return { executor, requests };
}

afterEach(() => {
  setCodeModeExecutor(undefined);
});

describe('code_run 工具', () => {
  it('工具契约符合规格：system/high/none/每次确认/sensitive', () => {
    const codeRun = createCodeRunTool({
      listCallableTools: () => [tool({ name: 'tab_search' })],
      callTool: async () => ({ ok: true, result: null }),
    });

    expect(codeRun.name).toBe('code_run');
    expect(codeRun.category).toBe('system');
    expect(codeRun.riskLevel).toBe('high');
    expect(codeRun.sideEffect).toBe('none');
    expect(codeRun.siteScoped).toBe(false);
    expect(codeRun.confirmationRequired).toBe(true);
    expect(codeRun.resultSensitivity).toBe('sensitive');
    expect(codeRun.description).toContain('tab_search');
    expect(codeRun.description).toContain('只读工具');
    expect(codeRun.schema.required).toEqual(['code']);
  });

  it('说明只列出当前可调用工具，无工具时给出明确提示', () => {
    const empty = createCodeRunTool({
      listCallableTools: () => [],
      callTool: async () => ({ ok: true, result: null }),
    });
    expect(empty.description).toContain('没有可调用的只读工具');
  });

  it('preflight 展示代码大小与可调用工具', async () => {
    const codeRun = createCodeRunTool({
      listCallableTools: () => [tool({ name: 'tab_search' }), tool({ name: 'page_snapshot' })],
      callTool: async () => ({ ok: true, result: null }),
    });
    const result = await codeRun.preflight!({ code: 'console.log(1)' });
    expect(result.affectedObjects[0]).toMatchObject({
      type: 'script',
      id: 'code_run',
      title: 'code_run · 14 字节',
    });
    expect(result.affectedObjects[0]?.reason).toContain('tab_search');
    expect(result.affectedObjects[0]?.reason).toContain('page_snapshot');
  });

  it('参数非法时返回 invalid-params 错误且不执行', async () => {
    const { executor } = createFakeExecutor();
    setCodeModeExecutor(executor);
    const codeRun = createCodeRunTool({
      listCallableTools: () => [],
      callTool: async () => ({ ok: true, result: null }),
    });

    expect(await codeRun.execute({ code: '' })).toMatchObject({
      success: false,
      reason: 'invalid-params',
    });
    expect(await codeRun.execute({ code: '1', timeoutMs: -1 })).toMatchObject({
      success: false,
      reason: 'invalid-params',
    });
    expect(executor.execute).not.toHaveBeenCalled();
  });

  it('执行时传递白名单工具、超时与中止信号，并二次校验桥接工具名', async () => {
    const callTool = vi.fn(
      async () => ({ ok: true, result: { items: [] } }) as CodeModeToolBridgeResult,
    );
    const { executor, requests } = createFakeExecutor();
    setCodeModeExecutor(executor);
    const controller = new AbortController();
    const codeRun = createCodeRunTool({
      listCallableTools: () => [tool({ name: 'tab_search' })],
      callTool,
      getAbortSignal: () => controller.signal,
    });

    const result = await codeRun.execute({ code: 'return 1', timeoutMs: 5000 });
    expect(result.success).toBe(true);
    expect(result.source).toMatchObject({ url: 'code-run://inline', title: 'code_run' });
    expect(result.data).toEqual(okExecution());
    expect(requests[0]).toMatchObject({
      source: 'return 1',
      timeoutMs: 5000,
      toolNames: ['tab_search'],
      signal: controller.signal,
    });

    const request = requests[0]!;
    expect(await request.callTool('tab_search', { query: 'x' })).toEqual({
      ok: true,
      result: { items: [] },
    });
    expect(callTool).toHaveBeenCalledWith('tab_search', { query: 'x' });
    expect(await request.callTool('tab_close', {})).toMatchObject({
      ok: false,
      code: 'unavailable-tool',
    });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('执行器抛错时返回结构化 runtime 结果', async () => {
    const { executor } = createFakeExecutor(async () => {
      throw new Error('worker exploded');
    });
    setCodeModeExecutor(executor);
    const codeRun = createCodeRunTool({
      listCallableTools: () => [],
      callTool: async () => ({ ok: true, result: null }),
    });
    const result = await codeRun.execute({ code: 'return 1' });
    expect(result.success).toBe(true);
    expect((result.data as CodeModeExecutionResult).ok).toBe(false);
    expect((result.data as CodeModeExecutionResult).error).toEqual({
      reason: 'runtime',
      message: 'worker exploded',
    });
  });

  it('执行器返回失败结果时保留结构化数据（工具本身成功返回）', async () => {
    const { executor } = createFakeExecutor(async () =>
      okExecution({ ok: false, exitCode: -1, error: { reason: 'timeout', message: '超时' } }),
    );
    setCodeModeExecutor(executor);
    const codeRun = createCodeRunTool({
      listCallableTools: () => [],
      callTool: async () => ({ ok: true, result: null }),
    });
    const result = await codeRun.execute({ code: 'while(true){}' });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      ok: false,
      error: { reason: 'timeout' },
    });
    expect(result.source?.markerNonce).toBeTruthy();
  });
});

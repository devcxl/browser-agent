import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTaskRequestHandoverTool } from '../handover-tool';
import {
  HANDOVER_TIMEOUT_MS,
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  type HandoverOutcome,
  type HandoverRequest,
} from '@/shared/types/handover';
import type { ToolResult } from '@/shared/types/tool';

/** 取出 AI SDK 工具的 execute，避免每处重复断言签名。 */
function executor(tool: ReturnType<typeof createTaskRequestHandoverTool>) {
  return async (input: unknown): Promise<ToolResult> =>
    (await tool.execute!(input as never, {} as never)) as ToolResult;
}

describe('task_request_handover 元工具', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('工具名与说明体现「只暂停、不执行浏览器动作」', () => {
    const tool = createTaskRequestHandoverTool();
    expect(TASK_REQUEST_HANDOVER_TOOL_NAME).toBe('task_request_handover');
    expect(String(tool.description)).toContain('不执行任何浏览器动作');
    expect(tool.inputSchema).toBeDefined();
  });

  it('用户完成接管后返回 completed', async () => {
    const requests: HandoverRequest[] = [];
    const tool = createTaskRequestHandoverTool({
      getCallback: () => async (request) => {
        requests.push(request);
        return 'completed';
      },
    });

    const result = await executor(tool)({
      reason: 'login',
      instructions: '请在该页面完成登录',
      tabId: 7,
    });

    expect(result).toEqual({ success: true, data: { status: 'completed' } });
    expect(requests).toEqual([{ reason: 'login', instructions: '请在该页面完成登录', tabId: 7 }]);
  });

  it('用户取消后返回结构化失败，不抛错', async () => {
    const onSettled = vi.fn();
    const tool = createTaskRequestHandoverTool({
      getCallback: () => async () => 'cancelled',
      onSettled,
    });

    const result = await executor(tool)({ reason: 'captcha', instructions: '请完成人机验证' });

    expect(result).toEqual({
      success: false,
      error: expect.stringContaining('取消'),
      data: { status: 'failed', reason: 'cancelled' },
    });
    expect(onSettled).toHaveBeenCalledWith({ status: 'failed', reason: 'cancelled' });
  });

  it('10 分钟无人处理时超时，返回结构化失败并结束等待', async () => {
    const onSettled = vi.fn();
    let receivedSignal: AbortSignal | undefined;
    const tool = createTaskRequestHandoverTool({
      // 永不 resolve：只能靠超时结束
      getCallback: () => (_request, signal) => {
        receivedSignal = signal;
        return new Promise<HandoverOutcome>(() => {});
      },
      onSettled,
    });

    const pending = executor(tool)({ reason: 'payment', instructions: '请确认支付' });
    await vi.advanceTimersByTimeAsync(HANDOVER_TIMEOUT_MS - 1);
    expect(receivedSignal?.aborted).toBe(false);
    expect(onSettled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(result.data).toEqual({ status: 'failed', reason: 'timeout' });
    expect(result.success).toBe(false);
    expect(onSettled).toHaveBeenCalledWith({ status: 'failed', reason: 'timeout' });
    // 超时后通知应用层收起接管卡
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('完成/取消后也会触发 signal，便于应用层收起卡片', async () => {
    let receivedSignal: AbortSignal | undefined;
    const tool = createTaskRequestHandoverTool({
      getCallback: () => (_request, signal) => {
        receivedSignal = signal;
        return Promise.resolve<HandoverOutcome>('completed');
      },
    });

    await executor(tool)({ reason: 'consent', instructions: '请确认授权' });
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('缺少应用层回调时立即失败，不暂停运行', async () => {
    const tool = createTaskRequestHandoverTool();
    const result = await executor(tool)({ reason: 'other', instructions: '请手动完成' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('不支持接管');
  });

  it('非法入参返回可修正错误，不调用应用层回调', async () => {
    const callback = vi.fn().mockResolvedValue('completed');
    const tool = createTaskRequestHandoverTool({ getCallback: () => callback });

    const longInstructions = await executor(tool)({
      reason: 'login',
      instructions: 'x'.repeat(301),
    });
    expect(longInstructions.success).toBe(false);
    expect(longInstructions.error).toContain('300');

    const badReason = await executor(tool)({ reason: 'password', instructions: '请输入密码' });
    expect(badReason.success).toBe(false);
    expect(badReason.error).toContain('reason');

    expect(callback).not.toHaveBeenCalled();
  });

  it('运行中止时向上抛 AbortError，不降级为普通失败', async () => {
    const controller = new AbortController();
    const tool = createTaskRequestHandoverTool({
      getCallback: () => () => new Promise<HandoverOutcome>(() => {}),
      getAbortSignal: () => controller.signal,
    });

    const pending = executor(tool)({ reason: 'login', instructions: '请登录' });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('已经中止的运行不再等待用户', async () => {
    const controller = new AbortController();
    controller.abort();
    const callback = vi.fn().mockResolvedValue('completed');
    const tool = createTaskRequestHandoverTool({
      getCallback: () => callback,
      getAbortSignal: () => controller.signal,
    });

    await expect(executor(tool)({ reason: 'login', instructions: '请登录' })).rejects.toMatchObject(
      { name: 'AbortError' },
    );
    expect(callback).not.toHaveBeenCalled();
  });

  it('应用层回调抛错时向上抛出，不伪造 completed', async () => {
    const failure = new Error('卡片渲染失败');
    const tool = createTaskRequestHandoverTool({
      getCallback: () => () => Promise.reject(failure),
    });

    await expect(executor(tool)({ reason: 'login', instructions: '请登录' })).rejects.toBe(failure);
  });

  it('非 Error 拒绝也包装成 Error 抛出', async () => {
    const tool = createTaskRequestHandoverTool({
      getCallback: () => () => Promise.reject('boom'),
    });

    await expect(executor(tool)({ reason: 'login', instructions: '请登录' })).rejects.toThrow(
      'boom',
    );
  });

  it('超时后晚到的完成答复不改变超时结果', async () => {
    let answer!: (outcome: HandoverOutcome) => void;
    const tool = createTaskRequestHandoverTool({
      getCallback: () => () => new Promise<HandoverOutcome>((resolve) => (answer = resolve)),
    });

    const pending = executor(tool)({ reason: 'login', instructions: '请登录' });
    await vi.advanceTimersByTimeAsync(HANDOVER_TIMEOUT_MS);
    const result = await pending;
    expect(result.data).toEqual({ status: 'failed', reason: 'timeout' });

    // 卡片晚到的答复被忽略，不会再触发结算
    answer('completed');
    await vi.advanceTimersByTimeAsync(0);
    expect(result.data).toEqual({ status: 'failed', reason: 'timeout' });
  });

  it('超时后回调拒绝也不改变结果、不产生未处理拒绝', async () => {
    let rejectLate!: (error: Error) => void;
    const tool = createTaskRequestHandoverTool({
      getCallback: () => () =>
        new Promise<HandoverOutcome>((_resolve, reject) => (rejectLate = reject)),
    });

    const pending = executor(tool)({ reason: 'login', instructions: '请登录' });
    await vi.advanceTimersByTimeAsync(HANDOVER_TIMEOUT_MS);
    await expect(pending).resolves.toMatchObject({ data: { status: 'failed', reason: 'timeout' } });

    rejectLate(new Error('late failure'));
    await vi.advanceTimersByTimeAsync(0);
  });
});

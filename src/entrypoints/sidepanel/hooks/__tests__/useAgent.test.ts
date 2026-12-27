import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

// vi.hoisted: 确保 mock 对象在 vi.mock 提升前初始化
const {
  mockRun,
  mockAbort,
  mockGenerateTitle,
  mockConfigStoreGet,
  mockConfigStoreSet,
  mockRpcRequest,
  mockConvGet,
  mockConvUpdate,
  state,
} = vi.hoisted(() => ({
  mockRun: vi.fn(),
  mockAbort: vi.fn(),
  mockGenerateTitle: vi.fn(),
  mockConfigStoreGet: vi.fn(),
  mockConfigStoreSet: vi.fn(),
  mockRpcRequest: vi.fn(),
  mockConvGet: vi.fn(),
  mockConvUpdate: vi.fn(),
  state: {
    capturedApprovalFn: null as any,
    capturedAdapterArgs: [] as any[][],
    capturedPageExecuteFn: null as any,
  },
}));

// Mock ToolLoopAdapter module
vi.mock('@/agent/tool-loop-adapter', () => ({
  ToolLoopAdapter: vi.fn().mockImplementation(function (...args: any[]) {
    state.capturedAdapterArgs.push(args);
    state.capturedApprovalFn = args[6]; // onRequestApproval 是第 7 个参数 (index 6)
    return {
      run: mockRun,
      abort: mockAbort,
    };
  }),
}));

vi.mock('@/provider', () => ({
  LlmClient: vi.fn(),
}));
vi.mock('@/shared/db/database', () => ({
  Database: {
    getInstance: vi.fn().mockReturnValue({}),
    resetInstance: vi.fn(),
  },
}));
vi.mock('@/conversation', () => ({
  ConversationManager: vi.fn().mockImplementation(function () {
    return {
      create: vi.fn(),
      get: mockConvGet,
      list: vi.fn(),
      update: mockConvUpdate,
      delete: vi.fn(),
      addMessage: vi.fn(),
      getRecentMessages: vi.fn().mockResolvedValue([]),
      generateTitle: mockGenerateTitle,
    };
  }),
}));
vi.mock('@/guardrail', () => ({
  Guardrail: vi.fn().mockImplementation(function () {
    return { check: vi.fn(), filterResultForRemote: vi.fn() };
  }),
}));
vi.mock('@/registry', () => ({
  ToolRegistry: vi.fn().mockImplementation(function () {
    return {
      register: vi.fn(),
      registerAll: vi.fn(),
      getAllTools: vi.fn().mockReturnValue([]),
      getTool: vi.fn(),
      unregisterCategory: vi.fn(),
      getToolsByCategory: vi.fn().mockReturnValue([]),
    };
  }),
}));
vi.mock('@/shared/jsonrpc/client', () => ({
  JsonRpcClient: vi.fn().mockImplementation(function () {
    return {
      request: mockRpcRequest,
      notify: vi.fn(),
      onRequest: vi.fn(),
      onNotification: vi.fn(),
      offRequest: vi.fn(),
      offNotification: vi.fn(),
      disconnect: vi.fn(),
      connected: true,
    };
  }),
}));
vi.mock('@/tools/tabs', () => ({
  createTabsTools: vi.fn().mockReturnValue([]),
}));
vi.mock('@/tools/windows', () => ({
  createWindowsTools: vi.fn().mockReturnValue([]),
}));
vi.mock('@/tools/tabgroups', () => ({
  createTabGroupsTools: vi.fn().mockReturnValue([]),
}));
vi.mock('@/tools/phase2-register', () => ({
  registerPhase2Tools: vi.fn(),
}));
vi.mock('@/tools/page', () => ({
  createPageTools: vi.fn().mockImplementation((executeFn: unknown) => {
    state.capturedPageExecuteFn = executeFn;
    return [];
  }),
}));
vi.mock('@/tools/skill-tool', () => ({
  createSkillTool: vi.fn().mockReturnValue({
    name: 'skill',
    description: 'mock skill tool',
    schema: { type: 'object', properties: {}, required: [] },
    category: 'expert',
    riskLevel: 'low',
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: vi.fn().mockResolvedValue({ success: true, data: {} }),
  }),
}));
vi.mock('@/shared/storage', () => ({
  SkillStore: {
    getInstance: vi.fn().mockReturnValue({
      getEnabled: vi.fn().mockResolvedValue([]),
      loadReady: vi.fn().mockResolvedValue([]),
    }),
  },
  ConfigStore: {
    getInstance: vi.fn().mockReturnValue({
      get: mockConfigStoreGet,
      set: mockConfigStoreSet,
      getAll: vi.fn(),
      patch: vi.fn(),
      onChange: vi.fn(),
    }),
  },
}));

import { useAgent } from '../useAgent';
import { AgentRunEngine } from '@/agent/agent-run-engine';
import { createExpectedNavigation } from '@/shared/run-continuity';
import type { ConfirmRequest, UIMessage } from '../../types';
import type { ToolApprovalSite } from '@/agent/tool-loop-types';

describe('useAgent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.capturedApprovalFn = null;
    state.capturedAdapterArgs = [];
    mockRun.mockReset();
    mockRun.mockResolvedValue({ finalMessage: '完成', toolCalls: [] });
    mockAbort.mockReset();
    mockGenerateTitle.mockReset();
    mockGenerateTitle.mockResolvedValue(undefined);
    mockConfigStoreGet.mockReset();
    mockConfigStoreGet.mockResolvedValue(null);
    mockConfigStoreSet.mockReset();
    mockConfigStoreSet.mockResolvedValue(undefined);
    mockRpcRequest.mockReset();
    mockConvGet.mockReset();
    mockConvGet.mockResolvedValue(undefined);
    mockConvUpdate.mockReset();
    mockConvUpdate.mockResolvedValue(undefined);
  });

  it('run 起点采集浏览器上下文并传给 adapter', async () => {
    const { result } = renderHook(() => useAgent());
    mockRpcRequest.mockResolvedValueOnce({
      windows: [{ id: 1, focused: true, incognito: false, alwaysOnTop: false, title: 'Main' }],
      tabs: [
        {
          id: 10,
          index: 0,
          windowId: 1,
          groupId: -1,
          title: 'A',
          url: 'https://a.test',
          active: true,
          pinned: false,
          discarded: false,
          incognito: false,
        },
      ],
      tabGroups: [],
      capturedAt: 1,
    });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(mockRpcRequest).toHaveBeenCalledWith('browser.getState');
    const input = mockRun.mock.calls[0]![0] as {
      browserContext: {
        activeTab?: { id?: number; title: string; url: string; windowId: number };
        currentWindow: { id?: number };
      };
    };
    expect(input.browserContext.activeTab).toEqual({
      id: 10,
      title: 'A',
      url: 'https://a.test',
      windowId: 1,
    });
    expect(input.browserContext.currentWindow.id).toBe(1);
  });

  it('浏览器上下文采集失败时使用空快照', async () => {
    const { result } = renderHook(() => useAgent());
    mockRpcRequest.mockRejectedValueOnce(new Error('browser state unavailable'));

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    const input = mockRun.mock.calls[0]![0] as {
      browserContext: {
        currentWindow: { tabs: unknown[] };
        allWindows: unknown[];
        tabGroups: unknown[];
      };
    };
    expect(input.browserContext).toEqual({
      currentWindow: { tabs: [] },
      allWindows: [],
      tabGroups: [],
    });
  });

  it('把已核验的显式网页目标传给 adapter，并在结束后清空运行绑定', async () => {
    const { result } = renderHook(() => useAgent());
    const target = {
      windowId: 1,
      tabId: 42,
      url: 'https://target.test/',
      title: 'Target',
      boundAt: 1,
    };

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        target,
      );
    });

    expect(mockRun.mock.calls[0]![0]).toMatchObject({ pageTarget: target });
    expect(result.current.runPageTarget).toBeNull();
  });

  it('运行期间暴露本次运行目标，结束后清空', async () => {
    let releaseRun: (() => void) | undefined;
    mockRun.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRun = () => resolve({ finalMessage: '完成', toolCalls: [] });
        }),
    );
    const { result } = renderHook(() => useAgent());
    const target = {
      windowId: 1,
      tabId: 42,
      url: 'https://target.test/',
      title: 'Target',
      boundAt: 1,
    };

    let promise: Promise<void> | undefined;
    act(() => {
      promise = result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        target,
      );
    });

    await waitFor(() => expect(result.current.runPageTarget).toEqual(target));
    await act(async () => {
      releaseRun?.();
      await promise;
    });
    expect(result.current.runPageTarget).toBeNull();
  });

  it('初始状态为 idle', () => {
    const { result } = renderHook(() => useAgent());
    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBeNull();
    expect(result.current.lastRunOutcome).toBeNull();
  });

  it('run 更新状态并调用 ToolLoopAdapter', async () => {
    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();

    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    const { ToolLoopAdapter } = await import('@/agent/tool-loop-adapter');
    expect(ToolLoopAdapter).toHaveBeenCalled();
    expect(mockRun).toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
    expect(result.current.lastRunOutcome).toBe('complete');
  });

  it('将持久化的 Jev 设置传给工具路由适配器', async () => {
    const jevSettings = { enabled: true, apiKey: 'ts-test-key' };
    mockConfigStoreGet.mockImplementation((key: string) =>
      Promise.resolve(key === 'jevSettings' ? jevSettings : { maxToolRounds: 99 }),
    );
    const { result } = renderHook(() => useAgent());

    await act(async () => {
      await result.current.run(
        'conv-1',
        'Review my recent activity.',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'chat-key',
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(state.capturedAdapterArgs[0]?.[7]).toEqual(jevSettings);
  });

  it('run 发送 user 和 assistant 消息', async () => {
    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();

    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '测试消息',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    const userCalls = onMessage.mock.calls.filter(
      (c: unknown[]) => (c[0] as UIMessage).role === 'user',
    );
    const assistantCalls = onMessage.mock.calls.filter(
      (c: unknown[]) => (c[0] as UIMessage).role === 'assistant',
    );

    expect(userCalls.length).toBeGreaterThanOrEqual(1);
    expect(userCalls[0]![0].content).toBe('测试消息');
    expect(assistantCalls.length).toBeGreaterThanOrEqual(1);
    expect(assistantCalls[assistantCalls.length - 1]![0].status).toBe('complete');
  });

  it('onMessage 回调带上报消息所属的会话（归属不能依赖“当前查看的会话”）', async () => {
    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();

    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-42',
        '测试消息',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(onMessage.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const call of onMessage.mock.calls) {
      expect(call[1]).toBe('conv-42');
    }
  });

  it('首轮完成后异步生成标题并通知 UI', async () => {
    mockGenerateTitle.mockResolvedValue('测试会话标题');
    const { result } = renderHook(() => useAgent());
    const onConversationTitle = vi.fn();
    result.current.setCallbacks({ onConversationTitle });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '测试消息',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    await waitFor(() => {
      expect(mockGenerateTitle).toHaveBeenCalledWith('conv-1', expect.anything(), 'gpt-4o');
      expect(onConversationTitle).toHaveBeenCalledWith('conv-1', '测试会话标题');
    });
  });

  it('abort 会拒绝待确认操作，确认后不再执行', async () => {
    let capturedDecision: 'approve' | 'deny' | undefined;
    mockRun.mockImplementation(async () => {
      const decision = await state.capturedApprovalFn({
        toolName: 'tabs_close',
        params: { tabId: 1 },
        affectedObjects: [],
        reason: '关闭标签页可能导致未保存数据丢失',
        riskLevel: 'high',
      });
      capturedDecision = decision;
      return decision === 'deny'
        ? { finalMessage: '用户取消', toolCalls: [] }
        : { finalMessage: '执行成功', toolCalls: [] };
    });

    const { result } = renderHook(() => useAgent());
    const onConfirm = vi.fn();
    result.current.setCallbacks({ onConfirm, onMessage: vi.fn() });

    let runPromise: Promise<void>;
    act(() => {
      runPromise = result.current.run(
        'conv-1',
        '关闭标签页',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalled();
      expect(result.current.status).toBe('waitingConfirmation');
    });

    act(() => {
      result.current.abort();
    });

    await act(async () => {
      await runPromise!;
    });

    expect(capturedDecision).toBe('deny');
    expect(mockAbort).toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('计划提交后进入 planReview，批准后恢复 running', async () => {
    const plan = {
      id: 'plan-1',
      goal: '整理',
      sites: [],
      allowedTools: [],
      steps: [{ description: '步骤', sideEffect: 'none' as const }],
      expectedChanges: [],
      status: 'proposed' as const,
      createdAt: 1,
    };
    let resolveRun: (value: unknown) => void = () => {};
    const gate = new Promise((resolve) => {
      resolveRun = resolve;
    });
    mockRun.mockImplementation(async (input: any) => {
      input.callbacks?.onToolCall?.({
        toolName: 'task_propose_plan',
        params: {},
        result: { success: true, data: { plan } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 1,
      });
      await gate;
      return { finalMessage: '完成', toolCalls: [] };
    });
    const { result } = renderHook(() => useAgent());

    let runPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      runPromise = result.current.run(
        'conv-1',
        '整理',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(result.current.status).toBe('planReview');
    await act(async () => {
      await result.current.setApprovedPlan({ ...plan, status: 'approved' });
    });
    expect(result.current.status).toBe('running');

    resolveRun(undefined);
    await act(async () => {
      await runPromise;
    });
  });

  it('运行末尾为可疑结果生成一次汇总提示', async () => {
    mockRun.mockResolvedValue({
      finalMessage: '完成',
      toolCalls: [
        {
          toolName: 'page_read_content',
          params: {},
          result: {
            success: true,
            suspicious: { rules: ['override-instructions'] },
            source: { url: 'https://example.com/a', fetchedAt: 1 },
          },
          riskLevel: 'high',
          confirmed: true,
          timestamp: 1,
        },
      ],
    });
    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '读取页面',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    const summaries = onMessage.mock.calls
      .map(([message]) => message as UIMessage)
      .filter((message) => message.content?.includes('可疑页面内容'));
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.content).toContain('1 条');
  });

  it('没有可疑结果时不生成汇总', async () => {
    mockRun.mockResolvedValue({ finalMessage: '完成', toolCalls: [] });
    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(
      onMessage.mock.calls.some(([message]) =>
        (message as UIMessage).content?.includes('可疑页面内容'),
      ),
    ).toBe(false);
  });

  it('abort 在运行后调用 ToolLoopAdapter.abort', async () => {
    let releaseRun: (value: unknown) => void = () => {};
    mockRun.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRun = resolve;
        }),
    );
    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    result.current.setCallbacks({ onMessage });

    const runPromise = result.current.run(
      'conv-1',
      '你好',
      {
        id: 'test',
        name: 'Test',
        endpoint: 'https://api.test.com',
        apiKey: 'key',
        models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
        isLocal: false,
      },
      'gpt-4o',
    );

    await new Promise((r) => setTimeout(r, 50));

    act(() => {
      result.current.abort();
    });

    expect(mockAbort).toHaveBeenCalled();
    releaseRun({ finalMessage: '', toolCalls: [] });
    await act(async () => {
      await runPromise;
    });
  });

  it('AbortError 结束时记录 abort 结果，供悬浮球跳过庆祝', async () => {
    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    mockRun.mockRejectedValue(abortError);

    const { result } = renderHook(() => useAgent());
    result.current.setCallbacks({ onMessage: vi.fn() });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.lastRunOutcome).toBe('abort');
    expect(result.current.error).toBeNull();
  });

  it('初始化阶段 abort 后不再真正调用工具循环', async () => {
    const { result } = renderHook(() => useAgent());
    result.current.setCallbacks({ onMessage: vi.fn() });
    let runPromise: Promise<void> = Promise.resolve();
    act(() => {
      runPromise = result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
      result.current.abort();
    });
    await act(async () => {
      await runPromise;
    });
    expect(mockRun).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
    expect(result.current.lastRunOutcome).toBe('abort');
  });

  it('abort 在 idle 时安全调用', () => {
    const { result } = renderHook(() => useAgent());

    expect(() => {
      result.current.abort();
    }).not.toThrow();
  });

  it('error 时设置错误状态', async () => {
    mockRun.mockRejectedValue(new Error('网络错误'));

    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.error).toBe('网络错误');
    expect(result.current.lastRunOutcome).toBe('error');
  });

  it('confirm 流程：onRequestApproval 被调用后 resolveConfirm(true) 返回 approve', async () => {
    mockRun.mockImplementation(async () => {
      if (state.capturedApprovalFn) {
        const decision = await state.capturedApprovalFn({
          toolName: 'tabs_close',
          params: { tabId: 1 },
          affectedObjects: [
            { type: 'tab', id: '1', title: 'Test', url: 'https://test.com', reason: '关闭标签页' },
          ],
          reason: '关闭标签页可能导致未保存数据丢失',
          riskLevel: 'high',
        });
        if (decision === 'deny') {
          return { finalMessage: '用户取消', toolCalls: [] };
        }
      }
      return { finalMessage: '操作已确认并执行', toolCalls: [] };
    });

    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    const onConfirm = vi.fn();
    result.current.setCallbacks({ onMessage, onConfirm });

    let runPromise: Promise<void>;
    act(() => {
      runPromise = result.current.run(
        'conv-1',
        '关闭标签页',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalled();
      expect(result.current.status).toBe('waitingConfirmation');
    });

    const confirmReq = onConfirm.mock.calls[0]![0] as ConfirmRequest;
    expect(confirmReq.toolName).toBe('tabs_close');
    expect(confirmReq.affectedObjects[0]!.type).toBe('tab');
    expect(confirmReq.warnings[0]!).toContain('未保存数据');

    await act(async () => {
      result.current.resolveConfirm('approve');
    });

    await act(async () => {
      await runPromise!;
    });

    expect(result.current.status).toBe('idle');
  });

  it('confirm 流程：拒绝后收到 false 并返回取消消息', async () => {
    mockRun.mockImplementation(async () => {
      if (state.capturedApprovalFn) {
        const decision = await state.capturedApprovalFn({
          toolName: 'tabs_close',
          params: { tabId: 1 },
          affectedObjects: [],
          reason: '',
          riskLevel: 'high',
        });
        if (decision === 'deny') {
          return { finalMessage: '用户取消', toolCalls: [] };
        }
      }
      return { finalMessage: '执行成功', toolCalls: [] };
    });

    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    const onConfirm = vi.fn();
    result.current.setCallbacks({ onMessage, onConfirm });

    let runPromise: Promise<void>;
    act(() => {
      runPromise = result.current.run(
        'conv-1',
        '关闭标签页',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    await waitFor(() => {
      expect(result.current.status).toBe('waitingConfirmation');
    });

    await act(async () => {
      result.current.resolveConfirm('deny');
    });

    await act(async () => {
      await runPromise!;
    });

    expect(result.current.status).toBe('idle');
  });

  it('使用持久化的单次任务最大执行步数', async () => {
    mockConfigStoreGet.mockImplementation((key: string) =>
      Promise.resolve(
        key === 'agentSettings'
          ? {
              maxToolRounds: 7,
              contextWindowTokens: 128000,
            }
          : null,
      ),
    );
    const { result } = renderHook(() => useAgent());

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    expect(state.capturedAdapterArgs[0]?.[5]).toEqual(
      expect.objectContaining({ maxToolRounds: 7 }),
    );
  });

  it('展示工具调用记录与 tokenUsage', async () => {
    mockRun.mockResolvedValue({
      finalMessage: '操作完成',
      toolCalls: [
        {
          toolName: 'tabs_query',
          params: {},
          result: { success: true, data: [] },
          riskLevel: 'low' as const,
          confirmed: true,
          timestamp: Date.now(),
          toolCallId: 'call-1',
        },
      ],
      tokenUsage: { prompt: 50, completion: 30 },
    });

    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    const onTokenUsage = vi.fn();
    result.current.setCallbacks({ onMessage, onTokenUsage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '你好',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    const toolCalls = onMessage.mock.calls.filter(
      (c: unknown[]) => (c[0] as UIMessage).role === 'tool',
    );
    expect(toolCalls.length).toBeGreaterThanOrEqual(1);
    expect(toolCalls[0]![0].toolCallDisplay).toBeDefined();
    expect(toolCalls[0]![0].toolCallDisplay.name).toBe('tabs_query');

    expect(onTokenUsage).toHaveBeenCalledWith({ prompt: 50, completion: 30 });
  });

  it('结果缺失的工具记录映射为 unknown，不伪造成功或失败', async () => {
    mockRun.mockResolvedValue({
      finalMessage: '操作完成',
      toolCalls: [
        {
          toolName: 'tabs_remove',
          params: { tabIds: [1] },
          riskLevel: 'low' as const,
          confirmed: true,
          timestamp: Date.now(),
          toolCallId: 'call-unknown',
        },
      ],
    });

    const { result } = renderHook(() => useAgent());
    const onMessage = vi.fn();
    result.current.setCallbacks({ onMessage });

    await act(async () => {
      await result.current.run(
        'conv-1',
        '删除这个标签页',
        {
          id: 'test',
          name: 'Test',
          endpoint: 'https://api.test.com',
          apiKey: 'key',
          models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
          isLocal: false,
        },
        'gpt-4o',
      );
    });

    const toolMessages = onMessage.mock.calls.filter(
      (c: unknown[]) => (c[0] as UIMessage).role === 'tool',
    );
    expect(toolMessages).toHaveLength(1);
    expect(toolMessages[0]![0].toolCallDisplay).toEqual(
      expect.objectContaining({
        name: 'tabs_remove',
        status: 'unknown',
        result: undefined,
      }),
    );
  });

  it('页面工具在 content.execute 失败时返回结构化错误而不抛出', async () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };

    const { result } = renderHook(() => useAgent());
    await act(async () => {
      await result.current.run('conv-1', '读取页面内容', provider, 'gpt-4o');
    });

    const executeFn = state.capturedPageExecuteFn;
    expect(typeof executeFn).toBe('function');

    // 端口断开 / 内容脚本缺失：RPC 拒绝应被包装为失败结果，而不是抛给调用方
    mockRpcRequest.mockRejectedValueOnce(new Error('Port disconnected'));
    await expect(executeFn({ action: 'page_getContent' })).resolves.toEqual({
      success: false,
      error: 'Port disconnected',
    });
    expect(mockRpcRequest).toHaveBeenCalledWith('content.execute', { action: 'page_getContent' });

    // 非 Error 抛出（如字符串）：使用兜底文案
    mockRpcRequest.mockRejectedValueOnce('No tab with id: 42');
    await expect(executeFn({ action: 'page_getContent' })).resolves.toEqual({
      success: false,
      error: '页面脚本不可达或通信失败',
    });

    // 正常路径保持原有成功结构
    mockRpcRequest.mockResolvedValueOnce({ text: '页面正文' });
    await expect(executeFn({ action: 'page_getContent' })).resolves.toEqual({
      success: true,
      data: { text: '页面正文' },
    });

    // 内容结果带 sensitivityMap 时保留给执行层做动态敏感级外发过滤
    mockRpcRequest.mockResolvedValueOnce({
      success: true,
      ref: 's1:0',
      snapshot: { full: false, items: [] },
      sensitivityMap: { snapshot: 'sensitive' },
    });
    await expect(executeFn({ action: 'page.type' })).resolves.toEqual({
      success: true,
      data: {
        success: true,
        ref: 's1:0',
        snapshot: { full: false, items: [] },
        sensitivityMap: { snapshot: 'sensitive' },
      },
      sensitivityMap: { snapshot: 'sensitive' },
    });
  });

  it('页面动作失败时保留 timeout/elapsedMs/reason 供模型判断自动等待超时', async () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    const { result } = renderHook(() => useAgent());
    await act(async () => {
      await result.current.run('conv-1', '读取页面内容', provider, 'gpt-4o');
    });
    const executeFn = state.capturedPageExecuteFn;
    mockRpcRequest.mockResolvedValueOnce({
      success: false,
      error: '元素已禁用，未执行点击（等待 2000ms 后仍无法操作）',
      reason: 'disabled',
      timeout: true,
      elapsedMs: 2003,
    });
    await expect(executeFn({ action: 'page.click' })).resolves.toEqual({
      success: false,
      error: '元素已禁用，未执行点击（等待 2000ms 后仍无法操作）',
      reason: 'disabled',
      timeout: true,
      elapsedMs: 2003,
    });

    // 缺少可选字段时只保留最小失败结构，不补造 timeout/elapsedMs/data
    mockRpcRequest.mockResolvedValueOnce({ success: false });
    await expect(executeFn({ action: 'page.click' })).resolves.toEqual({
      success: false,
      error: '页面操作失败',
    });
  });

  it('工具执行期间状态为 running，供头像映射为 working', async () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    const record = {
      toolName: 'tabs_query',
      params: {},
      result: { success: true, data: [] },
      riskLevel: 'low' as const,
      confirmed: true,
      timestamp: Date.now(),
      toolCallId: 'call-status',
    };

    let releaseRun: () => void = () => {};
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    mockRun.mockImplementation(async ({ callbacks }: any) => {
      callbacks.onToolCall(record);
      await runGate;
      return { finalMessage: '完成', toolCalls: [record] };
    });

    const { result } = renderHook(() => useAgent());

    let runPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      runPromise = result.current.run('conv-1', '你好', provider, 'gpt-4o');
      // 让工具调用回调先提交，run 本身仍挂起
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(result.current.status).toBe('running');

    releaseRun();
    await act(async () => {
      await runPromise;
    });
  });

  it('用户确认后离开 waitingConfirmation（头像不再停在 listening）', async () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    let releaseRun: () => void = () => {};
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    mockRun.mockImplementation(async () => {
      await runGate;
      return { finalMessage: '', toolCalls: [] };
    });

    const { result } = renderHook(() => useAgent());

    let runPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      runPromise = result.current.run('conv-1', '你好', provider, 'gpt-4o');
      // 等 run 完成依赖初始化并构造 adapter / 注册审批回调
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    let approval: Promise<'approve' | 'deny'> = Promise.resolve('approve');
    act(() => {
      approval = state.capturedApprovalFn({
        toolName: 'tabs_query',
        params: {},
        affectedObjects: [],
        warnings: [],
        riskLevel: 'high',
      } as never);
    });
    expect(result.current.status).toBe('waitingConfirmation');

    act(() => {
      result.current.resolveConfirm('approve');
    });
    expect(result.current.status).toBe('running');
    await expect(approval).resolves.toBe('approve');
    expect(mockRpcRequest).toHaveBeenCalledWith('policy.approve', { riskLevel: 'high' });

    releaseRun();
    await act(async () => {
      await runPromise;
    });
  });

  describe('接管请求', () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    const request = {
      reason: 'login' as const,
      instructions: '请在页面完成登录',
      tabId: 7,
      windowId: 2,
    };

    it('接管期间状态为 waitingHandover，完成后恢复 running', async () => {
      const controller = new AbortController();
      let outcome: string | undefined;
      mockRun.mockImplementation(async (input: any) => {
        outcome = await input.callbacks.onRequestHandover(request, controller.signal);
        return { finalMessage: '完成', toolCalls: [] };
      });

      const { result } = renderHook(() => useAgent());
      const onHandover = vi.fn();
      result.current.setCallbacks({ onHandover, onMessage: vi.fn() });

      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run('conv-1', '帮我登录', provider, 'gpt-4o');
      });

      await waitFor(() => expect(result.current.status).toBe('waitingHandover'));
      expect(onHandover).toHaveBeenCalledWith(request);

      act(() => {
        void result.current.resolveHandover('completed');
      });
      expect(result.current.status).toBe('running');

      await act(async () => {
        await runPromise;
      });
      expect(outcome).toBe('completed');
      expect(result.current.status).toBe('idle');
      // 卡片随接管结束收起
      expect(onHandover).toHaveBeenLastCalledWith(null);
    });

    it('取消后返回 cancelled 并恢复 running', async () => {
      const controller = new AbortController();
      let outcome: string | undefined;
      mockRun.mockImplementation(async (input: any) => {
        outcome = await input.callbacks.onRequestHandover(request, controller.signal);
        return { finalMessage: '已取消', toolCalls: [] };
      });

      const { result } = renderHook(() => useAgent());
      const onHandover = vi.fn();
      result.current.setCallbacks({ onHandover, onMessage: vi.fn() });

      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run('conv-1', '帮我登录', provider, 'gpt-4o');
      });
      await waitFor(() => expect(result.current.status).toBe('waitingHandover'));

      act(() => {
        void result.current.resolveHandover('cancelled');
      });
      expect(result.current.status).toBe('running');

      await act(async () => {
        await runPromise;
      });
      expect(outcome).toBe('cancelled');
      expect(onHandover).toHaveBeenLastCalledWith(null);
    });

    it('运行层超时（signal 中止）时收起卡片并恢复 running', async () => {
      const controller = new AbortController();
      let outcome: string | undefined;
      mockRun.mockImplementation(async (input: any) => {
        outcome = await input.callbacks.onRequestHandover(request, controller.signal);
        return { finalMessage: '超时', toolCalls: [] };
      });

      const { result } = renderHook(() => useAgent());
      const onHandover = vi.fn();
      result.current.setCallbacks({ onHandover, onMessage: vi.fn() });

      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run('conv-1', '帮我登录', provider, 'gpt-4o');
      });
      await waitFor(() => expect(result.current.status).toBe('waitingHandover'));

      act(() => controller.abort());
      expect(result.current.status).toBe('running');
      expect(onHandover).toHaveBeenLastCalledWith(null);

      await act(async () => {
        await runPromise;
      });
      expect(outcome).toBe('cancelled');
    });

    it('中止运行时待接管请求按取消结算', async () => {
      let outcome: string | undefined;
      mockRun.mockImplementation(async (input: any) => {
        outcome = await input.callbacks.onRequestHandover(request, new AbortController().signal);
        return { finalMessage: '已中止', toolCalls: [] };
      });

      const { result } = renderHook(() => useAgent());
      result.current.setCallbacks({ onHandover: vi.fn(), onMessage: vi.fn() });

      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run('conv-1', '帮我登录', provider, 'gpt-4o');
      });
      await waitFor(() => expect(result.current.status).toBe('waitingHandover'));

      act(() => result.current.abort());
      await act(async () => {
        await runPromise;
      });

      expect(outcome).toBe('cancelled');
      expect(mockAbort).toHaveBeenCalled();
    });

    it('没有接管回调时不暂停运行，按取消结算', async () => {
      let outcome: string | undefined;
      mockRun.mockImplementation(async (input: any) => {
        outcome = await input.callbacks.onRequestHandover(request, new AbortController().signal);
        return { finalMessage: '完成', toolCalls: [] };
      });

      const { result } = renderHook(() => useAgent());
      result.current.setCallbacks({ onMessage: vi.fn() });

      await act(async () => {
        await result.current.run('conv-1', '帮我登录', provider, 'gpt-4o');
      });

      expect(outcome).toBe('cancelled');
      expect(result.current.status).toBe('idle');
    });

    it('切换到目标标签页使用 tabs.update 与 windows.update', async () => {
      const { result } = renderHook(() => useAgent());

      await act(async () => {
        expect(await result.current.focusHandoverTab(request)).toBe(true);
      });

      expect(mockRpcRequest).toHaveBeenCalledWith('tabs.update', {
        tabId: 7,
        updateProperties: { active: true },
      });
      expect(mockRpcRequest).toHaveBeenCalledWith('windows.update', {
        windowId: 2,
        updateInfo: { focused: true },
      });
    });

    it('没有 tabId 或切换失败时不抛错', async () => {
      const { result } = renderHook(() => useAgent());

      await act(async () => {
        expect(
          await result.current.focusHandoverTab({ reason: 'other', instructions: '手动完成' }),
        ).toBe(false);
      });
      expect(mockRpcRequest).not.toHaveBeenCalled();

      mockRpcRequest.mockRejectedValueOnce(new Error('tab closed'));
      await act(async () => {
        expect(await result.current.focusHandoverTab(request)).toBe(false);
      });
    });
  });

  describe('来源卡', () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    const source = { ref: 1, url: 'https://a.test/', title: 'A', tabId: 7 };

    it('最终 assistant 消息使用校验后文本并携带来源快照', async () => {
      mockRun.mockResolvedValue({
        finalMessage: '结论 [1]',
        toolCalls: [],
        sources: [source],
      });
      const messages: UIMessage[] = [];
      const { result } = renderHook(() => useAgent());
      result.current.setCallbacks({ onMessage: (msg) => messages.push(msg) });

      await act(async () => {
        await result.current.run('conv-1', '总结', provider, 'gpt-4o');
      });

      const finalAssistant = messages.filter((msg) => msg.role === 'assistant').at(-1);
      expect(finalAssistant?.content).toBe('结论 [1]');
      expect(finalAssistant?.sources).toEqual([source]);
    });

    it('有 tabId 时切换来源标签页并聚焦窗口', async () => {
      mockRpcRequest.mockImplementation((method: string) =>
        method === 'tabs.get' ? Promise.resolve({ id: 7, windowId: 2 }) : Promise.resolve({}),
      );
      const { result } = renderHook(() => useAgent());

      await act(async () => {
        expect(await result.current.openSource(source)).toBe(true);
      });

      expect(mockRpcRequest).toHaveBeenCalledWith('tabs.update', {
        tabId: 7,
        updateProperties: { active: true },
      });
      expect(mockRpcRequest).toHaveBeenCalledWith('windows.update', {
        windowId: 2,
        updateInfo: { focused: true },
      });
    });

    it('没有 tabId 或切换失败时回退到 URL；打不开返回 false', async () => {
      mockRpcRequest.mockResolvedValue({});
      const { result } = renderHook(() => useAgent());

      await act(async () => {
        expect(await result.current.openSource({ ref: 2, url: 'https://b.test/' })).toBe(true);
      });
      expect(mockRpcRequest).toHaveBeenCalledWith('tabs.create', {
        createProperties: { url: 'https://b.test/' },
      });

      mockRpcRequest.mockRejectedValue(new Error('blocked'));
      await act(async () => {
        expect(await result.current.openSource({ ref: 3, url: 'https://c.test/', tabId: 9 })).toBe(
          false,
        );
      });
    });
  });

  describe('站点策略决定', () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    const siteApproval = {
      toolName: 'page_read_content',
      params: { url: 'https://example.com/a' },
      affectedObjects: [],
      reason: '',
      riskLevel: 'low' as const,
      site: { key: 'example.com', host: 'www.example.com', axis: 'read' } as ToolApprovalSite,
      siteKey: 'example.com',
    };

    async function startSiteApproval(
      decision: 'allow-once' | 'allow-always' | 'block',
      riskLevel: 'low' | 'high' = 'low',
      siteOverrides: Partial<typeof siteApproval.site> = {},
    ) {
      const { result } = renderHook(() => useAgent());
      const onConfirm = vi.fn();
      result.current.setCallbacks({ onConfirm, onMessage: vi.fn() });

      mockRun.mockImplementation(async () => {
        if (state.capturedApprovalFn) {
          await state.capturedApprovalFn({
            ...siteApproval,
            riskLevel,
            site: { ...siteApproval.site, ...siteOverrides },
          });
        }
        return { finalMessage: '完成', toolCalls: [] };
      });

      let runPromise: Promise<void> = Promise.resolve();
      await act(async () => {
        runPromise = result.current.run('conv-1', '读取页面', provider, 'gpt-4o');
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      await waitFor(() => expect(onConfirm).toHaveBeenCalled());
      expect(onConfirm.mock.calls[0]![0]).toMatchObject({
        site: siteApproval.site,
        siteKey: 'example.com',
      });

      await act(async () => {
        result.current.resolveConfirm(decision);
      });
      await act(async () => {
        await runPromise;
      });
      return result;
    }

    it('「始终允许」写入对应轴 allow', async () => {
      await startSiteApproval('allow-always');

      expect(mockConfigStoreSet).toHaveBeenCalledWith('sitePolicy', {
        version: 1,
        sites: { 'example.com': { read: 'allow', act: 'ask', updatedAt: expect.any(Number) } },
      });
      // 低风险只有站点询问，不需要后台审批票据
      expect(mockRpcRequest).not.toHaveBeenCalledWith('policy.approve', expect.anything());
    });

    it('高风险站点操作选择「始终允许」仍签发风险票据', async () => {
      await startSiteApproval('allow-always', 'high');

      // 站点 allow 不替代风险级确认：票据必须先签发，且绑定目标站点
      expect(mockRpcRequest).toHaveBeenCalledWith('policy.approve', {
        riskLevel: 'high',
        siteKey: 'example.com',
      });
      expect(mockConfigStoreSet).toHaveBeenCalledWith('sitePolicy', {
        version: 1,
        sites: { 'example.com': { read: 'allow', act: 'ask', updatedAt: expect.any(Number) } },
      });
    });

    it('敏感站点即使收到「始终允许」也不落盘，按仅本次处理', async () => {
      await startSiteApproval('allow-always', 'low', { sensitive: true });

      expect(mockConfigStoreSet).not.toHaveBeenCalledWith('sitePolicy', expect.anything());
    });

    it('「阻止」写入对应轴 block 并拒绝', async () => {
      await startSiteApproval('block');

      expect(mockConfigStoreSet).toHaveBeenCalledWith('sitePolicy', {
        version: 1,
        sites: { 'example.com': { read: 'block', act: 'ask', updatedAt: expect.any(Number) } },
      });
      expect(mockRpcRequest).not.toHaveBeenCalledWith('policy.approve', expect.anything());
    });

    it('「仅本次」不写站点策略', async () => {
      await startSiteApproval('allow-once');

      expect(mockConfigStoreSet).not.toHaveBeenCalledWith('sitePolicy', expect.anything());
      expect(mockRpcRequest).not.toHaveBeenCalledWith('policy.approve', expect.anything());
    });

    type MultiSite = {
      key: string | null;
      host?: string;
      axis: 'read' | 'act';
      sensitive?: boolean;
    };
    type StoredPolicy = {
      version: 1;
      sites: Record<
        string,
        { read: 'allow' | 'ask' | 'block'; act: 'allow' | 'ask' | 'block'; updatedAt: number }
      >;
    };

    /** 多站点合并确认：request.sites 只包含待确认（ask）站点。 */
    async function startMultiSiteApproval(
      decision: 'allow-once' | 'allow-always' | 'block',
      sites: MultiSite[],
      existingPolicy?: StoredPolicy,
    ) {
      const { result } = renderHook(() => useAgent());
      const onConfirm = vi.fn();
      result.current.setCallbacks({ onConfirm, onMessage: vi.fn() });
      // 持久化是「读取当前策略 → 写回」，用可变存储让多次决定累积而不是互相覆盖。
      const storePolicy: StoredPolicy = existingPolicy ?? { version: 1, sites: {} };
      mockConfigStoreGet.mockImplementation(async (key: string) =>
        key === 'sitePolicy' ? storePolicy : null,
      );
      mockConfigStoreSet.mockImplementation(async (key: string, value: StoredPolicy) => {
        if (key === 'sitePolicy') Object.assign(storePolicy, value);
      });

      mockRun.mockImplementation(async () => {
        if (state.capturedApprovalFn) {
          await state.capturedApprovalFn({
            toolName: 'page_read_many',
            params: { tabIds: [1, 2] },
            affectedObjects: [
              { type: 'page', id: '1', title: 'Ask', url: 'https://ask.test/' },
              { type: 'page', id: '2', title: 'Allowed', url: 'https://allowed.test/' },
            ],
            reason: '高风险操作',
            riskLevel: 'high',
            sites,
          } as never);
        }
        return { finalMessage: '完成', toolCalls: [] };
      });

      let runPromise: Promise<void> = Promise.resolve();
      await act(async () => {
        runPromise = result.current.run('conv-1', '读取多个页面', provider, 'gpt-4o');
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await waitFor(() => expect(onConfirm).toHaveBeenCalled());

      await act(async () => {
        result.current.resolveConfirm(decision);
      });
      await act(async () => {
        await runPromise;
      });
      return result;
    }

    it('多站点「阻止」只持久化待确认站点，已 allow 站点保持原样', async () => {
      const existingPolicy: StoredPolicy = {
        version: 1,
        sites: { 'allowed.com': { read: 'allow', act: 'ask', updatedAt: 1 } },
      };
      await startMultiSiteApproval(
        'block',
        [{ key: 'ask.com', host: 'ask.com', axis: 'read' }],
        existingPolicy,
      );

      expect(mockConfigStoreSet).toHaveBeenCalledWith('sitePolicy', {
        version: 1,
        sites: {
          'allowed.com': { read: 'allow', act: 'ask', updatedAt: 1 },
          'ask.com': { read: 'block', act: 'ask', updatedAt: expect.any(Number) },
        },
      });
    });

    it('多站点「始终允许」只持久化待确认站点，已 allow 站点保持原样', async () => {
      const existingPolicy: StoredPolicy = {
        version: 1,
        sites: { 'allowed.com': { read: 'allow', act: 'ask', updatedAt: 1 } },
      };
      await startMultiSiteApproval(
        'allow-always',
        [{ key: 'ask.com', host: 'ask.com', axis: 'read' }],
        existingPolicy,
      );

      expect(mockConfigStoreSet).toHaveBeenCalledWith('sitePolicy', {
        version: 1,
        sites: {
          'allowed.com': { read: 'allow', act: 'ask', updatedAt: 1 },
          'ask.com': { read: 'allow', act: 'ask', updatedAt: expect.any(Number) },
        },
      });
    });

    it('全部站点都是 ask 时仍持久化全部待确认站点', async () => {
      await startMultiSiteApproval('block', [
        { key: 'a.com', axis: 'read' },
        { key: 'b.com', axis: 'read' },
      ]);

      const lastPolicyCall = mockConfigStoreSet.mock.calls
        .filter(([key]) => key === 'sitePolicy')
        .at(-1);
      expect(lastPolicyCall?.[1]).toEqual({
        version: 1,
        sites: {
          'a.com': { read: 'block', act: 'ask', updatedAt: expect.any(Number) },
          'b.com': { read: 'block', act: 'ask', updatedAt: expect.any(Number) },
        },
      });
    });

    it('多站点含敏感目标时敏感站点不写入始终允许', async () => {
      await startMultiSiteApproval('allow-always', [
        { key: 'ask.com', axis: 'read' },
        { key: 'secret.com', axis: 'read', sensitive: true },
      ]);

      const lastPolicyCall = mockConfigStoreSet.mock.calls
        .filter(([key]) => key === 'sitePolicy')
        .at(-1);
      const saved = lastPolicyCall?.[1] as StoredPolicy;
      expect(saved.sites['ask.com']).toMatchObject({ read: 'allow' });
      expect(saved.sites['secret.com']).toBeUndefined();
    });

    it('运行起点加载的站点策略传给 adapter', async () => {
      const sitePolicy = {
        version: 1,
        sites: { 'example.com': { read: 'allow', act: 'block', updatedAt: 1 } },
      };
      mockConfigStoreGet.mockImplementation(async (key: string) =>
        key === 'sitePolicy' ? sitePolicy : null,
      );
      const { result } = renderHook(() => useAgent());
      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });

      expect(state.capturedAdapterArgs[0]![5]).toMatchObject({ sitePolicy });
    });
  });

  describe('Agent 工作区', () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };

    function mockWorkspaceRpc(overrides: Record<string, unknown> = {}) {
      mockRpcRequest.mockImplementation(async (method: string) => {
        if (method in overrides) {
          const value = overrides[method];
          if (value instanceof Error) throw value;
          return value;
        }
        if (method === 'browser.getState') {
          return { windows: [], tabs: [], tabGroups: [], capturedAt: 1 };
        }
        if (method === 'tabGroups.query') return [];
        if (method === 'tabs.group') return { groupId: 5 };
        if (method === 'tabGroups.update') return { groupId: 5 };
        if (method === 'tabs.get') return { id: 42, groupId: 5, windowId: 1 };
        if (method === 'policy.approve') return { success: true };
        if (method === 'tabs.remove') return { removedCount: 1 };
        throw new Error(`unexpected ${method}`);
      });
    }

    function openedTabRecord(toolCallId = 'call-open') {
      return {
        toolName: 'tab_open',
        params: { url: 'https://example.com' },
        result: { success: true, data: { id: 42, windowId: 1 } },
        riskLevel: 'low' as const,
        confirmed: true,
        timestamp: 1,
        toolCallId,
      };
    }

    it('tab_open 成功后自动创建 Agent 分组并上报工作区', async () => {
      mockConvGet.mockResolvedValue({ title: '整理标签', titleGenerated: true });
      mockWorkspaceRpc();
      const record = openedTabRecord();
      mockRun.mockImplementation(async ({ callbacks }: any) => {
        callbacks.onToolCall(record);
        return { finalMessage: '完成', toolCalls: [record] };
      });
      const onWorkspace = vi.fn();
      const { result } = renderHook(() => useAgent());
      result.current.setCallbacks({ onWorkspace });

      await act(async () => {
        await result.current.run('conv-1', '打开一个页面', provider, 'gpt-4o');
      });

      await waitFor(() => {
        expect(onWorkspace).toHaveBeenLastCalledWith(
          expect.objectContaining({
            groupTitle: expect.stringMatching(/^Agent · 整理标签 · #[a-z0-9]{6}$/),
            tabIds: [42],
            groupId: 5,
            windowId: 1,
          }),
          'conv-1',
        );
      });
      expect(mockRpcRequest).toHaveBeenCalledWith('tabs.group', {
        tabIds: [42],
        createProperties: { windowId: 1 },
      });
      await waitFor(() => {
        expect(mockConvUpdate).toHaveBeenCalledWith(
          'conv-1',
          expect.objectContaining({
            agentWorkspace: expect.objectContaining({
              groupTitle: expect.stringMatching(/^Agent · 整理标签 · #[a-z0-9]{6}$/),
              tabIds: [42],
            }),
          }),
        );
      });
      expect(result.current.status).toBe('idle');
      expect(result.current.error).toBeNull();
    });

    it('分组 API 失败时静默降级：运行完成且标签仍记录', async () => {
      mockConvGet.mockResolvedValue(undefined);
      mockWorkspaceRpc({
        'tabGroups.query': new Error('unavailable'),
        'tabs.group': new Error('unavailable'),
      });
      const record = openedTabRecord();
      mockRun.mockImplementation(async ({ callbacks }: any) => {
        callbacks.onToolCall(record);
        return { finalMessage: '完成', toolCalls: [record] };
      });
      const onWorkspace = vi.fn();
      const { result } = renderHook(() => useAgent());
      result.current.setCallbacks({ onWorkspace });

      await act(async () => {
        await result.current.run('conv-1', '打开页面', provider, 'gpt-4o');
      });

      await waitFor(() => {
        expect(onWorkspace).toHaveBeenLastCalledWith(
          expect.objectContaining({ tabIds: [42] }),
          'conv-1',
        );
      });
      const lastWorkspace = onWorkspace.mock.calls.at(-1)?.[0] as { groupId?: number };
      expect(lastWorkspace.groupId).toBeUndefined();
      expect(result.current.status).toBe('idle');
    });

    it('closeWorkspaceTabs 只关闭记录中通过分组校验的标签并持久化清理结果', async () => {
      mockWorkspaceRpc({
        'tabGroups.query': [
          { id: 5, title: 'Agent · 整理标签', windowId: 1, color: 'blue', collapsed: false },
        ],
      });
      mockConvGet.mockResolvedValue({
        agentWorkspace: {
          groupTitle: 'Agent · 整理标签',
          tabIds: [42],
          groupId: 5,
          windowId: 1,
          createdAt: 1,
        },
      });
      const { result } = renderHook(() => useAgent());

      let next: any;
      await act(async () => {
        next = await result.current.closeWorkspaceTabs('conv-1');
      });

      expect(mockRpcRequest).toHaveBeenCalledWith('policy.approve', {
        riskLevel: 'high',
        targetIds: [42],
      });
      expect(mockRpcRequest).toHaveBeenCalledWith('tabs.remove', { tabIds: [42] });
      expect(next).toMatchObject({ record: { tabIds: [] }, closedTabIds: [42] });
      expect(mockConvUpdate).toHaveBeenCalledWith('conv-1', {
        agentWorkspace: null,
      });
    });

    it('新运行开始时清空上一轮工作区，即使本轮没有打开标签', async () => {
      mockWorkspaceRpc();
      mockConvGet.mockResolvedValue({ title: '整理标签', titleGenerated: true });
      mockRun.mockResolvedValue({ finalMessage: '完成', toolCalls: [] });
      const onWorkspace = vi.fn();
      const { result } = renderHook(() => useAgent());
      result.current.setCallbacks({ onWorkspace });

      await act(async () => {
        await result.current.run('conv-1', '不需要打开标签', provider, 'gpt-4o');
      });

      expect(onWorkspace).toHaveBeenCalledWith(null, 'conv-1');
      expect(mockConvUpdate).toHaveBeenCalledWith('conv-1', { agentWorkspace: null });
    });

    it('入组 RPC 挂起期间点击关闭：旧入组结果不会回写已清空的记录', async () => {
      let resolveGroup: (value: unknown) => void = () => {};
      const groupGate = new Promise((resolve) => {
        resolveGroup = resolve;
      });
      let queryCalls = 0;
      mockRpcRequest.mockImplementation(async (method: string) => {
        if (method === 'browser.getState') {
          return { windows: [], tabs: [], tabGroups: [], capturedAt: 1 };
        }
        if (method === 'tabGroups.query') {
          queryCalls += 1;
          return queryCalls === 1
            ? []
            : [
                {
                  id: 5,
                  title: 'Agent · 打开一个页面',
                  windowId: 1,
                  color: 'blue',
                  collapsed: false,
                },
              ];
        }
        if (method === 'tabs.group') return groupGate;
        if (method === 'tabGroups.update') return { groupId: 5 };
        if (method === 'tabs.get') return { id: 42, groupId: 5, windowId: 1 };
        if (method === 'policy.approve') return { success: true };
        if (method === 'tabs.remove') return { removedCount: 1 };
        throw new Error(`unexpected ${method}`);
      });
      mockConvGet.mockResolvedValue(undefined);
      const record = openedTabRecord();
      mockRun.mockImplementation(async ({ callbacks }: any) => {
        callbacks.onToolCall(record);
        return { finalMessage: '完成', toolCalls: [record] };
      });
      const { result } = renderHook(() => useAgent());

      await act(async () => {
        await result.current.run('conv-1', '打开一个页面', provider, 'gpt-4o');
      });

      let closePromise: Promise<unknown> = Promise.resolve();
      act(() => {
        closePromise = result.current.closeWorkspaceTabs('conv-1');
      });
      // 关闭在等待入组链；放行 RPC 后旧链不能把 tabIds 写回。
      await act(async () => {
        resolveGroup({ groupId: 5 });
        await closePromise;
      });

      const lastUpdate = mockConvUpdate.mock.calls.at(-1)?.[1] as {
        agentWorkspace?: { tabIds?: number[] } | null;
      };
      expect(lastUpdate.agentWorkspace).toBeNull();
      expect(mockConvUpdate).not.toHaveBeenLastCalledWith('conv-1', {
        agentWorkspace: expect.objectContaining({ tabIds: [42] }),
      });
    });

    it('collapseWorkspaceGroup 只折叠分组并持久化', async () => {
      mockWorkspaceRpc({
        'tabGroups.query': [
          { id: 5, title: 'Agent · 整理标签', windowId: 1, color: 'blue', collapsed: false },
        ],
      });
      mockConvGet.mockResolvedValue({
        agentWorkspace: {
          groupTitle: 'Agent · 整理标签',
          tabIds: [42],
          windowId: 1,
          createdAt: 1,
        },
      });
      const { result } = renderHook(() => useAgent());

      await act(async () => {
        await result.current.collapseWorkspaceGroup('conv-1');
      });

      expect(mockRpcRequest).toHaveBeenCalledWith('tabGroups.update', {
        groupId: 5,
        updateProperties: { collapsed: true },
      });
      expect(mockRpcRequest).not.toHaveBeenCalledWith('tabs.remove', expect.anything());
      expect(mockConvUpdate).toHaveBeenCalledWith('conv-1', {
        agentWorkspace: expect.objectContaining({ groupId: 5 }),
      });
    });

    it('restoreWorkspace 校验失效记录并清除持久化', async () => {
      mockWorkspaceRpc({ 'tabGroups.query': [] });
      const invalid = {
        groupTitle: 'Agent · 整理标签',
        tabIds: [42],
        groupId: 5,
        windowId: 1,
        createdAt: 1,
      };
      const { result } = renderHook(() => useAgent());

      let restored: unknown;
      await act(async () => {
        restored = await result.current.restoreWorkspace('conv-1', invalid);
      });

      expect(restored).toBeNull();
      expect(mockConvUpdate).toHaveBeenCalledWith('conv-1', { agentWorkspace: null });
    });

    it('没有工作区记录时清理动作直接返回 null', async () => {
      mockWorkspaceRpc();
      mockConvGet.mockResolvedValue(undefined);
      const { result } = renderHook(() => useAgent());

      await expect(result.current.closeWorkspaceTabs('conv-1')).resolves.toBeNull();
      await expect(result.current.collapseWorkspaceGroup('conv-1')).resolves.toBeNull();
    });
  });

  describe('运行摘要（F10）', () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };

    const summary = {
      steps: 2,
      durationMs: 1500,
      toolCalls: 1,
      failures: 0,
      changes: 1,
      handovers: 0,
      outcome: 'complete' as const,
      timeline: [
        { toolName: 'bookmark_add', riskLevel: 'medium' as const, status: 'success' as const },
      ],
    };

    it('成功运行把 output.runSummary 附到最终 assistant 气泡', async () => {
      mockRun.mockResolvedValue({
        finalMessage: '操作完成',
        toolCalls: [],
        tokenUsage: { prompt: 10, completion: 5 },
        runSummary: summary,
      });

      const { result } = renderHook(() => useAgent());
      const onMessage = vi.fn();
      result.current.setCallbacks({ onMessage });

      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });

      const assistant = onMessage.mock.calls
        .map((call: unknown[]) => call[0] as UIMessage)
        .filter((msg) => msg.role === 'assistant')
        .at(-1);
      expect(assistant?.content).toBe('操作完成');
      expect(assistant?.runSummary).toEqual(summary);
    });

    it('中止运行时用回调收到的摘要补到中止气泡', async () => {
      mockRun.mockImplementation(
        async (input: { callbacks?: { onRunSummary?: (s: unknown) => void } }) => {
          input.callbacks?.onRunSummary?.(summary);
          const abortError = new Error('aborted');
          abortError.name = 'AbortError';
          throw abortError;
        },
      );

      const { result } = renderHook(() => useAgent());
      const onMessage = vi.fn();
      result.current.setCallbacks({ onMessage });

      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });

      const assistant = onMessage.mock.calls
        .map((call: unknown[]) => call[0] as UIMessage)
        .filter((msg) => msg.role === 'assistant')
        .at(-1);
      expect(assistant?.runSummary).toEqual(summary);
      expect(result.current.lastRunOutcome).toBe('abort');
    });

    it('出错运行时同样附上摘要', async () => {
      mockRun.mockImplementation(
        async (input: { callbacks?: { onRunSummary?: (s: unknown) => void } }) => {
          input.callbacks?.onRunSummary?.({ ...summary, outcome: 'error' });
          throw new Error('网络错误');
        },
      );

      const { result } = renderHook(() => useAgent());
      const onMessage = vi.fn();
      result.current.setCallbacks({ onMessage });

      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });

      const assistant = onMessage.mock.calls
        .map((call: unknown[]) => call[0] as UIMessage)
        .filter((msg) => msg.role === 'assistant')
        .at(-1);
      expect(assistant?.runSummary).toMatchObject({ outcome: 'error' });
      expect(result.current.error).toBe('网络错误');
    });

    it('有工具调用且无最终文本时仍输出带摘要的 assistant 气泡', async () => {
      mockRun.mockResolvedValue({
        finalMessage: '',
        toolCalls: [
          {
            toolName: 'tabs_query',
            params: {},
            result: { success: true, data: [] },
            riskLevel: 'low' as const,
            confirmed: true,
            timestamp: Date.now(),
            toolCallId: 'call-1',
          },
        ],
        runSummary: summary,
      });

      const { result } = renderHook(() => useAgent());
      const onMessage = vi.fn();
      result.current.setCallbacks({ onMessage });

      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });

      const assistant = onMessage.mock.calls
        .map((call: unknown[]) => call[0] as UIMessage)
        .filter((msg) => msg.role === 'assistant')
        .at(-1);
      expect(assistant?.runSummary).toEqual(summary);
      expect(assistant?.status).toBe('complete');
    });

    it('没有摘要时最终气泡不携带 runSummary', async () => {
      mockRun.mockResolvedValue({ finalMessage: '完成', toolCalls: [] });
      const { result } = renderHook(() => useAgent());
      const onMessage = vi.fn();
      result.current.setCallbacks({ onMessage });

      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });

      const assistant = onMessage.mock.calls
        .map((call: unknown[]) => call[0] as UIMessage)
        .filter((msg) => msg.role === 'assistant')
        .at(-1);
      expect(assistant?.runSummary).toBeUndefined();
    });
  });

  describe('运行引擎边界分支', () => {
    const provider = {
      id: 'test',
      name: 'Test',
      endpoint: 'https://api.test.com',
      apiKey: 'key',
      models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
      isLocal: false,
    };
    const basePlan = {
      id: 'plan-9',
      goal: '整理',
      sites: [],
      allowedTools: [],
      steps: [{ description: '步骤', sideEffect: 'none' as const }],
      expectedChanges: [],
      status: 'proposed' as const,
      createdAt: 1,
    };

    it('流式文本/思考/工具生命周期与 selectedTabs/modelConfig/已批准计划透传', async () => {
      mockRun.mockImplementation(async (input: any) => {
        input.callbacks.onReasoningChunk?.('思考');
        input.callbacks.onStreamChunk?.('先说明');
        input.callbacks.onToolStart?.({
          toolName: 'tabs_close',
          sideEffect: 'write',
          riskLevel: 'high',
        });
        input.callbacks.onToolEnd?.({
          toolName: 'tabs_close',
          sideEffect: 'write',
          riskLevel: 'high',
        });
        input.callbacks.onToolCall?.({
          toolName: 'tabs_close',
          params: { tabId: 1 },
          result: { success: false, error: '关闭失败' },
          riskLevel: 'high',
          confirmed: true,
          timestamp: 1,
        });
        input.callbacks.onToolCall?.({
          toolName: 'task_propose_plan',
          params: {},
          result: { success: true, data: { plan: basePlan } },
          riskLevel: 'low',
          confirmed: true,
          timestamp: 2,
        });
        input.callbacks.onToolCall?.({
          toolName: 'task_propose_plan',
          params: {},
          result: { success: true, data: {} },
          riskLevel: 'low',
          confirmed: true,
          timestamp: 2,
        });
        input.callbacks.onStreamChunk?.('后续');
        return {
          finalMessage: '最终回复',
          toolCalls: [
            {
              toolName: 'tabs_close',
              params: {},
              result: { success: false, error: '失败' },
              riskLevel: 'high',
              confirmed: true,
              timestamp: 3,
            },
            {
              toolName: 'tab_open',
              params: { url: 'https://a.test' },
              result: { success: true, data: { id: 5, windowId: 1, url: 'https://a.test' } },
              riskLevel: 'low',
              confirmed: true,
              timestamp: 4,
            },
          ],
          tokenUsage: { prompt: 3, completion: 4 },
        };
      });
      const { result } = renderHook(() => useAgent());
      const onMessage = vi.fn();
      const onTokenUsage = vi.fn();
      result.current.setCallbacks({ onMessage, onTokenUsage });
      const pageTarget = {
        windowId: 2,
        tabId: 1,
        url: 'https://a.test',
        boundAt: 1,
      };

      await act(async () => {
        await result.current.run(
          'conv-1',
          '你好',
          provider,
          'gpt-4o',
          undefined,
          { id: 'gpt-4o', name: 'gpt-4o', limit: { context: 16000 } },
          { ...basePlan, status: 'approved' },
          undefined,
          [{ id: 1, windowId: 2, title: 'T', url: 'https://t.test' }, { id: 2 }],
          pageTarget,
        );
      });

      const input = mockRun.mock.calls[0]![0] as any;
      expect(input.selectedTabs).toEqual([
        { tabId: 1, windowId: 2, title: 'T', url: 'https://t.test' },
        { tabId: 2 },
      ]);
      expect(input.pageTarget).toEqual(pageTarget);
      expect(state.capturedAdapterArgs.at(-1)?.[5]).toMatchObject({
        contextWindowTokens: 16000,
      });
      const messages = onMessage.mock.calls.map((c: unknown[]) => c[0] as UIMessage);
      expect(messages.some((m) => m.plan?.id === 'plan-9')).toBe(true);
      expect(messages.some((m) => m.toolCallDisplay?.name === 'tabs_close')).toBe(true);
      expect(onTokenUsage).toHaveBeenCalledWith({ prompt: 3, completion: 4 });
      expect(result.current.status).toBe('idle');
    });

    it('审批请求缺省受影响对象/站点键时的票据签发失败与站点保存失败不阻塞拒绝', async () => {
      mockRun.mockImplementation(async () => {
        if (!state.capturedApprovalFn) return { finalMessage: 'skip', toolCalls: [] };
        await state.capturedApprovalFn({
          toolName: 'tabs_close',
          params: { tabId: 1, tabIds: [2], windowId: 3 },
          reason: '危险',
          riskLevel: 'critical',
          suspiciousContent: true,
          site: { key: null, host: 'x.test', axis: 'read', sensitive: true },
          siteKey: undefined,
        } as never);
        return { finalMessage: '完成', toolCalls: [] };
      });
      mockRpcRequest.mockRejectedValueOnce(new Error('policy fail'));
      const { result } = renderHook(() => useAgent());
      const onConfirm = vi.fn();
      result.current.setCallbacks({ onConfirm, onMessage: vi.fn() });
      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run('conv-1', '关闭', provider, 'gpt-4o');
      });
      await waitFor(() => expect(onConfirm).toHaveBeenCalled());
      const req = onConfirm.mock.calls[0]![0] as ConfirmRequest;
      expect(req.affectedObjects).toEqual([]);
      expect(req.warnings[0]).toContain('危险');
      await act(async () => {
        result.current.resolveConfirm('allow-always');
      });
      await act(async () => {
        await runPromise;
      });
      expect(mockRpcRequest).toHaveBeenCalledWith(
        'policy.approve',
        expect.objectContaining({ riskLevel: 'critical', targetIds: [1, 3, 2] }),
      );
      expect(result.current.status).toBe('idle');

      // 阻止站点时站点策略保存失败：仍拒绝并继续
      mockRun.mockImplementation(async () => {
        if (!state.capturedApprovalFn) return { finalMessage: 'skip', toolCalls: [] };
        await state.capturedApprovalFn({
          toolName: 'page_read_content',
          params: { url: 'https://example.com/a' },
          reason: '',
          riskLevel: 'low',
          site: { key: 'example.com', host: 'example.com', axis: 'read' },
          siteKey: 'example.com',
        } as never);
        return { finalMessage: '完成', toolCalls: [] };
      });
      mockConfigStoreSet.mockRejectedValueOnce(new Error('save fail'));
      const second = renderHook(() => useAgent());
      const onConfirm2 = vi.fn();
      second.result.current.setCallbacks({ onConfirm: onConfirm2, onMessage: vi.fn() });
      let runPromise2: Promise<void> = Promise.resolve();
      act(() => {
        runPromise2 = second.result.current.run('conv-1', '读取', provider, 'gpt-4o');
      });
      await waitFor(() => expect(onConfirm2).toHaveBeenCalled());
      await act(async () => {
        second.result.current.resolveConfirm('block');
      });
      await act(async () => {
        await runPromise2;
      });
      expect(mockConfigStoreSet).toHaveBeenCalled();
      expect(second.result.current.status).toBe('idle');
    });

    it('数据授权回调、无订阅回调与中止结算，以及空闲时同步计划状态', async () => {
      mockRun.mockImplementation(async (input: any) => {
        const outcome = await input.callbacks.onRequestDataGrant({
          providerId: 'p',
          providerName: 'P',
          sensitivity: 'sensitive',
          reason: 'r',
          purpose: 'chat',
        });
        return { finalMessage: outcome, toolCalls: [] };
      });
      const { result } = renderHook(() => useAgent());
      const onDataGrant = vi.fn();
      result.current.setCallbacks({ onDataGrant, onMessage: vi.fn() });
      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run('conv-1', '敏感', provider, 'gpt-4o');
      });
      await waitFor(() => {
        expect(onDataGrant).toHaveBeenCalled();
        expect(result.current.status).toBe('waitingConfirmation');
      });
      await act(async () => {
        result.current.resolveDataGrant('once');
      });
      await act(async () => {
        await runPromise;
      });
      expect(result.current.status).toBe('idle');

      // 没有数据授权订阅时按拒绝结算
      mockRun.mockImplementation(async (input: any) => {
        const outcome = await input.callbacks.onRequestDataGrant({
          providerId: 'p',
          providerName: 'P',
          sensitivity: 'sensitive',
          reason: 'r',
          purpose: 'chat',
        });
        return { finalMessage: outcome, toolCalls: [] };
      });
      const second = renderHook(() => useAgent());
      second.result.current.setCallbacks({});
      await act(async () => {
        await second.result.current.run('conv-1', '敏感', provider, 'gpt-4o');
      });
      expect(second.result.current.status).toBe('idle');

      // 中止时结算待处理数据授权为拒绝
      let outcomeValue: string | undefined;
      mockRun.mockImplementation(async (input: any) => {
        outcomeValue = await input.callbacks.onRequestDataGrant({
          providerId: 'p',
          providerName: 'P',
          sensitivity: 'sensitive',
          reason: 'r',
          purpose: 'chat',
        });
        return { finalMessage: '结束', toolCalls: [] };
      });
      const third = renderHook(() => useAgent());
      third.result.current.setCallbacks({ onDataGrant: vi.fn(), onMessage: vi.fn() });
      let runPromise3: Promise<void> = Promise.resolve();
      act(() => {
        runPromise3 = third.result.current.run('conv-1', '敏感', provider, 'gpt-4o');
      });
      await waitFor(() => expect(third.result.current.status).toBe('waitingConfirmation'));
      act(() => third.result.current.abort());
      await act(async () => {
        await runPromise3;
      });
      expect(outcomeValue).toBe('deny');

      // 空闲时同步已批准计划不崩溃；运行中清空计划回到 planReview
      await act(async () => {
        await second.result.current.setApprovedPlan(null);
        await second.result.current.setApprovedPlan({ ...basePlan, status: 'approved' });
      });
    });

    it('工作区标题读取失败与保存失败不阻断运行', async () => {
      mockConvGet.mockRejectedValueOnce(new Error('read fail'));
      mockConvUpdate.mockRejectedValue(new Error('update fail'));
      mockRun.mockResolvedValue({ finalMessage: '完成', toolCalls: [] });
      const { result } = renderHook(() => useAgent());
      await act(async () => {
        await result.current.run('conv-1', '你好', provider, 'gpt-4o');
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(result.current.status).toBe('idle');
      expect(mockConvUpdate).toHaveBeenCalled();
    });

    it('审批边区：无站点阻止、票据失败、低风险可疑提示与 always 保存失败', async () => {
      const runWithApproval = async (
        request: Record<string, unknown>,
        decision: 'block' | 'allow-always',
        configure?: () => void,
      ) => {
        mockRun.mockImplementation(async () => {
          if (state.capturedApprovalFn) {
            await state.capturedApprovalFn(request as never);
          }
          return { finalMessage: '完成', toolCalls: [] };
        });
        configure?.();
        const { result } = renderHook(() => useAgent());
        const onConfirm = vi.fn();
        result.current.setCallbacks({ onConfirm, onMessage: vi.fn() });
        let runPromise: Promise<void> = Promise.resolve();
        act(() => {
          runPromise = result.current.run('conv-1', '操作', provider, 'gpt-4o');
        });
        await waitFor(() => expect(onConfirm).toHaveBeenCalled());
        await act(async () => {
          result.current.resolveConfirm(decision);
        });
        await act(async () => {
          await runPromise;
        });
        return { onConfirm, result };
      };

      // 无 site/sites 的 block：targets 回退空数组，不写站点策略
      const first = await runWithApproval(
        {
          toolName: 'tabs_close',
          params: { tabId: 1 },
          reason: '',
          riskLevel: 'low',
          affectedObjects: [],
        },
        'block',
      );
      expect(mockConfigStoreSet).not.toHaveBeenCalled();
      expect(first.result.current.status).toBe('idle');

      // 低风险 + suspiciousContent：警告文案仍展示
      const second = await runWithApproval(
        {
          toolName: 'page_read_content',
          params: { url: 'https://example.com/a' },
          reason: '可疑内容',
          riskLevel: 'low',
          suspiciousContent: true,
          affectedObjects: [],
        },
        'block',
      );
      expect((second.onConfirm.mock.calls[0]![0] as ConfirmRequest).warnings[0]).toContain(
        '可疑内容',
      );

      // 高风险审批票据签发失败：仍继续，由后台 fail closed 拒绝动作
      const third = await runWithApproval(
        {
          toolName: 'tabs_close',
          params: { tabId: 1 },
          reason: '',
          riskLevel: 'high',
          affectedObjects: [],
        },
        'allow-always',
        () => {
          mockRpcRequest.mockImplementation(async (method: string) => {
            if (method === 'policy.approve') throw new Error('ticket fail');
            return { windows: [], tabs: [], tabGroups: [], capturedAt: 1 };
          });
        },
      );
      expect(third.result.current.status).toBe('idle');

      // 站点 allow-always 保存失败不影响本次批准
      const fourth = await runWithApproval(
        {
          toolName: 'page_read_content',
          params: { url: 'https://example.com/a' },
          reason: '',
          riskLevel: 'low',
          affectedObjects: [],
          site: { key: 'example.com', host: 'example.com', axis: 'read' },
          siteKey: 'example.com',
        },
        'allow-always',
        () => {
          mockConfigStoreSet.mockRejectedValueOnce(new Error('save fail'));
        },
      );
      expect(fourth.result.current.status).toBe('idle');
    });

    it('已批准计划消费回调、计划空状态同步与恢复工作区候选来源分支', async () => {
      const onPlanConsumed = vi.fn();
      mockRun.mockImplementation(async (input: any) => {
        input.callbacks.onToolCall?.({
          toolName: 'task_propose_plan',
          params: {},
          result: { success: true, data: { plan: basePlan } },
          riskLevel: 'low',
          confirmed: true,
          timestamp: 1,
        });
        return new Promise((resolve) => {
          (globalThis as { __releasePlanRun?: () => void }).__releasePlanRun = () =>
            resolve({ finalMessage: '完成', toolCalls: [] });
        });
      });
      const { result } = renderHook(() => useAgent());
      let runPromise: Promise<void> = Promise.resolve();
      act(() => {
        runPromise = result.current.run(
          'conv-1',
          '计划',
          provider,
          'gpt-4o',
          undefined,
          undefined,
          { ...basePlan, status: 'approved' },
          onPlanConsumed,
        );
      });
      await waitFor(() => expect(result.current.status).toBe('planReview'));
      await act(async () => {
        await result.current.setApprovedPlan(null);
      });
      expect(result.current.status).toBe('planReview');
      await act(async () => {
        await result.current.setApprovedPlan({ ...basePlan, status: 'approved' });
      });
      expect(result.current.status).toBe('running');
      act(() => (globalThis as { __releasePlanRun?: () => void }).__releasePlanRun?.());
      await act(async () => {
        await runPromise;
      });
      expect(onPlanConsumed).toHaveBeenCalled();

      // restoreWorkspace: 无缓存且会话无记录 -> null；再次调用命中缓存 null 分支
      mockConvGet.mockResolvedValue(undefined);
      const workspaceHook = renderHook(() => useAgent());
      await expect(workspaceHook.result.current.restoreWorkspace('conv-empty')).resolves.toBeNull();
      await expect(workspaceHook.result.current.restoreWorkspace('conv-empty')).resolves.toBeNull();
    });
  });
});

describe('跨站续跑引擎路径（#449）', () => {
  const provider = {
    id: 'test',
    name: 'Test',
    endpoint: 'https://api.test.com',
    apiKey: 'key',
    models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
    isLocal: false,
  };
  const pageA = { windowId: 1, tabId: 7, url: 'https://a.test/', title: 'A', boundAt: 1 };
  const pauseInfo = {
    reason: 'unexpected-navigation' as const,
    canResume: true,
    pausedAt: 10,
    lastProgress: {
      completedToolCalls: 1,
      lastTool: { toolName: 'tab_navigate', sideEffect: 'navigation' as const },
      expectedUrl: 'https://b.test/item',
      tabId: 7,
      windowId: 1,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.capturedApprovalFn = null;
    state.capturedAdapterArgs = [];
    mockRun.mockReset();
    mockRun.mockResolvedValue({ finalMessage: '完成', toolCalls: [] });
    mockAbort.mockReset();
    mockGenerateTitle.mockReset();
    mockGenerateTitle.mockResolvedValue(undefined);
    mockConfigStoreGet.mockReset();
    mockConfigStoreGet.mockResolvedValue(null);
    mockConfigStoreSet.mockReset();
    mockConfigStoreSet.mockResolvedValue(undefined);
    mockRpcRequest.mockReset();
    mockRpcRequest.mockResolvedValue({ windows: [], tabs: [], tabGroups: [], capturedAt: 1 });
    mockConvGet.mockReset();
    mockConvGet.mockResolvedValue(undefined);
    mockConvUpdate.mockReset();
    mockConvUpdate.mockResolvedValue(undefined);
  });

  it('页面任务暂停：保留已知片段为 interrupted、不追加中止文案并暴露暂停信息', async () => {
    const messages: UIMessage[] = [];
    const pauses: unknown[] = [];
    mockRun.mockImplementation(async (input: any) => {
      input.callbacks.onStreamChunk?.('已知片段');
      input.callbacks.onToolStart?.({
        toolName: 'page_read',
        sideEffect: 'none',
        riskLevel: 'low',
      });
      input.callbacks.onToolEnd?.({ toolName: 'page_read', sideEffect: 'none', riskLevel: 'low' });
      input.callbacks.onPageTargetUpdated?.({
        windowId: 1,
        tabId: 7,
        url: 'https://b.test/item',
        boundAt: 2,
      });
      input.callbacks.onPageTaskPause?.(pauseInfo);
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    });
    const { result } = renderHook(() => useAgent());
    act(() => {
      result.current.setCallbacks({
        onMessage: (message) => messages.push(message),
        onPageTaskPause: (info) => pauses.push(info),
      });
    });
    await act(async () => {
      await result.current.run(
        'conv-1',
        'q',
        provider,
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        pageA,
      );
    });
    expect(pauses).toEqual([pauseInfo]);
    expect(result.current.runState).toBe('interrupted');
    expect(result.current.pause).toEqual(pauseInfo);
    const interrupted = messages.find(
      (m) => m.role === 'assistant' && m.runStatus === 'interrupted',
    );
    expect(interrupted?.content).toContain('已知片段');
    expect(interrupted?.content).not.toContain('操作已中止');
    expect(mockAbort).toHaveBeenCalled();
  });

  it('只读续跑不预取页面/不注入正文，仅传低敏检查点且不新增用户消息/标题生成', async () => {
    const messages: UIMessage[] = [];
    let capturedInput: any;
    mockRpcRequest.mockImplementation(async () => ({
      windows: [],
      tabs: [],
      tabGroups: [],
      capturedAt: 1,
    }));
    mockRun.mockImplementation(async (input: any) => {
      capturedInput = input;
      return { finalMessage: '继续完成', toolCalls: [] };
    });
    const { result } = renderHook(() => useAgent());
    act(() => {
      result.current.setCallbacks({ onMessage: (message) => messages.push(message) });
    });
    const runFn = result.current.run as unknown as (...args: any[]) => Promise<void>;
    const previous = {
      completedToolCalls: 1,
      lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' as const },
      expectedNavigation: createExpectedNavigation({
        tabId: 7,
        windowId: 1,
        fromUrl: 'https://a.test',
        toUrl: 'https://b.test/item',
        toolName: 'tab_navigate',
        requestedAt: 1,
      })!,
      originTab: { tabId: 7, windowId: 1, displayUrl: 'https://a.test' },
      permissionFingerprint: 'fp-old',
      providerId: 'test',
      model: 'gpt-4o',
    };
    await act(async () => {
      await runFn(
        'conv-1',
        '',
        provider,
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { windowId: 1, tabId: 7, url: 'https://b.test/item', title: 'B', boundAt: 2 },
        { previous },
      );
    });
    expect(mockRpcRequest).not.toHaveBeenCalledWith('content.execute', expect.anything());
    expect(capturedInput.continuation.previous.expectedNavigation).toMatchObject({
      toDisplayUrl: 'https://b.test/item',
      tabId: 7,
      windowId: 1,
    });
    expect(capturedInput.continuation.freshPageStateText).toBeUndefined();
    expect(messages.some((m) => m.role === 'user')).toBe(false);
    expect(messages.some((m) => m.role === 'assistant' && m.content === '继续完成')).toBe(true);
    expect(mockGenerateTitle).not.toHaveBeenCalled();
  });

  it('续跑不通过 content.execute 预取快照（即使内容脚本通道异常也由正常工具链路处理）', async () => {
    mockRpcRequest.mockImplementation(async (method: string) => {
      if (method === 'content.execute') throw new Error('should not prefetch');
      return { windows: [], tabs: [], tabGroups: [], capturedAt: 1 };
    });
    mockRun.mockResolvedValue({ finalMessage: '继续完成', toolCalls: [] });
    const { result } = renderHook(() => useAgent());
    const runFn = result.current.run as unknown as (...args: any[]) => Promise<void>;
    await act(async () => {
      await runFn(
        'conv-1',
        '',
        provider,
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { windowId: 1, tabId: 7, url: 'https://b.test/item', boundAt: 2 },
        {
          previous: {
            completedToolCalls: 1,
            lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' as const },
            expectedNavigation: createExpectedNavigation({
              tabId: 7,
              windowId: 1,
              fromUrl: 'https://a.test',
              toUrl: 'https://b.test/item',
              toolName: 'tab_navigate',
              requestedAt: 1,
            })!,
            originTab: { tabId: 7, windowId: 1, displayUrl: 'https://a.test' },
          },
        },
      );
    });
    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(mockRpcRequest).not.toHaveBeenCalledWith('content.execute', expect.anything());
    expect(result.current.runState).toBe('idle');
  });

  it('工具回执更新进度/预期导航/新开标签并处理缺失结果与未知工具副作用', async () => {
    const opened: unknown[] = [];
    mockRun.mockImplementation(async (input: any) => {
      const cb = input.callbacks;
      cb.onToolStart({ toolName: 'tab_open', sideEffect: 'navigation', riskLevel: 'low' });
      cb.onToolEnd({ toolName: 'tab_open', sideEffect: 'navigation', riskLevel: 'low' });
      cb.onToolCall({
        toolName: 'tab_open',
        params: { url: 'https://b.test/item' },
        result: {
          success: true,
          data: { id: 12, windowId: 1, url: 'https://b.test/item', title: 'B' },
        },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 1,
        toolCallId: 't1',
      });
      cb.onToolCall({
        toolName: 'tab_navigate',
        params: { tabId: 12, url: 'https://c.test/item' },
        result: { success: true, data: { id: 12, windowId: 1, url: 'https://c.test/item' } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 2,
        toolCallId: 't2',
      });
      cb.onToolCall({
        toolName: 'tab_navigate',
        params: { tabId: 5, url: 'https://selected.test/item' },
        result: { success: true, data: { id: 5, url: 'https://selected.test/item' } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 3,
        toolCallId: 't3',
      });
      cb.onToolCall({
        toolName: 'tab_open',
        params: { url: 'https://d.test/item', active: false },
        result: { success: true, data: { id: 13, url: 'https://d.test/item' } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 4,
        toolCallId: 't4',
      });
      cb.onToolCall({
        toolName: 'tab_open',
        params: { url: 'https://e.test/item' },
        result: { success: true, data: { id: 22 } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 4,
        toolCallId: 't4b',
      });
      cb.onToolCall({
        toolName: 'tab_navigate',
        params: { tabId: 6, url: 'https://shop-b.test/item' },
        result: { success: true, data: {} },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 4,
        toolCallId: 't4c',
      });
      cb.onToolCall({
        toolName: 'tab_navigate',
        params: { tabId: 99, url: 'https://else.test/' },
        result: { success: true, data: { id: 99 } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 4,
        toolCallId: 't4d',
      });
      cb.onToolCall({
        toolName: 'tab_open',
        params: { url: 'not a url' },
        result: { success: true, data: { id: 14, url: '' } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 5,
        toolCallId: 't5',
      });
      cb.onToolCall({
        toolName: 'unknown_tool',
        params: {},
        result: { success: false, error: 'x' },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 6,
        toolCallId: 't6',
      });
      cb.onToolCall({
        toolName: 'no_result_tool',
        params: {},
        riskLevel: 'low',
        confirmed: true,
        timestamp: 7,
      });
      cb.onToolCall({
        toolName: 'task_propose_plan',
        params: {},
        result: { success: true, data: {} },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 8,
        toolCallId: 't7',
      });
      cb.onToolCall({
        toolName: 'tab_navigate',
        params: { tabId: 12, url: 'https://d.test/item' },
        result: { success: true, data: {} },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 9,
        toolCallId: 't8',
      });
      cb.onPageTargetUpdated?.({
        windowId: 1,
        tabId: 12,
        url: 'https://c.test/item',
        boundAt: 2,
      });
      return { finalMessage: '完成', toolCalls: [] };
    });
    const { result } = renderHook(() => useAgent());
    act(() => {
      result.current.setCallbacks({ onOpenedTab: (info) => opened.push(info) });
    });
    await act(async () => {
      await result.current.run(
        'conv-1',
        '任务',
        provider,
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        [
          { id: 5, windowId: 1, url: 'https://selected.test/', title: 'S' },
          { id: 6, windowId: 1 },
        ],
        pageA,
      );
    });
    expect(opened).toHaveLength(4);
    expect(result.current.status).toBe('idle');
  });

  it('仅选中单个标签时也会以它建立运行起点原标签检查点', async () => {
    const { result } = renderHook(() => useAgent());
    await act(async () => {
      await result.current.run(
        'conv-1',
        '任务',
        provider,
        'gpt-4o',
        'low',
        undefined,
        undefined,
        undefined,
        [{ id: 5, windowId: 1, url: 'https://selected.test/' }],
      );
    });
    expect(mockRun).toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('续跑目标缺少标题时仍不注入页面正文，只传脱敏检查点', async () => {
    mockRpcRequest.mockResolvedValue({ windows: [], tabs: [], tabGroups: [], capturedAt: 1 });
    mockRun.mockImplementation(async (input: any) => {
      expect(input.continuation.freshPageStateText).toBeUndefined();
      expect(input.continuation.previous.expectedNavigation.toDisplayUrl).toBe(
        'https://b.test/item',
      );
      return { finalMessage: '完成', toolCalls: [] };
    });
    const { result } = renderHook(() => useAgent());
    const runFn = result.current.run as unknown as (...args: any[]) => Promise<void>;
    await act(async () => {
      await runFn(
        'conv-1',
        '',
        provider,
        'gpt-4o',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { windowId: 1, tabId: 7, url: 'https://b.test/item', boundAt: 2 },
        {
          previous: {
            completedToolCalls: 1,
            lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' as const },
            expectedNavigation: createExpectedNavigation({
              tabId: 7,
              windowId: 1,
              fromUrl: 'https://a.test',
              toUrl: 'https://b.test/item',
              toolName: 'tab_navigate',
              requestedAt: 1,
            })!,
            originTab: { tabId: 7, windowId: 1, displayUrl: 'https://a.test' },
          },
        },
      );
    });
    expect(mockRun).toHaveBeenCalledTimes(1);
  });
});

describe('运行进度与 pendingSideEffect 原子提交（#449 复审）', () => {
  const provider = {
    id: 'test',
    name: 'Test',
    endpoint: 'https://api.test.com',
    apiKey: 'key',
    models: { 'gpt-4o': { id: 'gpt-4o', name: 'gpt-4o' } },
    isLocal: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRun.mockReset();
    mockAbort.mockReset();
    mockGenerateTitle.mockReset();
    mockGenerateTitle.mockResolvedValue(undefined);
    mockConfigStoreGet.mockReset();
    mockConfigStoreGet.mockResolvedValue(null);
    mockRpcRequest.mockReset();
    mockRpcRequest.mockResolvedValue({ windows: [], tabs: [], tabGroups: [], capturedAt: 1 });
    mockConvGet.mockReset();
    mockConvGet.mockResolvedValue(undefined);
    mockConvUpdate.mockReset();
    mockConvUpdate.mockResolvedValue(undefined);
  });

  function createEngine() {
    const progress: Array<Record<string, unknown>> = [];
    const engine = new AgentRunEngine({
      getCallbacks: () => ({}),
      onState: () => {},
      onRunProgress: (p) => progress.push(p as Record<string, unknown>),
    });
    return { engine, progress };
  }

  it('工具已返回但进度未提交（onToolCall 缺失）时保留 pendingSideEffect 且不推进完成步骤', async () => {
    const { engine, progress } = createEngine();
    mockRun.mockImplementation(async (input: any) => {
      const cb = input.callbacks;
      cb.onToolStart({ toolName: 'page_click', sideEffect: 'write', riskLevel: 'low' });
      cb.onToolEnd({ toolName: 'page_click', sideEffect: 'write', riskLevel: 'low' });
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    });
    await engine.run('conv-1', '任务', provider, 'gpt-4o');
    expect(progress.some((p) => p.pendingSideEffect === 'write')).toBe(true);
    // 没有在 onToolEnd 提前清 pendingSideEffect，也没有推进已完成步骤
    expect(
      progress.some(
        (p) =>
          Object.prototype.hasOwnProperty.call(p, 'pendingSideEffect') &&
          p.pendingSideEffect === undefined,
      ),
    ).toBe(false);
    expect(
      progress.some(
        (p) =>
          p.continuity &&
          (p.continuity as { completedToolCalls?: number }).completedToolCalls === 1,
      ),
    ).toBe(false);
  });

  it('失败结果清 pending 但不推进进度；成功结果在同一通知中原子提交进度并清 pending', async () => {
    const { engine, progress } = createEngine();
    mockRun.mockImplementationOnce(async (input: any) => {
      const cb = input.callbacks;
      cb.onToolStart({ toolName: 'page_click', sideEffect: 'write', riskLevel: 'low' });
      cb.onToolEnd({ toolName: 'page_click', sideEffect: 'write', riskLevel: 'low' });
      cb.onToolCall({
        toolName: 'page_click',
        params: { ref: 's1:0' },
        result: { success: false, error: 'failed' },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 1,
        toolCallId: 't-fail',
      });
      return { finalMessage: '完成', toolCalls: [] };
    });
    await engine.run('conv-1', '任务', provider, 'gpt-4o');
    expect(
      progress.some(
        (p) =>
          Object.prototype.hasOwnProperty.call(p, 'pendingSideEffect') &&
          p.pendingSideEffect === undefined,
      ),
    ).toBe(true);
    expect(
      progress.some(
        (p) =>
          ((p.continuity as { completedToolCalls?: number } | undefined)?.completedToolCalls ?? 0) >
          0,
      ),
    ).toBe(false);

    progress.length = 0;
    mockRun.mockImplementationOnce(async (input: any) => {
      const cb = input.callbacks;
      cb.onToolStart({ toolName: 'page_click', sideEffect: 'write', riskLevel: 'low' });
      cb.onToolEnd({ toolName: 'page_click', sideEffect: 'write', riskLevel: 'low' });
      cb.onToolCall({
        toolName: 'page_click',
        params: { ref: 's1:0' },
        result: { success: true, data: { ok: true } },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 2,
        toolCallId: 't-ok',
      });
      return { finalMessage: '完成', toolCalls: [] };
    });
    await engine.run('conv-1', '任务', provider, 'gpt-4o');
    const atomic = progress.find(
      (p) =>
        Object.prototype.hasOwnProperty.call(p, 'pendingSideEffect') &&
        p.pendingSideEffect === undefined &&
        p.continuity &&
        (p.continuity as { completedToolCalls?: number }).completedToolCalls === 1,
    );
    expect(atomic).toBeTruthy();
    expect((atomic?.continuity as { lastCompletedTool?: unknown }).lastCompletedTool).toMatchObject(
      { toolName: 'page_click' },
    );
  });

  it('page_navigate/page_history 在运行检查点中记录预期导航与脱敏目标，忽略无效记录', async () => {
    const { engine, progress } = createEngine();
    const makeRecord = (
      toolName: string,
      params: Record<string, unknown>,
      data: Record<string, unknown>,
      timestamp: number,
    ) => ({
      toolName,
      params,
      result: { success: true, data },
      riskLevel: 'medium' as const,
      confirmed: true,
      timestamp,
      toolCallId: `t-${toolName}-${timestamp}`,
    });
    const selectedTabs = [
      { id: 8, windowId: 1, url: 'https://shop-a.test/', title: 'A' },
      { id: 9 },
    ];
    const pageTarget = {
      tabId: 7,
      windowId: 1,
      url: 'https://shop-a.test/form',
      title: 'Form',
      boundAt: 1,
    };
    mockRun.mockImplementationOnce(async (input: any) => {
      const cb = input.callbacks;
      // tab_open 记录 openedTabInfo，供后续 page_navigate 解析身份
      cb.onToolCall({
        toolName: 'tab_open',
        params: { url: 'https://opened.test/' },
        result: {
          success: true,
          data: { id: 10, windowId: 1, url: 'https://opened.test/', title: 'Opened' },
        },
        riskLevel: 'low',
        confirmed: true,
        timestamp: 1,
        toolCallId: 't-open',
      });
      cb.onToolCall(
        makeRecord(
          'page_navigate',
          { url: 'https://b.test/next' },
          { tabId: 7, url: 'https://b.test/next' },
          2,
        ),
      );
      cb.onToolCall(
        makeRecord(
          'page_history',
          { tabId: 8, action: 'back' },
          { tabId: 8, url: 'https://prev.test/' },
          3,
        ),
      );
      // data 缺 url 时回退 expected.url（selectedTabs 身份）
      cb.onToolCall(makeRecord('page_history', { tabId: 8, action: 'reload' }, { tabId: 8 }, 4));
      // openedTabInfo 身份
      cb.onToolCall(
        makeRecord(
          'page_history',
          { tabId: 10, action: 'back' },
          { tabId: 10, url: 'https://opened.test/' },
          5,
        ),
      );
      // 边界：空 URL / 非法 URL / 无身份 / 缺 tabId
      cb.onToolCall(makeRecord('page_navigate', {}, { tabId: 7 }, 60));
      cb.onToolCall(makeRecord('page_navigate', { url: '' }, { tabId: 7 }, 6));
      cb.onToolCall(makeRecord('page_navigate', { url: 'not a url' }, { tabId: 7 }, 7));
      cb.onToolCall(makeRecord('page_navigate', { url: 'https://x.test/' }, { tabId: 999 }, 8));
      cb.onToolCall(makeRecord('page_history', { action: 'back' }, {}, 9));
      return { finalMessage: '完成', toolCalls: [] };
    });
    await engine.run(
      'conv-1',
      '导航',
      provider,
      'gpt-4o',
      undefined,
      undefined,
      undefined,
      undefined,
      selectedTabs,
      pageTarget,
    );
    const navUpdates = progress
      .map(
        (entry) =>
          entry.continuity as
            | {
                expectedNavigation?: { toolName: string; toDisplayUrl: string };
                originTab?: { tabId: number };
              }
            | undefined,
      )
      .filter((c) => c?.expectedNavigation);
    expect(
      navUpdates.some(
        (c) =>
          c?.expectedNavigation?.toolName === 'page_navigate' &&
          c.expectedNavigation.toDisplayUrl === 'https://b.test/next',
      ),
    ).toBe(true);
    expect(
      navUpdates.some(
        (c) =>
          c?.expectedNavigation?.toolName === 'page_history' &&
          c.expectedNavigation.toDisplayUrl === 'https://prev.test',
      ),
    ).toBe(true);
    expect(
      navUpdates.some(
        (c) =>
          c?.expectedNavigation?.toolName === 'page_history' &&
          c.expectedNavigation.toDisplayUrl === 'https://opened.test',
      ),
    ).toBe(true);

    // 第二轮无 pageTarget / selectedTabs：缺 tabId、identity 缺失、windowId 缺失均不记录
    progress.length = 0;
    mockRun.mockImplementationOnce(async (input: any) => {
      const cb = input.callbacks;
      cb.onToolCall(makeRecord('page_navigate', { url: 'https://b.test/' }, {}, 20));
      cb.onToolCall(makeRecord('page_navigate', { url: 'https://b.test/' }, { tabId: 99 }, 21));
      cb.onToolCall(makeRecord('page_history', { tabId: 9, action: 'back' }, { tabId: 9 }, 22));
      return { finalMessage: '完成', toolCalls: [] };
    });
    await engine.run(
      'conv-1',
      '无目标',
      provider,
      'gpt-4o',
      undefined,
      undefined,
      undefined,
      undefined,
      [{ id: 9 }],
      undefined,
    );
    expect(
      progress.every(
        (entry) =>
          !(entry.continuity as { expectedNavigation?: unknown } | undefined)?.expectedNavigation,
      ),
    ).toBe(true);
  });
});

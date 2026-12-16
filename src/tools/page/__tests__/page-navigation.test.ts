import { describe, expect, it, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import { createPageHistoryTool, createPageNavigateTool } from '../page-navigation';

type Handler = (params: Record<string, unknown>) => unknown;

function createRpc(handler: Handler) {
  const request = vi.fn(async (method: string, params?: unknown) => {
    return handler({ method, ...(params as Record<string, unknown> | undefined) });
  });
  return {
    rpc: { request } as unknown as IJsonRpcClient,
    request,
  };
}

describe('page_navigate tool', () => {
  it('元数据为 page/medium/navigation/siteScoped/免确认，preflight 不含 URL', async () => {
    const executeFn = vi.fn();
    const tool = createPageNavigateTool(executeFn);
    expect(tool.name).toBe('page_navigate');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('medium');
    expect(tool.sideEffect).toBe('navigation');
    expect(tool.siteScoped).toBe(true);
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resultSensitivity).toBe('low');
    expect(tool.requireBackground).toBe(true);
    expect(tool.description).toContain('旧 page_snapshot ref 立即失效');
    expect(tool.description).toContain('native-dialog-required');
    expect(tool.schema.properties).not.toHaveProperty('selector');
    const preflight = await tool.preflight!({
      tabId: 5,
      url: 'https://secret.example/path?token=abc',
    });
    expect(preflight.affectedObjects[0]).toMatchObject({ type: 'page', id: '5' });
    expect(JSON.stringify(preflight)).not.toContain('secret.example');
    expect(preflight.warnings[0]).toContain('旧');
    const defaultPreflight = await tool.preflight!({});
    expect(defaultPreflight.affectedObjects[0]!.id).toBe('current');
  });

  it('缺少后台/非法 URL/缺少 tabId 返回结构化失败', async () => {
    const noRpc = createPageNavigateTool(vi.fn());
    expect(await noRpc.execute({ tabId: 1, url: 'https://a.test/' })).toMatchObject({
      success: false,
      reason: 'navigation-failed',
    });

    const { rpc } = createRpc(() => ({}));
    const tool = createPageNavigateTool(vi.fn(), rpc);
    for (const url of [
      '',
      'javascript:alert(1)',
      'file:///tmp/x',
      'ftp://a.test/',
      'http://[bad',
    ]) {
      const result = await tool.execute({ tabId: 1, url });
      expect(result).toMatchObject({ success: false, reason: 'invalid-url' });
    }
    const noTab = await tool.execute({ url: 'https://a.test/' });
    expect(noTab).toMatchObject({ success: false, reason: 'page-target-unverified' });
    expect(noTab.error).toContain('未选定网页操作目标');
    expect(await tool.execute({ tabId: 1 })).toMatchObject({
      success: false,
      reason: 'invalid-url',
    });
  });

  it('后台发起导航并等待标签 complete 与 DOM 稳定，返回低敏摘要', async () => {
    let navigated = false;
    const { rpc, request } = createRpc(() => ({}));
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        if (p.method === 'page.inspectNavigation') return { blocked: false };
        if (p.method === 'page.wait') return { success: true };
        return { success: true };
      }
      if (method === 'tabs.get') {
        return navigated
          ? { id: 5, url: 'https://b.test/', status: 'complete', title: 'B' }
          : { id: 5, url: 'https://a.test/', status: 'complete', title: 'A' };
      }
      if (method === 'tabs.update') {
        navigated = true;
        return { id: 5 };
      }
      throw new Error(`unexpected ${method}`);
    });

    const tool = createPageNavigateTool(vi.fn(), rpc);
    const result = await tool.execute({ tabId: 5, url: 'https://b.test/', timeoutMs: 500 });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      tabId: 5,
      url: 'https://b.test/',
      title: 'B',
      action: 'navigate',
      loaded: true,
      timedOut: false,
    });
    expect(request).toHaveBeenCalledWith('tabs.update', {
      tabId: 5,
      updateProperties: { url: 'https://b.test/' },
    });
    expect(request).toHaveBeenCalledWith(
      'content.execute',
      expect.objectContaining({ tabId: 5, method: 'page.inspectNavigation' }),
    );
    expect(request).toHaveBeenCalledWith(
      'content.execute',
      expect.objectContaining({ tabId: 5, method: 'page.wait' }),
    );
  });

  it('内容脚本不可确认稳定时回退标签 complete；超时返回 navigation-timeout 且不伪报完成', async () => {
    let navigated = false;
    const { rpc, request } = createRpc(() => ({}));
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        if (p.method === 'page.inspectNavigation') return { blocked: false };
        throw new Error('content unavailable');
      }
      if (method === 'tabs.get') {
        return navigated
          ? { id: 6, url: 'https://b.test/', status: 'complete' }
          : { id: 6, url: 'https://a.test/', status: 'complete' };
      }
      if (method === 'tabs.update') {
        navigated = true;
        return {};
      }
      throw new Error(`unexpected ${method}`);
    });
    const tool = createPageNavigateTool(vi.fn(), rpc);
    const ok = await tool.execute({ tabId: 6, url: 'https://b.test/', timeoutMs: 500 });
    expect(ok.success).toBe(true);

    // 持续 loading：等待超时
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        return p.method === 'page.inspectNavigation' ? { blocked: false } : { success: true };
      }
      if (method === 'tabs.get') return { id: 6, url: 'https://a.test/', status: 'loading' };
      if (method === 'tabs.update') return {};
      throw new Error(`unexpected ${method}`);
    });
    const timedOut = await tool.execute({ tabId: 6, url: 'https://b.test/', timeoutMs: 60 });
    expect(timedOut).toMatchObject({ success: false, reason: 'navigation-timeout' });
    expect((timedOut.data as { loaded: boolean }).loaded).toBe(false);
    expect(timedOut.error).toContain('导航超时');
  });

  it('内容脚本明确 DOM 不稳定时继续等待直至整体超时', async () => {
    const { rpc, request } = createRpc(() => ({}));
    let updated = false;
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        if (p.method === 'page.inspectNavigation') return { blocked: false };
        if (p.method === 'page.wait') return { success: false, reason: 'timeout' };
        return {};
      }
      if (method === 'tabs.get') {
        return updated
          ? { id: 7, url: 'https://b.test/', status: 'complete' }
          : { id: 7, url: 'https://a.test/', status: 'complete' };
      }
      if (method === 'tabs.update') {
        updated = true;
        return {};
      }
      throw new Error(`unexpected ${method}`);
    });
    const tool = createPageNavigateTool(vi.fn(), rpc);
    const result = await tool.execute({ tabId: 7, url: 'https://b.test/', timeoutMs: 60 });
    expect(result).toMatchObject({ success: false, reason: 'navigation-timeout' });
  });

  it('beforeunload 原生对话框声明时拒绝导航；tabs 请求异常返回 navigation-failed', async () => {
    const { rpc, request } = createRpc(() => ({}));
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute' && p.method === 'page.inspectNavigation') {
        return {
          blocked: true,
          reason: 'native-dialog-required',
          error: '页面注册了 beforeunload 离开确认',
        };
      }
      return {};
    });
    const blockedTool = createPageNavigateTool(vi.fn(), rpc);
    const blocked = await blockedTool.execute({ tabId: 8, url: 'https://b.test/' });
    expect(blocked).toMatchObject({ success: false, reason: 'native-dialog-required' });
    expect(request).not.toHaveBeenCalledWith('tabs.update', expect.anything());

    request.mockImplementation(async (method: string) => {
      if (method === 'tabs.get') throw new Error('rpc down');
      return {};
    });
    const failed = await blockedTool.execute({ tabId: 8, url: 'https://b.test/' });
    expect(failed).toMatchObject({ success: false, reason: 'navigation-failed' });
    expect(failed.error).toContain('rpc down');

    // update 成功但轮询 tabs.get 失败
    request.mockImplementation(async (method: string) => {
      if (method === 'content.execute') return { blocked: false };
      if (method === 'tabs.get') return { id: 8, url: 'https://a.test/', status: 'complete' };
      if (method === 'tabs.update') return {};
      return {};
    });
    let reads = 0;
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        return p.method === 'page.inspectNavigation' ? { blocked: false } : { success: true };
      }
      if (method === 'tabs.get') {
        reads += 1;
        if (reads === 1) return { id: 8, url: 'https://a.test/', status: 'complete' };
        throw new Error('poll failed');
      }
      if (method === 'tabs.update') return {};
      return {};
    });
    const pollFailed = await blockedTool.execute({
      tabId: 8,
      url: 'https://b.test/',
      timeoutMs: 500,
    });
    expect(pollFailed).toMatchObject({ success: false, reason: 'navigation-failed' });
    expect(pollFailed.error).toContain('poll failed');
  });
});

it('ngã内容脚本检查异常/非标准响应、超时与缺省摘要回退', async () => {
  const { rpc, request } = createRpc(() => ({}));
  let reads = 0;
  request.mockImplementation(async (method: string, raw?: unknown) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === 'content.execute') {
      if (p.method === 'page.inspectNavigation') throw new Error('content gone');
      return null;
    }
    if (method === 'tabs.get') {
      reads += 1;
      if (reads === 1) return { id: 12, url: 'https://a.test/', status: 'complete' };
      if (reads === 2) return { status: 'loading', url: 'https://a.test/' };
      return { status: '', url: '' };
    }
    if (method === 'tabs.update') return {};
    throw new Error(`unexpected ${method}`);
  });
  const tool = createPageNavigateTool(vi.fn(), rpc);
  const result = await tool.execute({ tabId: 12, url: 'https://b.test/', timeoutMs: 'bad' });
  expect(result.success).toBe(true);
  expect((result.data as { tabId: number }).tabId).toBe(12);
  expect((result.data as { url?: string }).url).toBeUndefined();
});

it('稳定等待超时且已超整体预算时立即返回 navigation-timeout', async () => {
  const { rpc, request } = createRpc(() => ({}));
  let updated = false;
  request.mockImplementation(async (method: string, raw?: unknown) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === 'content.execute') {
      if (p.method === 'page.inspectNavigation') return { blocked: false };
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { success: false, reason: 'timeout' };
    }
    if (method === 'tabs.get') {
      return updated
        ? { id: 13, url: 'https://b.test/', status: 'complete' }
        : { id: 13, url: 'https://a.test/', status: 'complete' };
    }
    if (method === 'tabs.update') {
      updated = true;
      return {};
    }
    throw new Error(`unexpected ${method}`);
  });
  const tool = createPageNavigateTool(vi.fn(), rpc);
  const result = await tool.execute({ tabId: 13, url: 'https://b.test/', timeoutMs: 60 });
  expect(result).toMatchObject({ success: false, reason: 'navigation-timeout' });
});

it('beforeunload 拦截缺省错误文案与原因；内容脚本非对象响应也可继续', async () => {
  const { rpc, request } = createRpc(() => ({}));
  request.mockImplementation(async (method: string, raw?: unknown) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === 'content.execute' && p.method === 'page.inspectNavigation') {
      return { blocked: true };
    }
    return {};
  });
  const tool = createPageNavigateTool(vi.fn(), rpc);
  const blocked = await tool.execute({ tabId: 14, url: 'https://b.test/' });
  expect(blocked).toMatchObject({ success: false, reason: 'native-dialog-required' });
  expect(blocked.error).toContain('beforeunload');

  let updated = false;
  request.mockImplementation(async (method: string, raw?: unknown) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === 'content.execute') {
      if (p.method === 'page.inspectNavigation') return null;
      return { success: true };
    }
    if (method === 'tabs.get') {
      return updated
        ? { id: 14, url: 'https://b.test/', status: 'complete' }
        : { id: 14, url: 'https://a.test/', status: 'complete' };
    }
    if (method === 'tabs.update') {
      updated = true;
      return {};
    }
    return {};
  });
  const ok = await tool.execute({ tabId: 14, url: 'https://b.test/', timeoutMs: 500 });
  expect(ok.success).toBe(true);
});

it('navigate 初始 tabs.get 无 url、update 非 Error 失败与加载态后完成', async () => {
  const { rpc, request } = createRpc(() => ({}));
  let phase = 0;
  request.mockImplementation(async (method: string, raw?: unknown) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === 'content.execute') {
      if (p.method === 'page.inspectNavigation') return { blocked: false };
      return { success: true };
    }
    if (method === 'tabs.get') {
      if (phase === 0) return {};
      if (phase === 1) {
        phase = 2;
        return { status: 'loading', url: 'https://a.test/' };
      }
      return { id: 18, url: 'https://b.test/', status: 'complete' };
    }
    if (method === 'tabs.update') {
      phase += 1;
      return {};
    }
    throw new Error(`unexpected ${method}`);
  });
  const tool = createPageNavigateTool(vi.fn(), rpc);
  const result = await tool.execute({ tabId: 18, url: 'https://b.test/', timeoutMs: 500 });
  expect(result.success).toBe(true);
  expect(result.data).toMatchObject({ tabId: 18, url: 'https://b.test/' });

  // tabs.update 抛非 Error 值
  request.mockImplementation(async (method: string) => {
    if (method === 'content.execute') return { blocked: false };
    if (method === 'tabs.get') return { id: 18, url: 'https://a.test/', status: 'complete' };
    if (method === 'tabs.update') throw 'update string failure';
    return {};
  });
  const failed = await tool.execute({ tabId: 18, url: 'https://b.test/' });
  expect(failed).toMatchObject({ success: false, reason: 'navigation-failed' });
  expect(failed.error).toContain('导航请求失败');
});

describe('page_history tool', () => {
  it('元数据为 page/medium/navigation/免确认，preflight 不含页面内容', async () => {
    const tool = createPageHistoryTool(vi.fn());
    expect(tool.name).toBe('page_history');
    expect(tool.category).toBe('page');
    expect(tool.riskLevel).toBe('medium');
    expect(tool.sideEffect).toBe('navigation');
    expect(tool.siteScoped).toBe(true);
    expect(tool.confirmationRequired).toBe(false);
    expect(tool.resultSensitivity).toBe('low');
    expect(tool.requireBackground).toBe(true);
    expect(tool.description).toContain('native-dialog-required');
    const preflight = await tool.preflight!({ tabId: 3, action: 'back' });
    expect(preflight.affectedObjects[0]!.reason).toContain('back');
    expect(JSON.stringify(preflight)).not.toContain('secret');
    const fallbackPreflight = await tool.preflight!({});
    expect(fallbackPreflight.affectedObjects[0]).toMatchObject({
      id: 'current',
      reason: expect.stringContaining('未指定'),
    });
  });

  it('校验后台支持、action 与 tabId；返回结构化失败', async () => {
    expect(
      (await createPageHistoryTool(vi.fn()).execute({ tabId: 1, action: 'back' })).reason,
    ).toBe('navigation-failed');
    const { rpc } = createRpc(() => ({}));
    const tool = createPageHistoryTool(vi.fn(), rpc);
    expect(await tool.execute({ tabId: 1, action: 'jump' })).toMatchObject({
      success: false,
      reason: 'invalid-argument',
    });
    expect(await tool.execute({ action: 'back' })).toMatchObject({
      success: false,
      reason: 'page-target-unverified',
    });
  });

  it('back/forward 通过内容脚本执行并等待 URL 变化 + DOM 稳定', async () => {
    let actionDone = false;
    const { rpc, request } = createRpc(() => ({}));
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        if (p.method === 'page.inspectNavigation') return { blocked: false };
        if (p.method === 'page.history') {
          actionDone = true;
          return { success: true, action: p.params };
        }
        if (p.method === 'page.wait') return { success: true };
        return { success: true };
      }
      if (method === 'tabs.get') {
        return actionDone
          ? { id: 9, url: 'https://prev.test/', status: 'complete' }
          : { id: 9, url: 'https://cur.test/', status: 'complete' };
      }
      throw new Error(`unexpected ${method}`);
    });
    const executeFn = vi.fn(async () => {
      actionDone = true;
      return { success: true, action: 'back' };
    });
    const tool = createPageHistoryTool(executeFn, rpc);
    const back = await tool.execute({ tabId: 9, action: 'back', timeoutMs: 500 });
    expect(back.success).toBe(true);
    expect(back.data).toMatchObject({
      tabId: 9,
      url: 'https://prev.test/',
      action: 'back',
      loaded: true,
    });
    expect(executeFn).toHaveBeenCalledWith({
      tabId: 9,
      method: 'page.history',
      params: { action: 'back' },
    });
    expect(request).toHaveBeenCalledWith(
      'content.execute',
      expect.objectContaining({
        tabId: 9,
        method: 'page.inspectNavigation',
        params: { action: 'back' },
      }),
    );

    // 内容脚本返回失败时直接返回失败结果
    actionDone = false;
    const failingExecute = vi
      .fn()
      .mockResolvedValue({ success: false, error: 'history blocked', reason: 'x' });
    const failingTool = createPageHistoryTool(failingExecute, rpc);
    const failed = await failingTool.execute({ tabId: 9, action: 'forward' });
    expect(failed).toEqual({ success: false, error: 'history blocked', reason: 'x' });
  });

  it('reload 由后台 tabs.reload 发起并等待完成', async () => {
    let reloaded = false;
    const { rpc, request } = createRpc(() => ({}));
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        if (p.method === 'page.inspectNavigation') return { blocked: false };
        return { success: true };
      }
      if (method === 'tabs.get') {
        return { id: 10, url: 'https://same.test/', status: reloaded ? 'complete' : 'complete' };
      }
      if (method === 'tabs.reload') {
        reloaded = true;
        return {};
      }
      throw new Error(`unexpected ${method}`);
    });
    const tool = createPageHistoryTool(vi.fn(), rpc);
    const result = await tool.execute({ tabId: 10, action: 'reload', timeoutMs: 500 });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ tabId: 10, action: 'reload', loaded: true });
    expect(request).toHaveBeenCalledWith('tabs.reload', { tabId: 10 });
  });

  it('native dialog 声明阻止 reload；rpc 异常与超时结构化返回', async () => {
    const { rpc, request } = createRpc(() => ({}));
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute' && p.method === 'page.inspectNavigation') {
        return { blocked: true, reason: 'native-dialog-required', error: 'beforeunload' };
      }
      return {};
    });
    const tool = createPageHistoryTool(vi.fn(), rpc);
    const blocked = await tool.execute({ tabId: 11, action: 'reload' });
    expect(blocked).toMatchObject({ success: false, reason: 'native-dialog-required' });
    expect(request).not.toHaveBeenCalledWith('tabs.reload', expect.anything());

    request.mockImplementation(async (method: string) => {
      if (method === 'tabs.get') return { id: 11, url: 'https://cur.test/', status: 'complete' };
      if (method === 'tabs.reload') throw new Error('reload denied');
      if (method === 'content.execute') return { blocked: false };
      return {};
    });
    const rpcError = await tool.execute({ tabId: 11, action: 'reload' });
    expect(rpcError).toMatchObject({ success: false, reason: 'navigation-failed' });
    expect(rpcError.error).toContain('reload denied');

    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        return p.method === 'page.inspectNavigation' ? { blocked: false } : { success: true };
      }
      if (method === 'tabs.get') return { id: 11, url: 'https://cur.test/', status: 'loading' };
      if (method === 'tabs.reload') return {};
      return {};
    });
    const timedOut = await tool.execute({ tabId: 11, action: 'reload', timeoutMs: 60 });
    expect(timedOut).toMatchObject({ success: false, reason: 'navigation-timeout' });
  });

  it('back 无 previousUrl 时仍可完成；reload 缺省摘要回退；轮询错误字符串与非 Error 错误结构化', async () => {
    const { rpc, request } = createRpc(() => ({}));
    let step = 0;
    request.mockImplementation(async (method: string, raw?: unknown) => {
      const p = (raw ?? {}) as Record<string, unknown>;
      if (method === 'content.execute') {
        if (p.method === 'page.inspectNavigation') return { blocked: false };
        return { success: true };
      }
      if (method === 'tabs.get') {
        step += 1;
        if (step === 1) return {};
        return { status: 'complete' };
      }
      if (method === 'tabs.reload') return {};
      return {};
    });
    const executeFn = vi.fn().mockResolvedValue({ success: true });
    const tool = createPageHistoryTool(executeFn, rpc);
    const back = await tool.execute({ tabId: 15, action: 'back', timeoutMs: 500 });
    expect(back.success).toBe(true);
    expect((back.data as { tabId: number }).tabId).toBe(15);

    step = 0;
    executeFn.mockClear();
    // reload 后续读取返回空 tab，覆盖摘要默认字段
    const originalImpl = request.getMockImplementation()!;
    request.mockImplementation(async (method: string, raw?: unknown) => {
      if (method === 'tabs.get') return {};
      return originalImpl(method, raw);
    });
    const reload = await tool.execute({ tabId: 16, action: 'reload', timeoutMs: 500 });
    expect(reload.success).toBe(true);
    expect((reload.data as { tabId: number }).tabId).toBe(16);
    request.mockImplementation(originalImpl);

    // reload 轮询非 Error 抛错：读取失败返回 navigation-failed
    let getCount = 0;
    request.mockImplementation(async (method: string) => {
      if (method === 'content.execute') return { blocked: false };
      if (method === 'tabs.get') {
        getCount += 1;
        if (getCount === 1) return { id: 17, url: 'https://cur.test/', status: 'complete' };
        throw 'poll string failure';
      }
      if (method === 'tabs.reload') return {};
      return {};
    });
    const pollFail = await tool.execute({ tabId: 17, action: 'reload', timeoutMs: 500 });
    expect(pollFail).toMatchObject({ success: false, reason: 'navigation-failed' });
    expect(pollFail.error).toContain('读取目标标签页失败');

    // 历史请求抛非 Error 值
    request.mockImplementation(async (method: string) => {
      if (method === 'content.execute') return { blocked: false };
      if (method === 'tabs.reload') throw 'reload string failure';
      return {};
    });
    const reqFail = await tool.execute({ tabId: 17, action: 'reload', timeoutMs: 500 });
    expect(reqFail).toMatchObject({ success: false, reason: 'navigation-failed' });
    expect(reqFail.error).toContain('历史导航请求失败');
  });
});

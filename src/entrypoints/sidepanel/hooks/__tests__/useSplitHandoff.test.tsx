import { useCallback, useState } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitHandoffInfo,
  SplitReturnResult,
} from '@/shared/types/split-view';

const flushFields = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../conversation-field-writer', () => ({
  flushConversationFields: flushFields,
}));

import {
  useSplitHandoff,
  type SplitHandoffControllerLike,
} from '../useSplitHandoff';

const pageTarget: PageTargetBinding = {
  windowId: 10,
  tabId: 2,
  url: 'https://shop.example/order',
  title: '商品页',
  boundAt: 1,
};

const pair = { splitViewId: 77, windowId: 10, pageTabId: 2, chatTabId: 5 };

const handoffInfo: SplitHandoffInfo = {
  handoffId: 'h1',
  conversationId: 'conv-1',
  currentConversationId: 'conv-1',
  pageTarget,
  pair,
  canExit: true,
};

function createController(overrides: Partial<SplitHandoffControllerLike> = {}) {
  return {
    claimHandoff: vi.fn().mockResolvedValue({ status: 'ok', handoff: handoffInfo }),
    confirmHandoff: vi.fn().mockResolvedValue({ ok: true }),
    syncSelection: vi.fn().mockResolvedValue(true),
    takePendingInput: vi.fn().mockResolvedValue(null),
    returnToWidget: vi.fn().mockResolvedValue({ status: 'returned', capability: { supported: true } }),
    ...overrides,
  } satisfies SplitHandoffControllerLike;
}

interface HarnessOptions {
  controller: SplitHandoffControllerLike;
  isEmbedded?: boolean;
  isSplitMain?: boolean;
  handoffId?: string | null;
  initialActive?: string | null;
  initialAttached?: string | null | undefined;
  initialStatus?: string;
  initialRunning?: string | null;
  initialHasControl?: boolean;
  exists?: (id: string) => Promise<boolean>;
  adopt?: (id: string, binding: PageTargetBinding) => Promise<boolean> | boolean;
  takeControlImpl?: () => Promise<boolean>;
}

function useHarness(options: HarnessOptions) {
  const [active, setActive] = useState<string | null>(options.initialActive ?? null);
  const [attached, setAttached] = useState<string | null | undefined>(
    options.initialAttached,
  );
  const [status, setStatus] = useState(options.initialStatus ?? 'running');
  const [running, setRunning] = useState<string | null>(
    options.initialRunning === undefined ? (options.initialStatus ?? 'running') === 'idle' ? null : 'conv-1' : options.initialRunning,
  );
  const [hasControl, setHasControl] = useState(options.initialHasControl ?? false);

  const { exists: existsOption, adopt: adoptOption, takeControlImpl } = options;
  const exists = useCallback(
    (id: string) => (existsOption ?? (async () => true))(id),
    [existsOption],
  );
  const selectConversation = useCallback((id: string | null) => {
    setActive(id);
  }, []);
  const adoptPageTarget = useCallback(
    (id: string, binding: PageTargetBinding) =>
      adoptOption ? adoptOption(id, binding) : true,
    [adoptOption],
  );
  const takeControl = useCallback(async () => {
    const ok = await (takeControlImpl ? takeControlImpl() : Promise.resolve(true));
    if (ok) setHasControl(true);
    return ok;
  }, [takeControlImpl]);

  const result = useSplitHandoff({
    isEmbedded: options.isEmbedded ?? false,
    isSplitMain: options.isSplitMain,
    handoffId: options.handoffId === undefined ? 'h1' : options.handoffId,
    activeConversationId: active,
    existsConversation: exists,
    selectConversation,
    adoptPageTarget,
    agent: {
      status,
      runningConversationId: running,
      hasControl,
      takeControl,
      attachedConversationId: attached,
    },
    controllerOverride: options.controller,
  });

  return {
    result,
    active,
    setActive,
    setAttached,
    setStatus,
    setRunning,
    setHasControl,
  };
}

beforeEach(() => {
  flushFields.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useSplitHandoff', () => {
  it('非交接/内嵌模式不认领、不展示返回入口', async () => {
    const controller = createController();
    const { result } = renderHook(() =>
      useHarness({ controller, handoffId: null }),
    );
    await act(async () => {});
    expect(controller.claimHandoff).not.toHaveBeenCalled();
    expect(result.current.result.canReturn).toBe(false);
    expect(await result.current.result.returnToWidget()).toBe(false);
  });

  it('运行中的会话：必须取得操作端后才确认，切换会话同步并返回当前会话', async () => {
    const controller = createController();
    const takeControlImpl = vi.fn(async () => true);
    const adopt = vi.fn(async () => true);
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({ controller, takeControlImpl, adopt });
      return harness;
    });

    // 1) 认领并切到原会话
    await waitFor(() => expect(controller.claimHandoff).toHaveBeenCalledWith('h1'));
    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    // 2) 采用原网页目标（原配对的网页标签，不是扩展聊天标签）
    await waitFor(() =>
      expect(view.result.current.result.handoff).not.toBeNull(),
    );
    await waitFor(() => expect(adopt).toHaveBeenCalledWith('conv-1', pageTarget));
    expect(controller.confirmHandoff).not.toHaveBeenCalled();

    // 3) 后台快照到达后确认交接；控制权由后台原子提交，不再由界面提前 takeControl
    act(() => harness.setAttached('conv-1'));
    await waitFor(() =>
      expect(controller.confirmHandoff).toHaveBeenCalledWith({
        handoffId: 'h1',
        ok: true,
        conversationId: 'conv-1',
      }),
    );
    expect(takeControlImpl).not.toHaveBeenCalled();
    await waitFor(() => expect(view.result.current.result.canReturn).toBe(true));

    // 4) 切到另一个会话：只同步会话 ID，不把旧目标带过去
    act(() => harness.setActive('conv-flights'));
    await waitFor(() =>
      expect(controller.syncSelection).toHaveBeenCalledWith({
        handoffId: 'h1',
        conversationId: 'conv-flights',
      }),
    );

    // 5) 主动返回：携带当前选中会话
    await act(async () => {
      const ok = await view.result.current.result.returnToWidget();
      expect(ok).toBe(true);
    });
    expect(flushFields).toHaveBeenCalled();
    expect(controller.returnToWidget).toHaveBeenCalledWith({
      pair,
      conversationId: 'conv-flights',
    });
  });

  it('无活动运行：快照到达后直接确认，不调用 takeControl；其他会话运行也不接管', async () => {
    const controller = createController();
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({
        controller,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      });
      return harness;
    });

    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    act(() => harness.setAttached('conv-1'));
    await waitFor(() => expect(view.result.current.result.canReturn).toBe(true));
    expect(controller.confirmHandoff).toHaveBeenCalledWith({
      handoffId: 'h1',
      ok: true,
      conversationId: 'conv-1',
    });
    expect(controller.confirmHandoff).toHaveBeenCalledTimes(1);

    // 另一个交接会话空闲但运行在别的会话：不接管
    const other = createController();
    let harness2!: ReturnType<typeof useHarness>;
    const view2 = renderHook(() => {
      harness2 = useHarness({
        controller: other,
        initialStatus: 'running',
        initialRunning: 'conv-other',
        initialHasControl: true,
      });
      return harness2;
    });
    await waitFor(() => expect(view2.result.current.active).toBe('conv-1'));
    act(() => harness2.setAttached('conv-1'));
    await waitFor(() => expect(view2.result.current.result.canReturn).toBe(true));
    expect(other.confirmHandoff).toHaveBeenCalledTimes(1);
  });

  it('交接会话为 null（首页）时不采用页面目标，快照为空会话后确认', async () => {
    const controller = createController({
      claimHandoff: vi.fn().mockResolvedValue({
        status: 'ok',
        handoff: { ...handoffInfo, conversationId: null },
      }),
    });
    const adopt = vi.fn(async () => true);
    const { result } = renderHook(() =>
      useHarness({
        controller,
        initialActive: null,
        initialAttached: undefined,
        adopt,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      }),
    );
    await waitFor(() => expect(result.current.result.handoff?.conversationId).toBeNull());
    // wait for attached null signal
    act(() => result.current.setAttached(null));
    await waitFor(() => expect(controller.confirmHandoff).toHaveBeenCalled());
    expect(adopt).not.toHaveBeenCalled();
  });

  it('认领失败/异常时提示失败，不确认也不提供返回', async () => {
    const failed = createController({
      claimHandoff: vi.fn().mockResolvedValue({ status: 'expired', detail: 'timeout' }),
    });
    const view = renderHook(() => useHarness({ controller: failed }));
    await waitFor(() =>
      expect(view.result.current.result.noticeKey).toBe('splitView.status.handoffFailed'),
    );
    expect(view.result.current.result.canReturn).toBe(false);
    expect(failed.confirmHandoff).not.toHaveBeenCalled();

    const thrown = createController({
      claimHandoff: vi.fn().mockRejectedValue(new Error('rpc down')),
    });
    const view2 = renderHook(() => useHarness({ controller: thrown }));
    await waitFor(() =>
      expect(view2.result.current.result.noticeKey).toBe('splitView.status.handoffFailed'),
    );
  });

  it('原会话已被删除时通知后台失败并保留原浮窗', async () => {
    const controller = createController();
    const { result } = renderHook(() =>
      useHarness({
        controller,
        exists: async () => false,
      }),
    );
    await waitFor(() =>
      expect(controller.confirmHandoff).toHaveBeenCalledWith({
        handoffId: 'h1',
        ok: false,
        conversationId: 'conv-1',
      }),
    );
    expect(result.current.result.noticeKey).toBe('splitView.status.handoffFailed');
    expect(result.current.result.canReturn).toBe(false);
  });

  it('原网页目标核验失败时回退保留原浮窗', async () => {
    const controller = createController();
    const { result } = renderHook(() =>
      useHarness({
        controller,
        adopt: async () => false,
      }),
    );
    await waitFor(() =>
      expect(controller.confirmHandoff).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false }),
      ),
    );
    expect(result.current.result.noticeKey).toBe('splitView.status.handoffFailed');
  });

  it('确认交接失败（后台原子控制权移交失败）时回退并提示', async () => {
    const controller = createController({
      confirmHandoff: vi.fn().mockResolvedValueOnce({ ok: false, detail: 'control-transfer-failed' }),
    });
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({ controller });
      return harness;
    });
    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    act(() => harness.setAttached('conv-1'));
    await waitFor(() =>
      expect(controller.confirmHandoff).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false }),
      ),
    );
    expect(view.result.current.result.noticeKey).toBe('splitView.status.handoffFailed');
    expect(view.result.current.result.canReturn).toBe(false);
  });

  it('确认交接抛错时提示失败且不开放返回入口', async () => {
    const controller = createController({
      confirmHandoff: vi.fn().mockRejectedValueOnce(new Error('rpc down')),
    });
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({ controller });
      return harness;
    });
    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    act(() => harness.setAttached('conv-1'));
    await waitFor(() =>
      expect(view.result.current.result.noticeKey).toBe('splitView.status.handoffFailed'),
    );
  });

  it('确认交接被后台拒绝或异常时提示失败', async () => {
    const rejected = createController({
      confirmHandoff: vi.fn().mockResolvedValue({ ok: false, detail: 'expired' }),
    });
    let h1!: ReturnType<typeof useHarness>;
    const v1 = renderHook(() => {
      h1 = useHarness({
        controller: rejected,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      });
      return h1;
    });
    await waitFor(() => expect(v1.result.current.active).toBe('conv-1'));
    act(() => h1.setAttached('conv-1'));
    await waitFor(() =>
      expect(v1.result.current.result.noticeKey).toBe('splitView.status.handoffFailed'),
    );
    expect(v1.result.current.result.canReturn).toBe(false);

    const thrown = createController({
      confirmHandoff: vi.fn().mockRejectedValue(new Error('rpc down')),
    });
    let h2!: ReturnType<typeof useHarness>;
    const v2 = renderHook(() => {
      h2 = useHarness({
        controller: thrown,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      });
      return h2;
    });
    await waitFor(() => expect(v2.result.current.active).toBe('conv-1'));
    act(() => h2.setAttached('conv-1'));
    await waitFor(() =>
      expect(v2.result.current.result.noticeKey).toBe('splitView.status.handoffFailed'),
    );
  });

  it('返回失败按原因提示，且并发点击只请求一次后台', async () => {
    let resolveReturn: ((result: SplitReturnResult) => void) | undefined;
    const controller = createController({
      returnToWidget: vi.fn(
        () =>
          new Promise<SplitReturnResult>((resolve) => {
            resolveReturn = resolve;
          }),
      ),
    });
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({
        controller,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      });
      return harness;
    });
    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    act(() => harness.setAttached('conv-1'));
    await waitFor(() => expect(view.result.current.result.canReturn).toBe(true));

    let first: Promise<boolean> | undefined;
    let second: Promise<boolean> | undefined;
    act(() => {
      first = view.result.current.result.returnToWidget();
      second = view.result.current.result.returnToWidget();
    });
    expect(await second!).toBe(false);
    await waitFor(() => expect(controller.returnToWidget).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveReturn?.({ status: 'unproven', capability: { supported: true } });
      expect(await first!).toBe(false);
    });
    expect(view.result.current.result.noticeKey).toBe('splitView.status.unproven');

    (controller.returnToWidget as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 'failed',
      capability: { supported: true },
    });
    await act(async () => {
      expect(await view.result.current.result.returnToWidget()).toBe(false);
    });
    expect(view.result.current.result.noticeKey).toBe('splitView.status.exitFailed');

    (controller.returnToWidget as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('rpc down'));
    await act(async () => {
      expect(await view.result.current.result.returnToWidget()).toBe(false);
    });
    expect(view.result.current.result.noticeKey).toBe('splitView.error.exit');
    act(() => view.result.current.result.dismiss());
    expect(view.result.current.result.noticeKey).toBeNull();
  });

  it('已消费交接刷新：只恢复当前展示会话与返回入口，不重放目标采用/接管/确认/临时输入', async () => {
    const restored = {
      ...handoffInfo,
      currentConversationId: 'conv-flights',
    };
    const controller = createController({
      claimHandoff: vi.fn().mockResolvedValue({ status: 'restored', handoff: restored }),
    });
    const adopt = vi.fn(async () => true);
    const takeControl = vi.fn(async () => true);
    const { result } = renderHook(() =>
      useHarness({
        controller,
        initialActive: 'conv-flights',
        initialAttached: 'conv-flights',
        initialHasControl: false,
        adopt,
        takeControlImpl: takeControl,
      }),
    );
    await waitFor(() => expect(result.current.result.canReturn).toBe(true));
    expect(adopt).not.toHaveBeenCalled();
    expect(takeControl).not.toHaveBeenCalled();
    expect(controller.confirmHandoff).not.toHaveBeenCalled();
    expect(controller.takePendingInput).not.toHaveBeenCalled();
    expect(controller.syncSelection).not.toHaveBeenCalled();
    expect(result.current.result.handoff?.currentConversationId).toBe('conv-flights');
  });

  it('恢复态会切回当前展示会话；canExit 为 false 时不展示返回入口', async () => {
    const controller = createController({
      claimHandoff: vi.fn().mockResolvedValue({
        status: 'restored',
        handoff: { ...handoffInfo, conversationId: 'conv-1', currentConversationId: 'conv-2', canExit: false },
      }),
    });
    const { result } = renderHook(() =>
      useHarness({
        controller,
        initialActive: 'conv-1',
        initialAttached: 'conv-2',
        initialHasControl: true,
      }),
    );
    await waitFor(() => expect(result.current.active).toBe('conv-2'));
    await waitFor(() => expect(result.current.result.handoff?.currentConversationId).toBe('conv-2'));
    expect(result.current.result.pending).toBe(false);
    expect(result.current.result.canReturn).toBe(false);
    expect(await result.current.result.returnToWidget()).toBe(false);
    expect(controller.confirmHandoff).not.toHaveBeenCalled();
    expect(controller.returnToWidget).not.toHaveBeenCalled();
  });

  it('交接成功后一次性取回首页草稿与排队消息；刷新恢复态不重复取回', async () => {
    const input = {
      homeDraft: { conversationId: null, text: '首页草稿' },
      queue: [{ id: 'q1', conversationId: 'conv-1', text: '排队消息' }],
    };
    const controller = createController({
      takePendingInput: vi.fn().mockResolvedValue(input),
    });
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({
        controller,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      });
      return harness;
    });
    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    act(() => harness.setAttached('conv-1'));
    await waitFor(() => expect(view.result.current.result.canReturn).toBe(true));
    await waitFor(() => expect(view.result.current.result.pendingInput).toEqual(input));
    expect(controller.takePendingInput).toHaveBeenCalledWith('h1');
    expect(controller.takePendingInput).toHaveBeenCalledTimes(1);
  });

  it('普通 split=1 主界面没有交接记录时安静进入空闲，不显示失败提示', async () => {
    const controller = createController({
      claimHandoff: vi.fn().mockResolvedValue({ status: 'missing', detail: 'not-found' }),
    });
    const { result } = renderHook(() =>
      useHarness({
        controller,
        handoffId: null,
        isSplitMain: true,
      } as unknown as HarnessOptions),
    );
    await waitFor(() => expect(controller.claimHandoff).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.result.noticeKey).toBeNull();
    expect(result.current.result.canReturn).toBe(false);
  });

  it('确认交接成功时清理地址栏 handoff 参数', async () => {
    window.history.replaceState(null, '', '/?split=1&handoff=h1');
    const controller = createController();
    let harness!: ReturnType<typeof useHarness>;
    const view = renderHook(() => {
      harness = useHarness({
        controller,
        initialStatus: 'idle',
        initialRunning: null,
        initialHasControl: true,
      });
      return harness;
    });
    await waitFor(() => expect(view.result.current.active).toBe('conv-1'));
    act(() => harness.setAttached('conv-1'));
    await waitFor(() => expect(view.result.current.result.canReturn).toBe(true));
    expect(window.location.search).not.toContain('handoff=');
    window.history.replaceState(null, '', '/');
  });
});

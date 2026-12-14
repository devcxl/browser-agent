import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * content 入口的标签页会话接线：读取时机、禁用页不读取、上报与 bfcache 同步。
 * FloatingWidget 与后台客户端均以替身隔离，只验证入口的编排语义。
 */

const sessionClient = vi.hoisted(() => ({
  load: vi.fn(),
  update: vi.fn(),
}));

vi.mock('@/shared/widget-session-client', () => ({
  loadWidgetTabSession: sessionClient.load,
  updateWidgetTabSession: sessionClient.update,
}));

const config = vi.hoisted(() => ({
  get: vi.fn(),
  onChange: vi.fn(),
}));

vi.mock('@/shared/storage/config-store', () => ({
  ConfigStore: {
    getInstance: () => config,
  },
}));

const widgetState = vi.hoisted(() => {
  interface FakeInstance {
    settings: unknown;
    hostname: string;
    session: unknown;
    mountCount: number;
    destroyed: boolean;
    onToggle: ((open: boolean) => void) | null;
    setOnPositionChange: (fn: unknown) => void;
    setOnPanelToggle: (fn: (open: boolean) => void) => void;
    applyTabSession: (session: unknown) => void;
    mount: () => void;
    apply: () => boolean;
    destroy: () => void;
  }
  const instances: FakeInstance[] = [];
  class FakeWidget implements FakeInstance {
    settings: unknown;
    hostname: string;
    session: unknown = null;
    mountCount = 0;
    destroyed = false;
    onToggle: ((open: boolean) => void) | null = null;
    setOnPositionChange = vi.fn();
    constructor(settings: unknown, hostname: string) {
      this.settings = settings;
      this.hostname = hostname;
      instances.push(this);
    }
    setOnPanelToggle(fn: (open: boolean) => void): void {
      this.onToggle = fn;
    }
    applyTabSession(session: unknown): void {
      this.session = session;
    }
    mount(): void {
      this.mountCount += 1;
    }
    apply(): boolean {
      return true;
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  return { instances, FakeWidget };
});

vi.mock('../widget', () => ({ FloatingWidget: widgetState.FakeWidget }));

const ENABLED_SETTINGS = {
  enabled: true,
  position: null,
  blacklist: [] as string[],
  panelWidth: 420,
};

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function pageShow(persisted: boolean): void {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
}

let stop: (() => void) | null = null;

beforeEach(() => {
  vi.resetModules();
  sessionClient.load.mockReset();
  sessionClient.update.mockReset();
  config.get.mockReset();
  config.onChange.mockReset().mockReturnValue(() => {});
  widgetState.instances.length = 0;

  config.get.mockImplementation(async (key: string) => {
    if (key === 'floatingButtonSettings') return ENABLED_SETTINGS;
    if (key === 'preferences') return { accentColor: '#c2410c' };
    return undefined;
  });
});

afterEach(() => {
  stop?.();
  stop = null;
});

describe('content 入口的标签页会话恢复', () => {
  it('允许页先读取标签会话再挂载，并恢复开合', async () => {
    sessionClient.load.mockResolvedValue({
      token: 'tab-token',
      open: true,
      conversationId: 'conv-1',
    });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;

    await startFloatingWidget();

    expect(sessionClient.load).toHaveBeenCalledTimes(1);
    const instance = widgetState.instances[0]!;
    expect(instance.mountCount).toBe(1);
    expect(instance.session).toMatchObject({ token: 'tab-token', open: true });
  });

  it('禁用/黑名单页面不读取标签会话，也不挂载控件', async () => {
    config.get.mockImplementation(async (key: string) => {
      if (key === 'floatingButtonSettings') {
        return { ...ENABLED_SETTINGS, enabled: false };
      }
      return { accentColor: '#c2410c' };
    });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;

    await startFloatingWidget();

    expect(sessionClient.load).not.toHaveBeenCalled();
    expect(widgetState.instances).toHaveLength(0);
  });

  it('用户开合按标签上报，并使用后台确认的最新令牌', async () => {
    sessionClient.load.mockResolvedValue({
      token: 'token-1',
      open: false,
      conversationId: null,
    });
    sessionClient.update
      .mockResolvedValueOnce({ token: 'token-2', open: true, conversationId: null })
      .mockResolvedValueOnce({ token: 'token-2', open: false, conversationId: null });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();

    const instance = widgetState.instances[0]!;
    instance.onToggle?.(true);
    await flush();
    expect(sessionClient.update).toHaveBeenNthCalledWith(1, { token: 'token-1', open: true });

    instance.onToggle?.(false);
    await flush();
    expect(sessionClient.update).toHaveBeenNthCalledWith(2, { token: 'token-2', open: false });
  });

  it('bfcache 恢复时以后台记录为准重新同步开合', async () => {
    sessionClient.load.mockResolvedValue({ token: 't', open: false, conversationId: null });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();

    const instance = widgetState.instances[0]!;
    sessionClient.load.mockResolvedValue({ token: 't', open: true, conversationId: 'conv-2' });

    pageShow(true);
    await flush();
    await flush();

    expect(sessionClient.load).toHaveBeenCalledTimes(2);
    expect(instance.session).toMatchObject({ open: true, conversationId: 'conv-2' });
  });

  it('bfcache 读取期间用户已操作时，旧结果不覆盖当前界面', async () => {
    sessionClient.load.mockResolvedValue({ token: 't', open: false, conversationId: null });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();

    const instance = widgetState.instances[0]!;
    const applySpy = vi.spyOn(instance, 'applyTabSession');

    let resolveStale: (value: unknown) => void = () => {};
    sessionClient.load.mockReturnValue(
      new Promise((resolve) => {
        resolveStale = resolve;
      }),
    );
    sessionClient.update.mockResolvedValue({ token: 't', open: true, conversationId: null });

    pageShow(true);
    instance.onToggle?.(true);
    await flush();
    resolveStale({ token: 't', open: false, conversationId: null });
    await flush();

    // 启动时已应用过一次；返回的旧开合不得再应用
    expect(applySpy).not.toHaveBeenCalled();
    expect(sessionClient.load).toHaveBeenCalledTimes(2);
  });

  it('非 bfcache 的 pageshow 不重复读取', async () => {
    sessionClient.load.mockResolvedValue({ token: 't', open: false, conversationId: null });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();

    pageShow(false);
    await flush();

    expect(sessionClient.load).toHaveBeenCalledTimes(1);
  });
});

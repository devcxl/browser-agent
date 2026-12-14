import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionClient = vi.hoisted(() => ({
  load: vi.fn(),
  update: vi.fn(),
  openIntent: vi.fn(),
}));

vi.mock('@/shared/widget-session-client', () => ({
  loadWidgetTabSession: sessionClient.load,
  updateWidgetTabSession: sessionClient.update,
  requestWidgetOpenIntent: sessionClient.openIntent,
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
    onOpenRequest: (() => Promise<unknown>) | null;
    setOnOpenRequest: (fn: () => Promise<unknown>) => void;
    setOnPositionChange: (fn: unknown) => void;
    setOnPanelToggle: (fn: unknown) => void;
    mount: () => void;
    apply: () => boolean;
    destroy: () => void;
    applyTabSession: (session: unknown, options?: unknown) => void;
  }
  const instances: FakeInstance[] = [];
  class FakeWidget implements FakeInstance {
    onOpenRequest: (() => Promise<unknown>) | null = null;
    setOnPositionChange = vi.fn();
    setOnPanelToggle = vi.fn();
    constructor() {
      instances.push(this);
    }
    setOnOpenRequest(fn: () => Promise<unknown>): void {
      this.onOpenRequest = fn;
    }
    applyTabSession(): void {}
    mount(): void {}
    apply(): boolean {
      return true;
    }
    destroy(): void {}
  }
  return { instances, FakeWidget };
});

vi.mock('../widget', () => ({ FloatingWidget: widgetState.FakeWidget }));

const ENABLED_SETTINGS = {
  enabled: true,
  position: null,
  blacklist: [],
  panelWidth: 420,
};

let stop: (() => void) | null = null;

beforeEach(() => {
  vi.resetModules();
  widgetState.instances.length = 0;
  sessionClient.load.mockReset().mockResolvedValue({
    token: 'tab-token',
    open: false,
    conversationId: 'conv-1',
  });
  sessionClient.update.mockReset();
  sessionClient.openIntent.mockReset();
  config.get.mockReset().mockImplementation(async (key: string) => {
    if (key === 'floatingButtonSettings') return ENABLED_SETTINGS;
    if (key === 'preferences') return { accentColor: '#c2410c' };
    return undefined;
  });
  config.onChange.mockReset().mockReturnValue(() => {});
  vi.stubGlobal('browser', { runtime: {} });
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.unstubAllGlobals();
});

describe('content 入口点球打开意图接线', () => {
  async function boot() {
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();
    return widgetState.instances[0]!;
  }

  it('把标签令牌传给后台；焦点主界面时返回 focus-main，不打开浮窗', async () => {
    sessionClient.openIntent.mockResolvedValue({ action: 'focus-main' });
    const instance = await boot();

    await expect(instance.onOpenRequest?.()).resolves.toEqual({ action: 'focus-main' });
    expect(sessionClient.openIntent).toHaveBeenCalledWith('tab-token');
  });

  it('后台返回打开与会话快照时透传最新会话', async () => {
    const session = { token: 'tab-token', open: true, conversationId: 'conv-next' };
    sessionClient.openIntent.mockResolvedValue({ action: 'open', session });
    const instance = await boot();

    await expect(instance.onOpenRequest?.()).resolves.toEqual({ action: 'open', session });
  });

  it('后台返回打开但无会话、错误或空响应时按本地打开降级', async () => {
    sessionClient.openIntent.mockResolvedValue({ action: 'open' });
    const instance = await boot();
    await expect(instance.onOpenRequest?.()).resolves.toEqual({ action: 'open' });

    sessionClient.openIntent.mockResolvedValue({ error: '来源不是本扩展' });
    await expect(instance.onOpenRequest?.()).resolves.toBeNull();

    sessionClient.openIntent.mockResolvedValue(null);
    await expect(instance.onOpenRequest?.()).resolves.toBeNull();
  });
});

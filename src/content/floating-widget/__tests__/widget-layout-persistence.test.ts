import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * content 入口的浮窗尺寸/位置持久化接线：
 * - 拖拽边框松手 → 只更新 panelSize，保留其它字段与旧 panelWidth 原值
 * - 双击边框重置 → 清除 panelSize 并恢复 position=null，保留旧 panelWidth
 */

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
  set: vi.fn(),
  onChange: vi.fn(),
}));

vi.mock('@/shared/storage/config-store', () => ({
  ConfigStore: {
    getInstance: () => config,
  },
}));

const widgetState = vi.hoisted(() => {
  interface FakeInstance {
    onSizeChange: ((size: { width: number; height: number }) => void) | null;
    onLayoutReset: (() => void) | null;
    onPositionChange: ((pos: { side: 'left' | 'right'; top: number }) => void) | null;
    setOnSizeChange: (fn: (size: { width: number; height: number }) => void) => void;
    setOnLayoutReset: (fn: () => void) => void;
    setOnPositionChange: (fn: (pos: { side: 'left' | 'right'; top: number }) => void) => void;
    setOnPanelToggle: (fn: unknown) => void;
    mount: () => void;
    apply: () => boolean;
    destroy: () => void;
    applyTabSession: () => void;
  }
  const instances: FakeInstance[] = [];
  class FakeWidget implements FakeInstance {
    onSizeChange: FakeInstance['onSizeChange'] = null;
    onLayoutReset: FakeInstance['onLayoutReset'] = null;
    onPositionChange: FakeInstance['onPositionChange'] = null;
    setOnPositionChange(fn: (pos: { side: 'left' | 'right'; top: number }) => void): void {
      this.onPositionChange = fn;
    }
    setOnPanelToggle = vi.fn();
    constructor() {
      instances.push(this);
    }
    setOnSizeChange(fn: (size: { width: number; height: number }) => void): void {
      this.onSizeChange = fn;
    }
    setOnLayoutReset(fn: () => void): void {
      this.onLayoutReset = fn;
    }
    mount(): void {}
    apply(): boolean {
      return true;
    }
    destroy(): void {}
    applyTabSession(): void {}
  }
  return { instances, FakeWidget };
});

vi.mock('../widget', () => ({ FloatingWidget: widgetState.FakeWidget }));

const CURRENT_SETTINGS = {
  enabled: true,
  position: { side: 'left' as const, top: 120 },
  blacklist: ['hidden.example'],
  panelWidth: 620,
  panelSize: { width: 420, height: 500 },
};

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let stop: (() => void) | null = null;

beforeEach(() => {
  vi.resetModules();
  widgetState.instances.length = 0;
  sessionClient.load.mockReset().mockResolvedValue({
    token: 'tab-token',
    open: false,
    conversationId: null,
  });
  config.get.mockReset().mockImplementation(async (key: string) => {
    if (key === 'floatingButtonSettings') return { ...CURRENT_SETTINGS };
    if (key === 'preferences') return { accentColor: '#c2410c' };
    return undefined;
  });
  config.set.mockReset().mockResolvedValue(undefined);
  config.onChange.mockReset().mockReturnValue(() => {});
  vi.stubGlobal('browser', { runtime: {} });
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.unstubAllGlobals();
});

describe('浮窗尺寸与位置持久化接线', () => {
  async function boot() {
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();
    return widgetState.instances[0]!;
  }

  it('松手持久化 panelSize，保留黑名单、位置与旧 panelWidth', async () => {
    const instance = await boot();
    instance.onSizeChange?.({ width: 480, height: 560 });
    await flush();

    expect(config.set).toHaveBeenCalledWith('floatingButtonSettings', {
      enabled: true,
      position: { side: 'left', top: 120 },
      blacklist: ['hidden.example'],
      panelWidth: 620,
      panelSize: { width: 480, height: 560 },
    });
  });

  it('重置布局会取消待执行的拖拽位置防抖写入，避免旧位置回写', async () => {
    const instance = await boot();
    config.set.mockClear();
    instance.onPositionChange?.({ side: 'right', top: 300 });
    instance.onLayoutReset?.();
    await new Promise((resolve) => setTimeout(resolve, 360));

    expect(config.set).toHaveBeenCalledTimes(1);
    expect(config.set).toHaveBeenCalledWith('floatingButtonSettings', {
      enabled: true,
      position: null,
      blacklist: ['hidden.example'],
      panelWidth: 620,
    });
  });

  it('尺寸写入与位置防抖写入串行合并，互不覆盖字段', async () => {
    let stored: Record<string, unknown> = structuredClone(CURRENT_SETTINGS);
    config.get.mockImplementation(async (key: string) => {
      if (key === 'floatingButtonSettings') return structuredClone(stored);
      if (key === 'preferences') return { accentColor: '#c2410c' };
      return undefined;
    });
    config.set.mockImplementation(async (key: string, value: unknown) => {
      if (key === 'floatingButtonSettings') stored = value as Record<string, unknown>;
    });

    const instance = await boot();
    config.set.mockClear();
    instance.onSizeChange?.({ width: 480, height: 560 });
    instance.onPositionChange?.({ side: 'right', top: 300 });
    await new Promise((resolve) => setTimeout(resolve, 360));

    expect(stored.panelSize).toEqual({ width: 480, height: 560 });
    expect(stored.position).toEqual({ side: 'right', top: 300 });
    expect(stored.blacklist).toEqual(['hidden.example']);
    expect(stored.panelWidth).toBe(620);
  });

  it('连续缩放与重置按顺序落盘，重置最终生效', async () => {
    let stored: Record<string, unknown> = structuredClone(CURRENT_SETTINGS);
    config.get.mockImplementation(async (key: string) => {
      if (key === 'floatingButtonSettings') return structuredClone(stored);
      if (key === 'preferences') return { accentColor: '#c2410c' };
      return undefined;
    });
    config.set.mockImplementation(async (key: string, value: unknown) => {
      if (key === 'floatingButtonSettings') stored = value as Record<string, unknown>;
    });

    const instance = await boot();
    instance.onSizeChange?.({ width: 480, height: 560 });
    instance.onLayoutReset?.();
    await flush();
    await flush();

    expect(stored.panelSize).toBeUndefined();
    expect(stored.position).toBeNull();
    expect(stored.blacklist).toEqual(['hidden.example']);
  });

  it('重置布局清除 panelSize 与 position，保留黑名单与旧 panelWidth', async () => {
    const instance = await boot();
    instance.onLayoutReset?.();
    await flush();

    expect(config.set).toHaveBeenCalledWith('floatingButtonSettings', {
      enabled: true,
      position: null,
      blacklist: ['hidden.example'],
      panelWidth: 620,
    });
  });
});

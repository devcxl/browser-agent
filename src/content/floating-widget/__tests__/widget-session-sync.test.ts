import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIDGET_TAB_SESSION_PING, WIDGET_TAB_SESSION_SYNC } from '@/shared/widget-session';

/**
 * content 入口接收后台推送的展示迁移/互斥收起同步消息。
 * 只应用后台给出的会话/开合快照，不重新读取或触发运行。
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
    session: unknown;
    applyOptions: unknown;
    applyTabSession: (session: unknown, options?: unknown) => void;
    setOnPositionChange: (fn: unknown) => void;
    setOnPanelToggle: (fn: unknown) => void;
    mount: () => void;
    apply: () => boolean;
    destroy: () => void;
  }
  const instances: FakeInstance[] = [];
  class FakeWidget implements FakeInstance {
    session: unknown = null;
    applyOptions: unknown = undefined;
    setOnPositionChange = vi.fn();
    constructor() {
      instances.push(this);
    }
    setOnPanelToggle = vi.fn();
    applyTabSession(session: unknown, options?: unknown): void {
      this.session = session;
      this.applyOptions = options;
    }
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
const listeners = new Set<
  (message: unknown, sender?: unknown, sendResponse?: (response: unknown) => void) => unknown
>();
const removeListener = vi.fn(
  (fn: (message: unknown, sender?: unknown, sendResponse?: (response: unknown) => void) => unknown) =>
    listeners.delete(fn),
);

beforeEach(() => {
  vi.resetModules();
  listeners.clear();
  removeListener.mockClear();
  sessionClient.load.mockReset().mockResolvedValue({
    token: 'tab-token',
    open: true,
    conversationId: 'conv-1',
  });
  sessionClient.update.mockReset();
  config.get.mockReset().mockImplementation(async (key: string) => {
    if (key === 'floatingButtonSettings') return ENABLED_SETTINGS;
    if (key === 'preferences') return { accentColor: '#c2410c' };
    return undefined;
  });
  config.onChange.mockReset().mockReturnValue(() => {});
  widgetState.instances.length = 0;
  vi.stubGlobal('browser', {
    runtime: {
      onMessage: {
        addListener: (
          fn: (message: unknown, sender?: unknown, sendResponse?: (response: unknown) => void) => unknown,
        ) => {
          listeners.add(fn);
        },
        removeListener,
      },
    },
  });
});

afterEach(() => {
  stop?.();
  stop = null;
  vi.unstubAllGlobals();
});

describe('浮窗展示同步消息', () => {
  it('收到后台同步后更新本标签会话与开合，并忽略非法消息', async () => {
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();

    const instance = widgetState.instances[0]!;
    expect(instance.session).toMatchObject({ token: 'tab-token', open: true });

    // 非法消息被忽略，保持原状态
    for (const listener of listeners) listener({ type: WIDGET_TAB_SESSION_SYNC, session: null });
    expect(instance.session).toMatchObject({ token: 'tab-token', open: true });

    const next = { token: 'tab-token', open: false, conversationId: 'conv-2' };
    for (const listener of listeners) {
      listener({ type: WIDGET_TAB_SESSION_SYNC, session: next });
    }
    expect(instance.session).toEqual(next);
    expect(instance.applyOptions).toEqual({ reload: false });

    // 迁移/互斥收起携带 reload:true，要求原页下次打开重载 iframe，并回执应用成功
    const acks: unknown[] = [];
    for (const listener of listeners) {
      listener(
        { type: WIDGET_TAB_SESSION_SYNC, session: next, reload: true },
        undefined,
        (response: unknown) => acks.push(response),
      );
    }
    expect(instance.applyOptions).toEqual({ reload: true });
    expect(acks).toEqual([{ ok: true }]);
  });

  it('响应后台 ping 探测（仅已挂载浮窗时）', async () => {
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();
    const responses: unknown[] = [];
    for (const listener of listeners) {
      listener({ type: WIDGET_TAB_SESSION_PING }, undefined, (res: unknown) => responses.push(res));
    }
    expect(responses).toEqual([{ ok: true }]);
  });

  it('停止浮窗时移除同步消息监听', async () => {
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await startFloatingWidget();
    expect(listeners.size).toBe(1);
    stopFloatingWidget();
    stop = null;
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it('运行时缺少 onMessage 时安全跳过', async () => {
    vi.stubGlobal('browser', { runtime: {} });
    const { startFloatingWidget, stopFloatingWidget } = await import('../index');
    stop = stopFloatingWidget;
    await expect(startFloatingWidget()).resolves.toBeUndefined();
    expect(widgetState.instances).toHaveLength(1);
  });
});

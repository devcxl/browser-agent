import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FloatingWidget } from '../widget';
import { ConfigStore } from '@/shared/storage/config-store';
import type { FloatingButtonSettings } from '@/shared/types/storage';
import {
  baseSettings,
  createBrowserStub,
  createCanvasContextStub,
  firePointer,
  mountWidget,
  patchPointerCapture,
} from './helpers/widget-harness';

const {
  toggleMock,
  ctorMock,
  destroyMock,
  setSizeMock,
  markReloadMock,
  setAnchorMock,
  toggleHook,
} = vi.hoisted(() => ({
  toggleMock: vi.fn(),
  ctorMock: vi.fn(),
  destroyMock: vi.fn(),
  setSizeMock: vi.fn(),
  markReloadMock: vi.fn(),
  setAnchorMock: vi.fn(),
  toggleHook: { fn: null as (() => void) | null },
}));

let panelIsOpen = false;
let panelCloseCallback: (() => void) | null = null;
let panelOptions: {
  panelSize?: { width: number; height: number };
  onSizeChange?: (size: { width: number; height: number }) => void;
  onResetLayout?: () => void;
} | null = null;

vi.mock('../panel', () => ({
  ChatPanel: class {
    constructor(
      _container: HTMLElement,
      _side: 'left' | 'right',
      _onStatus?: unknown,
      onClose?: () => void,
      options: NonNullable<typeof panelOptions> = {},
    ) {
      panelIsOpen = false;
      panelCloseCallback = onClose ?? null;
      panelOptions = options;
      ctorMock();
    }
    get isOpen(): boolean {
      return panelIsOpen;
    }
    setAnchor(): void {
      setAnchorMock();
    }
    markReloadOnNextOpen(): void {
      markReloadMock();
    }
    toggle(): void {
      toggleMock();
      panelIsOpen = !panelIsOpen;
      toggleHook.fn?.();
    }
    setSize(size?: { width: number; height: number }): void {
      setSizeMock(size);
    }
    resetLayout(): void {}
    destroy(): void {
      panelIsOpen = false;
      destroyMock();
    }
  },
}));

patchPointerCapture();

let currentBrowser: ReturnType<typeof createBrowserStub>;
let widget: FloatingWidget | null = null;

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function mount(settings: FloatingButtonSettings = baseSettings): ShadowRoot {
  const mounted = mountWidget(settings);
  widget = mounted.widget;
  return mounted.shadow;
}

async function openPanel(shadow: ShadowRoot): Promise<HTMLButtonElement> {
  const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
  firePointer(btn, 'pointerdown', 100, 100);
  firePointer(btn, 'pointerup', 100, 100);
  await flush();
  return btn;
}

describe('FloatingWidget 分支补齐', () => {
  beforeEach(() => {
    toggleMock.mockClear();
    ctorMock.mockClear();
    destroyMock.mockClear();
    setSizeMock.mockClear();
    markReloadMock.mockClear();
    setAnchorMock.mockClear();
    widget = null;
    panelIsOpen = false;
    panelCloseCallback = null;
    panelOptions = null;
    toggleHook.fn = null;
    currentBrowser = createBrowserStub();
    vi.stubGlobal('browser', currentBrowser.browser);
    ConfigStore.resetInstance();
    document.documentElement.innerHTML = '';
    document.body.innerHTML = '';
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createCanvasContextStub());
  });

  afterEach(() => {
    widget?.destroy();
    widget = null;
    ConfigStore.resetInstance();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('apply 相同位置不重新定位；恢复默认位置时若本来就在默认侧则不更新朝向', () => {
    const shadow = mount({
      ...baseSettings,
      position: { side: 'right', top: 120 },
    });
    const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
    const botUpdate = vi.spyOn(
      (widget as unknown as { bot: { update: (value: unknown) => void } }).bot,
      'update',
    );

    expect(widget?.apply({ ...baseSettings, position: { side: 'right', top: 120 } })).toBe(true);
    expect(botUpdate).not.toHaveBeenCalled();

    expect(widget?.apply(baseSettings)).toBe(true);
    expect(btn.style.top).toBe('200px');
    expect(botUpdate).not.toHaveBeenCalled();
  });

  it('销毁后触发的 preferences 回调与 apply 不再操作已移除按钮', () => {
    const shadow = mount();
    const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
    const calls = currentBrowser.browser.storage.onChanged.addListener.mock.calls;
    const handler = calls[calls.length - 1]![0] as (
      changes: Record<string, { newValue?: unknown }>,
    ) => void;

    widget?.destroy();
    expect(() => handler({ preferences: { newValue: { accentColor: '#2563eb' } } })).not.toThrow();
    expect(btn.style.background).toBe('');
    expect(widget?.apply({ ...baseSettings, position: { side: 'left', top: 80 } })).toBe(true);
  });

  it('重置布局在默认右侧且未设置回调时通知位置变化', async () => {
    const shadow = mount();
    const onPositionChange = vi.fn();
    widget?.setOnPositionChange(onPositionChange);
    await openPanel(shadow);

    panelOptions?.onResetLayout?.();
    expect(onPositionChange).toHaveBeenCalledWith({ side: 'right', top: 200 });
  });

  it('打开意图返回同一会话时不标记重载', async () => {
    const shadow = mount();
    widget!.applyTabSession({ token: 't1', open: false, conversationId: 'conv-same' });
    widget!.setOnOpenRequest(async () => ({
      action: 'open' as const,
      session: { token: 't1', open: true, conversationId: 'conv-same' },
    }));
    await openPanel(shadow);
    await flush();

    expect(markReloadMock).not.toHaveBeenCalled();
    expect(toggleMock).toHaveBeenCalledTimes(1);
  });

  it('销毁后触发面板关闭回调安全忽略已移除按钮', async () => {
    const shadow = mount();
    await openPanel(shadow);
    expect(panelCloseCallback).not.toBeNull();
    widget?.destroy();
    expect(() => panelCloseCallback?.()).not.toThrow();
  });

  it('打开过程中控件被销毁时切换状态默认回退为未打开', async () => {
    const shadow = mount();
    const btn = shadow.querySelector('button.float-btn') as HTMLButtonElement;
    toggleHook.fn = () => {
      widget?.destroy();
    };
    firePointer(btn, 'pointerdown', 100, 100);
    firePointer(btn, 'pointerup', 100, 100);
    await flush();
    await flush();
    expect(destroyMock).toHaveBeenCalled();
    expect(btn.classList.contains('is-open')).toBe(false);
  });

  it('面板已创建时 apply 相同尺寸、空尺寸与同宽不同高分别处理', async () => {
    const shadow = mount({ ...baseSettings, panelSize: { width: 500, height: 600 } });
    await openPanel(shadow);
    expect(ctorMock).toHaveBeenCalledTimes(1);

    widget?.apply({ ...baseSettings, panelSize: { width: 500, height: 600 } });
    expect(setSizeMock).not.toHaveBeenCalled();

    widget?.apply({ ...baseSettings, panelSize: { width: 500, height: 520 } });
    expect(setSizeMock).toHaveBeenCalledWith({ width: 500, height: 520 });

    const noSizeShadow = mount(baseSettings);
    await openPanel(noSizeShadow);
    setSizeMock.mockClear();
    widget?.apply(baseSettings);
    expect(setSizeMock).not.toHaveBeenCalled();

    widget?.apply({ ...baseSettings, panelSize: { width: 480, height: 520 } });
    expect(setSizeMock).toHaveBeenCalledWith({ width: 480, height: 520 });
  });
});

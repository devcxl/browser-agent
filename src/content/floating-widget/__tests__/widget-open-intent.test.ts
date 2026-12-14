import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FloatingWidget } from '../widget';
import { ConfigStore } from '@/shared/storage/config-store';
import {
  baseSettings,
  createBrowserStub,
  createCanvasContextStub,
  firePointer,
  mountWidget,
  patchPointerCapture,
} from './helpers/widget-harness';

const { toggleMock, ctorMock, markReloadMock } = vi.hoisted(() => ({
  toggleMock: vi.fn(),
  ctorMock: vi.fn(),
  markReloadMock: vi.fn(),
}));

let panelIsOpen = false;

vi.mock('../panel', () => ({
  ChatPanel: class {
    constructor() {
      panelIsOpen = false;
      ctorMock();
    }
    get isOpen(): boolean {
      return panelIsOpen;
    }
    setAnchor(): void {}
    markReloadOnNextOpen(): void {
      markReloadMock();
    }
    toggle(): void {
      toggleMock();
      panelIsOpen = !panelIsOpen;
    }
    setWidth(): void {}
    destroy(): void {
      panelIsOpen = false;
    }
  },
}));

patchPointerCapture();

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let widget: FloatingWidget | null = null;

function setup(): { widget: FloatingWidget; btn: HTMLButtonElement } {
  const mounted = mountWidget(baseSettings);
  widget = mounted.widget;
  return {
    widget: mounted.widget,
    btn: mounted.shadow.querySelector('button.float-btn') as HTMLButtonElement,
  };
}

function tap(btn: HTMLButtonElement): void {
  firePointer(btn, 'pointerdown', 100, 100);
  firePointer(btn, 'pointerup', 100, 100);
}

beforeEach(() => {
  toggleMock.mockClear();
  ctorMock.mockClear();
  markReloadMock.mockClear();
  widget = null;
  panelIsOpen = false;
  vi.stubGlobal('browser', createBrowserStub().browser);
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

describe('FloatingWidget 点球打开意图', () => {
  it('主界面已存在时只定位，不打开第二份浮窗', async () => {
    const { widget: instance, btn } = setup();
    const onOpenRequest = vi.fn(async () => ({ action: 'focus-main' as const }));
    instance.setOnOpenRequest(onOpenRequest);

    tap(btn);
    await flush();

    expect(onOpenRequest).toHaveBeenCalledTimes(1);
    expect(ctorMock).not.toHaveBeenCalled();
    expect(toggleMock).not.toHaveBeenCalled();
    expect(btn.classList.contains('is-open')).toBe(false);
  });

  it('连续快速点击只请求一次后台；打开后再次点击只收起，不再请求', async () => {
    const { widget: instance, btn } = setup();
    let resolveIntent: ((value: { action: 'open' }) => void) | undefined;
    const onOpenRequest = vi.fn(
      () =>
        new Promise<{ action: 'open' }>((resolve) => {
          resolveIntent = resolve;
        }),
    );
    instance.setOnOpenRequest(onOpenRequest);

    tap(btn);
    tap(btn);
    await flush();
    expect(onOpenRequest).toHaveBeenCalledTimes(1);

    resolveIntent?.({ action: 'open' });
    await flush();
    await flush();
    expect(ctorMock).toHaveBeenCalledTimes(1);
    expect(toggleMock).toHaveBeenCalledTimes(1);

    // 面板已打开：点球收起，不再询问后台打开意图
    tap(btn);
    await flush();
    expect(onOpenRequest).toHaveBeenCalledTimes(1);
    expect(toggleMock).toHaveBeenCalledTimes(2);
  });

  it('后台返回更新后的会话时重载旧 iframe，避免显示上一会话草稿', async () => {
    const { widget: instance, btn } = setup();
    instance.applyTabSession(
      { token: 't1', open: false, conversationId: 'conv-old' },
      { reload: false },
    );
    const onOpenRequest = vi.fn(async () => ({
      action: 'open' as const,
      session: { token: 't1', open: true, conversationId: 'conv-new' },
    }));
    instance.setOnOpenRequest(onOpenRequest);

    tap(btn);
    await flush();
    await flush();

    expect(markReloadMock).toHaveBeenCalledTimes(1);
    expect(toggleMock).toHaveBeenCalledTimes(1);
  });

  it('面板尚未创建时会话变化会在创建后标记重载', async () => {
    const { widget: instance, btn } = setup();
    instance.applyTabSession({
      token: 't1',
      open: false,
      conversationId: 'conv-old',
    });
    instance.setOnOpenRequest(async () => ({
      action: 'open',
      session: { token: 't1', open: true, conversationId: 'conv-new' },
    }));

    tap(btn);
    await flush();
    await flush();

    expect(markReloadMock).toHaveBeenCalledTimes(1);
    expect(toggleMock).toHaveBeenCalledTimes(1);
  });

  it('已有隐藏面板时后台返回不同会话会直接标记重载', async () => {
    const { widget: instance, btn } = setup();
    instance.applyTabSession({ token: 't1', open: true, conversationId: 'conv-old' });
    await flush();
    await flush();
    instance.applyTabSession({ token: 't1', open: false, conversationId: 'conv-old' });
    await flush();
    markReloadMock.mockClear();
    instance.setOnOpenRequest(async () => ({
      action: 'open',
      session: { token: 't1', open: true, conversationId: 'conv-new' },
    }));

    tap(btn);
    await flush();
    await flush();

    expect(markReloadMock).toHaveBeenCalledTimes(1);
    expect(toggleMock).toHaveBeenCalled();
  });

  it('后台意图失败/超时按本地降级打开浮窗，不阻断聊天', async () => {
    const { widget: instance, btn } = setup();
    instance.setOnOpenRequest(async () => {
      throw new Error('rpc down');
    });

    tap(btn);
    await flush();
    await flush();

    expect(toggleMock).toHaveBeenCalledTimes(1);
    expect(btn.classList.contains('is-open')).toBe(true);
  });

  it('未设置打开意图回调时保持既有本地打开行为', async () => {
    const { btn } = setup();
    tap(btn);
    await flush();
    await flush();
    expect(toggleMock).toHaveBeenCalledTimes(1);
  });
});

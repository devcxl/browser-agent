import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EmbeddedHeader } from '../components/EmbeddedHeader';
import { createI18nMock } from '@/test/i18n-mock';

vi.stubGlobal('browser', { i18n: createI18nMock() });

function patchPointerCapture(): void {
  if (typeof Element.prototype.setPointerCapture !== 'function') {
    Element.prototype.setPointerCapture = () => {};
  }
  if (typeof Element.prototype.releasePointerCapture !== 'function') {
    Element.prototype.releasePointerCapture = () => {};
  }
}

function firePointer(
  el: Element,
  type: string,
  props: { screenX?: number; screenY?: number; pointerId?: number } = {},
): void {
  fireEvent(
    el,
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: props.pointerId ?? 1,
      screenX: props.screenX ?? 0,
      screenY: props.screenY ?? 0,
    }),
  );
}

describe('EmbeddedHeader', () => {
  beforeEach(() => {
    patchPointerCapture();
    vi.restoreAllMocks();
  });

  it('渲染会话标题与当前网页', () => {
    render(<EmbeddedHeader title="挑选相机" hostname="camera.example" />);

    expect(screen.getByTestId('embedded-title')).toHaveTextContent('挑选相机');
    expect(screen.getByTestId('embedded-page')).toHaveTextContent('当前网页：camera.example');
  });

  it('没有标题时回退到应用名', () => {
    render(<EmbeddedHeader title="   " />);
    expect(screen.getByTestId('embedded-title')).toHaveTextContent('BrowserAgent');
  });

  it('收起按钮使用可访问名并触发 onClose', async () => {
    const onClose = vi.fn();
    render(<EmbeddedHeader onClose={onClose} />);

    const closeBtn = screen.getByRole('button', { name: '收起聊天' });
    await userEvent.click(closeBtn);

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('主界面展开不可用时禁用并解释原因', () => {
    render(<EmbeddedHeader />);

    const expand = screen.getByTestId('embedded-expand-button');
    expect(expand).toBeDisabled();
    expect(expand).toHaveAttribute('title', '主界面展开暂不可用');
    expect(expand).toHaveAttribute('aria-label', '主界面展开暂不可用');

    const describedBy = expand.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(/尚不支持/);
  });

  it('能力可用时展开按钮启用并触发 onExpand', async () => {
    const onExpand = vi.fn();
    render(<EmbeddedHeader canExpand onExpand={onExpand} />);

    const expand = screen.getByTestId('embedded-expand-button');
    expect(expand).not.toBeDisabled();
    await userEvent.click(expand);

    expect(onExpand).toHaveBeenCalledOnce();
  });

  it('左侧抽屉按钮可访问并触发 onOpenDrawer', async () => {
    const user = userEvent.setup();
    const onOpenDrawer = vi.fn();
    render(<EmbeddedHeader onOpenDrawer={onOpenDrawer} />);

    const toggle = screen.getByTestId('drawer-toggle');
    expect(toggle).toHaveAttribute('aria-label', '打开会话导航');
    await user.click(toggle);
    expect(onOpenDrawer).toHaveBeenCalledOnce();
  });

  it('设置模式显示分类标题与保存操作，隐藏当前网页与展开按钮', () => {
    render(
      <EmbeddedHeader
        mode="settings"
        settingsTitle="数据"
        hostname="camera.example"
        readOnlyMode
        yoloMode
        settingsActions={<span data-testid="settings-save-slot">未保存</span>}
      />,
    );

    expect(screen.getByTestId('embedded-title')).toHaveTextContent('数据');
    expect(screen.getByTestId('settings-save-slot')).toBeInTheDocument();
    expect(screen.queryByTestId('embedded-page')).toBeNull();
    expect(screen.queryByTestId('mode-status-read-only')).toBeNull();
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
    expect(screen.queryByTestId('embedded-expand-button')).toBeNull();
  });

  it('常规模式标准状态不显示模式徽标；只读优先于 YOLO', () => {
    const { unmount } = render(<EmbeddedHeader hostname="camera.example" />);
    expect(screen.queryByTestId('mode-status-read-only')).toBeNull();
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
    unmount();

    render(<EmbeddedHeader hostname="camera.example" readOnlyMode yoloMode />);
    expect(screen.getByTestId('mode-status-read-only')).toHaveTextContent('只读');
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
  });

  it('标题栏不再承担独立拖动：指针拖拽不向父窗口发送拖动消息', () => {
    const post = vi.spyOn(window.parent, 'postMessage');
    render(<EmbeddedHeader />);
    const header = screen.getByTestId('embedded-header');

    firePointer(header, 'pointerdown', { screenX: 120, screenY: 90 });
    firePointer(header, 'pointermove', { screenX: 90, screenY: 70 });
    firePointer(header, 'pointerup', { screenX: 90, screenY: 70 });

    expect(post).not.toHaveBeenCalled();
  });

  it('普通点击标题栏空白处不触发展开', () => {
    const onExpand = vi.fn();
    render(<EmbeddedHeader canExpand onExpand={onExpand} />);
    const header = screen.getByTestId('embedded-header');

    fireEvent.click(header);

    expect(onExpand).not.toHaveBeenCalled();
  });
});

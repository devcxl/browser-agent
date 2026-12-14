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

  it('拖动标题栏发送 start/move/end 消息，使用屏幕坐标', () => {
    const post = vi.spyOn(window.parent, 'postMessage');
    render(<EmbeddedHeader />);
    const header = screen.getByTestId('embedded-header');

    firePointer(header, 'pointerdown', { screenX: 120, screenY: 90 });
    firePointer(header, 'pointermove', { screenX: 90, screenY: 70 });
    firePointer(header, 'pointerup', { screenX: 90, screenY: 70 });

    expect(post).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        source: 'ba-floating-widget',
        type: 'panel-drag',
        phase: 'start',
        screenX: 120,
        screenY: 90,
      }),
      '*',
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ phase: 'move', screenX: 90, screenY: 70 }),
      '*',
    );
    expect(post).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ phase: 'end', screenX: 90, screenY: 70 }),
      '*',
    );
  });

  it('在按钮上按下不启动拖动（不误触发标题栏移动）', async () => {
    const post = vi.spyOn(window.parent, 'postMessage');
    const onExpand = vi.fn();
    render(<EmbeddedHeader canExpand onExpand={onExpand} />);

    const expand = screen.getByTestId('embedded-expand-button');
    firePointer(expand, 'pointerdown', { screenX: 10, screenY: 10 });
    firePointer(expand, 'pointerup', { screenX: 10, screenY: 10 });

    expect(post).not.toHaveBeenCalled();
    expect(onExpand).not.toHaveBeenCalled();
  });

  it('普通点击标题栏空白处不触发展开', () => {
    const onExpand = vi.fn();
    render(<EmbeddedHeader canExpand onExpand={onExpand} />);
    const header = screen.getByTestId('embedded-header');

    fireEvent.click(header);

    expect(onExpand).not.toHaveBeenCalled();
  });
});

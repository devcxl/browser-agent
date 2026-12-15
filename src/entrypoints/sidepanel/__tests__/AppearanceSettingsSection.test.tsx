import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { AppearanceSettingsSection } from '../components/settings/AppearanceSettingsSection';
import { mockBrowserStorage } from './test-utils';

let storage: Record<string, unknown>;
let mock: ReturnType<typeof mockBrowserStorage>;

beforeEach(() => {
  mock = mockBrowserStorage();
  storage = mock.storage;
});

function slider(): HTMLInputElement {
  return screen.getByTestId('chat-detail-level-slider') as HTMLInputElement;
}

describe('AppearanceSettingsSection 手动保存', () => {
  it('默认显示 standard，并渲染三档标签', async () => {
    render(<AppearanceSettingsSection />);

    await waitFor(() => expect(slider().value).toBe('1'));
    expect(screen.getByText('仅回复')).toBeDefined();
    expect(screen.getByText('工具操作')).toBeDefined();
    expect(screen.getByText('思考过程')).toBeDefined();
    expect(slider().getAttribute('aria-valuetext')).toBe('工具操作');
  });

  it('拖动详细度不会自动写入，点击保存后落盘', async () => {
    render(<AppearanceSettingsSection />);
    await waitFor(() => expect(slider().value).toBe('1'));

    fireEvent.change(slider(), { target: { value: '2' } });
    expect(slider().getAttribute('aria-valuetext')).toBe('思考过程');
    expect(
      (storage.preferences as { chatDetailLevel?: string } | undefined)?.chatDetailLevel,
    ).toBeUndefined();

    fireEvent.click(screen.getByTestId('appearance-detail-level-save'));
    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
    expect(screen.getByTestId('appearance-detail-level-status').textContent).toContain('已保存');
  });

  it('主题与主色各自独立保存', async () => {
    render(<AppearanceSettingsSection />);
    await waitFor(() => expect(slider().value).toBe('1'));

    fireEvent.click(screen.getByTestId('accent-preset-2563eb'));
    expect(
      (storage.preferences as { accentColor?: string } | undefined)?.accentColor,
    ).toBeUndefined();
    fireEvent.click(screen.getByTestId('appearance-accent-save'));
    await waitFor(() => {
      expect((storage.preferences as { accentColor?: string } | undefined)?.accentColor).toBe(
        '#2563eb',
      );
    });
    expect(screen.getByTestId('appearance-accent-status').textContent).toContain('已保存');
  });

  it('读取已保存的 minimal 偏好', async () => {
    storage.preferences = {
      theme: 'system',
      sidebarExpanded: true,
      chatDetailLevel: 'minimal',
    };

    render(<AppearanceSettingsSection />);

    await waitFor(() => expect(slider().value).toBe('0'));
    expect(slider().getAttribute('aria-valuetext')).toBe('仅回复');
  });

  it('写入失败展示可重试错误，重试后保存最新选择', async () => {
    render(<AppearanceSettingsSection />);
    await waitFor(() => expect(slider().value).toBe('1'));

    mock.local.set.mockRejectedValueOnce(new Error('quota'));
    fireEvent.change(slider(), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('appearance-detail-level-save'));

    const status = await screen.findByTestId('appearance-detail-level-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('quota');

    fireEvent.click(screen.getByTestId('appearance-detail-level-status-retry'));
    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
  });
});

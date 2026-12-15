import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { AppearanceSettingsSection } from '../components/settings/AppearanceSettingsSection';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
} from '../components/settings/manual-save';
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

function renderSection() {
  const registry = createSettingsSaveRegistry();
  render(
    <SettingsSaveProvider registry={registry}>
      <AppearanceSettingsSection />
      <SettingsSaveIndicator registry={registry} />
    </SettingsSaveProvider>,
  );
  return registry;
}

describe('AppearanceSettingsSection 手动保存', () => {
  it('默认显示 standard，并渲染三档标签', async () => {
    renderSection();

    await waitFor(() => expect(slider().value).toBe('1'));
    expect(screen.getByText('仅回复')).toBeDefined();
    expect(screen.getByText('工具操作')).toBeDefined();
    expect(screen.getByText('思考过程')).toBeDefined();
    expect(slider().getAttribute('aria-valuetext')).toBe('工具操作');
  });

  it('拖动详细度不会自动写入，点击 header 保存后落盘', async () => {
    renderSection();
    await waitFor(() => expect(slider().value).toBe('1'));

    fireEvent.change(slider(), { target: { value: '2' } });
    expect(slider().getAttribute('aria-valuetext')).toBe('思考过程');
    expect(storage.preferences as { chatDetailLevel?: string } | undefined).toBeUndefined();
    expect(screen.getByTestId('settings-save-unsaved').textContent).toContain('有未保存的改动');

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );
  });

  it('主题与主色统一由 header 保存一次写入全部改动', async () => {
    renderSection();
    await waitFor(() => expect(slider().value).toBe('1'));

    fireEvent.click(screen.getByTestId('accent-preset-2563eb'));
    fireEvent.change(slider(), { target: { value: '0' } });
    expect(storage.preferences as { accentColor?: string } | undefined).toBeUndefined();

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() => {
      const prefs = storage.preferences as
        | { accentColor?: string; chatDetailLevel?: string }
        | undefined;
      expect(prefs?.accentColor).toBe('#2563eb');
      expect(prefs?.chatDetailLevel).toBe('minimal');
    });
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );
  });

  it('读取已保存的 minimal 偏好', async () => {
    storage.preferences = {
      theme: 'system',
      sidebarExpanded: true,
      chatDetailLevel: 'minimal',
    };

    renderSection();

    await waitFor(() => expect(slider().value).toBe('0'));
    expect(slider().getAttribute('aria-valuetext')).toBe('仅回复');
  });

  it('写入失败展示可重试错误，重试后保存最新选择', async () => {
    renderSection();
    await waitFor(() => expect(slider().value).toBe('1'));

    mock.local.set.mockRejectedValueOnce(new Error('quota'));
    fireEvent.change(slider(), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('settings-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
    const status = screen.getByTestId('settings-save-indicator');
    expect(status.textContent).not.toContain('quota');

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
  });
});

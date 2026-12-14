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

describe('AppearanceSettingsSection 对话详细度', () => {
  it('默认显示 standard，并渲染三档标签', async () => {
    render(<AppearanceSettingsSection />);

    await waitFor(() => expect(slider().value).toBe('1'));
    expect(screen.getByText('仅回复')).toBeDefined();
    expect(screen.getByText('工具操作')).toBeDefined();
    expect(screen.getByText('思考过程')).toBeDefined();
    expect(slider().getAttribute('aria-valuetext')).toBe('工具操作');
  });

  it('拖动到 detailed 后写入偏好', async () => {
    render(<AppearanceSettingsSection />);
    await waitFor(() => expect(slider().value).toBe('1'));

    fireEvent.change(slider(), { target: { value: '2' } });

    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
    expect(slider().getAttribute('aria-valuetext')).toBe('思考过程');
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

  it('连续修改排队写入，慢请求不会用旧快照覆盖新值', async () => {
    render(<AppearanceSettingsSection />);
    await waitFor(() => expect(slider().value).toBe('1'));

    // 第一次写入悬挂，第二次必须等它完成后再读取最新值合并
    let releaseFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    mock.local.set.mockImplementationOnce(async (items: Record<string, unknown>) => {
      await firstWrite;
      Object.assign(storage, items);
    });

    fireEvent.change(slider(), { target: { value: '0' } });
    await waitFor(() =>
      expect(screen.getByTestId('appearance-settings-save-status').textContent).toContain('保存中'),
    );

    fireEvent.change(slider(), { target: { value: '2' } });
    releaseFirst();

    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
  });

  it('写入失败展示可重试错误，重试后保存最新选择', async () => {
    render(<AppearanceSettingsSection />);
    await waitFor(() => expect(slider().value).toBe('1'));

    mock.local.set.mockRejectedValueOnce(new Error('quota'));
    fireEvent.change(slider(), { target: { value: '2' } });

    const status = await screen.findByTestId('appearance-settings-save-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('quota');

    fireEvent.click(screen.getByTestId('appearance-settings-save-status-retry'));
    await waitFor(() => {
      const prefs = storage.preferences as { chatDetailLevel?: string } | undefined;
      expect(prefs?.chatDetailLevel).toBe('detailed');
    });
  });
});

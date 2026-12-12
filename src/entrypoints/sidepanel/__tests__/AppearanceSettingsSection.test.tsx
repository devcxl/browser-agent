import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { AppearanceSettingsSection } from '../components/settings/AppearanceSettingsSection';
import { mockBrowserStorage } from './test-utils';

let storage: Record<string, unknown>;

beforeEach(() => {
  ({ storage } = mockBrowserStorage());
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
});

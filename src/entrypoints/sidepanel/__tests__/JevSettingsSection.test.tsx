import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { JevSettingsSection } from '../components/settings/JevSettingsSection';
import { ConfigStore } from '@/shared/storage';
import type { JevSettings } from '@/shared/types';
import { mockBrowserStorage } from './test-utils';

let mock: ReturnType<typeof mockBrowserStorage>;

beforeEach(async () => {
  mock = mockBrowserStorage();
  await ConfigStore.getInstance().set<JevSettings>('jevSettings', {
    enabled: false,
    apiKey: 'sk-existing',
  });
  mock.local.set.mockClear();
});

describe('JevSettingsSection 自动保存', () => {
  it('不再渲染统一的“保存 API key”按钮', () => {
    render(<JevSettingsSection />);
    expect(screen.queryByText('保存 Jev API key')).toBeNull();
    expect(screen.getByTestId('jev-api-key-input')).toBeTruthy();
  });

  it('密钥失焦后自动保存且不回显凭据到状态提示', async () => {
    render(<JevSettingsSection />);
    await waitFor(() =>
      expect((screen.getByTestId('jev-api-key-input') as HTMLInputElement).value).toBe(
        'sk-existing',
      ),
    );

    const input = screen.getByTestId('jev-api-key-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  sk-new  ' } });
    fireEvent.blur(input);

    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.apiKey).toBe('sk-new');
    });
    const status = screen.getByTestId('jev-settings-save-status');
    expect(status.textContent).toContain('已保存');
    expect(status.textContent).not.toContain('sk-new');
  });

  it('留空不会清除已保存密钥，只有显式清除才删除', async () => {
    render(<JevSettingsSection />);
    await waitFor(() =>
      expect((screen.getByTestId('jev-api-key-input') as HTMLInputElement).value).toBe(
        'sk-existing',
      ),
    );

    const input = screen.getByTestId('jev-api-key-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);

    const status = await screen.findByTestId('jev-settings-save-status');
    expect(status.textContent).toContain('请输入 API key');
    const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
    expect(stored.apiKey).toBe('sk-existing');

    fireEvent.click(screen.getByText('清除 Jev API key'));
    await waitFor(async () => {
      const cleared = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(cleared.apiKey).toBe('');
    });
  });

  it('启用开关立即保存，失败时保留上次有效状态并给出安全错误', async () => {
    render(<JevSettingsSection />);
    await waitFor(() =>
      expect((screen.getByTestId('jev-api-key-input') as HTMLInputElement).value).toBe(
        'sk-existing',
      ),
    );

    mock.local.set.mockRejectedValueOnce(new Error('storage quota sk-existing'));
    fireEvent.click(screen.getByRole('switch', { name: '启用 Jev' }));

    const status = await screen.findByTestId('jev-settings-save-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('sk-existing');
    expect(status.textContent).not.toContain('quota');

    const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
    expect(stored.enabled).toBe(false);
  });
});

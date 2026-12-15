import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { JevSettingsSection } from '../components/settings/JevSettingsSection';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
} from '../components/settings/manual-save';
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

function keyInput(): HTMLInputElement {
  return screen.getByTestId('jev-api-key-input') as HTMLInputElement;
}

async function waitForKey(value: string) {
  await waitFor(() => expect(keyInput().value).toBe(value));
}

function renderSection() {
  const registry = createSettingsSaveRegistry();
  render(
    <SettingsSaveProvider registry={registry}>
      <JevSettingsSection />
      <SettingsSaveIndicator registry={registry} />
    </SettingsSaveProvider>,
  );
  return registry;
}

describe('JevSettingsSection 手动保存', () => {
  it('输入密钥不自动写入，点击 header 保存后才落盘且状态不回显凭据', async () => {
    renderSection();
    await waitForKey('sk-existing');

    const input = keyInput();
    fireEvent.change(input, { target: { value: '  sk-new  ' } });
    fireEvent.blur(input);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await ConfigStore.getInstance().get<JevSettings>('jevSettings')).apiKey).toBe(
      'sk-existing',
    );
    expect(screen.getByTestId('settings-save-unsaved')).toBeTruthy();

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.apiKey).toBe('sk-new');
    });
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );
    const status = screen.getByTestId('settings-save-indicator');
    expect(status.textContent).not.toContain('sk-new');
  });

  it('留空视为未改动：不清除密钥、不出现可保存改动', async () => {
    renderSection();
    await waitForKey('sk-existing');

    fireEvent.change(keyInput(), { target: { value: '   ' } });
    expect(screen.getByTestId('settings-save-button')).toBeDisabled();
    expect((await ConfigStore.getInstance().get<JevSettings>('jevSettings')).apiKey).toBe(
      'sk-existing',
    );
  });

  it('启用开关失败后可重试，并保留同一次保存的密钥', async () => {
    renderSection();
    await waitForKey('sk-existing');

    mock.local.set.mockRejectedValueOnce(new Error('storage quota sk-existing'));
    fireEvent.click(screen.getByRole('switch', { name: '启用 Jev' }));
    await waitFor(async () =>
      expect((await ConfigStore.getInstance().get<JevSettings>('jevSettings')).enabled).toBe(
        false,
      ),
    );

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
    const status = screen.getByTestId('settings-save-indicator');
    expect(status.textContent).not.toContain('sk-existing');
    expect(status.textContent).not.toContain('quota');

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.enabled).toBe(true);
    });
  });

  it('清除密钥失败后可重试，成功后持久化清空', async () => {
    renderSection();
    await waitForKey('sk-existing');

    mock.local.set.mockRejectedValueOnce(new Error('storage denied'));
    fireEvent.click(screen.getByText('清除 Jev API key'));

    const status = await screen.findByTestId('jev-clear-key-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('storage denied');

    fireEvent.click(screen.getByTestId('jev-clear-key-status-retry'));
    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored).toEqual({ enabled: false, apiKey: '' });
    });
  });
});

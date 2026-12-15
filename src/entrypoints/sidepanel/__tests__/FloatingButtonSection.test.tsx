import React from 'react';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FloatingButtonSection } from '../components/FloatingButtonSection';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
} from '../components/settings/manual-save';
import { ConfigStore } from '@/shared/storage';
import type { FloatingButtonSettings } from '@/shared/types';
import { createI18nMock } from '@/test/i18n-mock';

function createMockBrowser() {
  const storage: Record<string, unknown> = {};
  const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>) => void> = [];
  const local = {
    get: vi.fn(async (keys: string | string[] | Record<string, unknown> | null) => {
      if (keys === null) return { ...storage };
      const keysArr = Array.isArray(keys) ? (keys as string[]) : [keys as string];
      const result: Record<string, unknown> = {};
      for (const key of keysArr) if (key in storage) result[key] = storage[key];
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: storage[key], newValue: value };
      }
      Object.assign(storage, items);
      if (Object.keys(changes).length > 0) for (const listener of listeners) listener(changes);
    }),
    remove: vi.fn(),
    clear: vi.fn(),
  };
  const onChanged = {
    addListener: vi.fn((listener: (typeof listeners)[0]) => listeners.push(listener)),
    removeListener: vi.fn((listener: (typeof listeners)[0]) => {
      const idx = listeners.indexOf(listener);
      if (idx >= 0) listeners.splice(idx, 1);
    }),
  };
  return { local, onChanged, storage, listeners };
}

let mockBrowser: ReturnType<typeof createMockBrowser>;

beforeEach(() => {
  mockBrowser = createMockBrowser();
  vi.stubGlobal('browser', {
    storage: { local: mockBrowser.local, onChanged: mockBrowser.onChanged },
    i18n: createI18nMock(),
  });
  ConfigStore.resetInstance();
});

afterEach(() => {
  ConfigStore.resetInstance();
});

async function seedSettings(settings: Partial<FloatingButtonSettings> = {}) {
  const configStore = ConfigStore.getInstance();
  await configStore.set('floatingButtonSettings', {
    enabled: true,
    position: null,
    blacklist: [],
    panelWidth: 420,
    ...settings,
  });
}

async function saved(): Promise<FloatingButtonSettings> {
  return ConfigStore.getInstance().get<FloatingButtonSettings>('floatingButtonSettings');
}

function renderSection() {
  const registry = createSettingsSaveRegistry();
  render(
    <SettingsSaveProvider registry={registry}>
      <FloatingButtonSection />
      <SettingsSaveIndicator registry={registry} />
    </SettingsSaveProvider>,
  );
  return registry;
}

describe('FloatingButtonSection 手动保存', () => {
  it('渲染时加载并显示默认设置', async () => {
    await seedSettings({ enabled: true, blacklist: [] });
    await act(async () => {
      renderSection();
    });
    const toggle = screen.getByRole('switch', { name: '启用浮动按钮' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('暂无隐藏站点')).toBeTruthy();
  });

  it('关闭总开关/拖动宽度只改草稿，点击 header 保存一次写入全部', async () => {
    await seedSettings({ enabled: true, panelWidth: 420 });
    await act(async () => {
      renderSection();
    });

    const toggle = screen.getByRole('switch', { name: '启用浮动按钮' });
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    const slider = screen.getByRole('slider', { name: '聊天面板宽度' });
    await act(async () => {
      fireEvent.change(slider, { target: { value: '600' } });
    });
    expect(screen.getByTestId('panel-width-value').textContent).toBe('600 px');
    expect((await saved()).enabled).toBe(true);
    expect((await saved()).panelWidth).toBe(420);
    expect(screen.getByTestId('settings-save-unsaved')).toBeTruthy();

    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => {
      const stored = await saved();
      expect(stored.enabled).toBe(false);
      expect(stored.panelWidth).toBe(600);
    });
  });

  it('删除黑名单条目只改草稿，点击 header 保存后写入', async () => {
    await seedSettings({ blacklist: ['example.com', 'test.org'] });
    await act(async () => {
      renderSection();
    });

    await userEvent.click(screen.getAllByText('移除')[0]!);
    expect((await saved()).blacklist).toEqual(['example.com', 'test.org']);

    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => expect((await saved()).blacklist).toEqual(['test.org']));
  });

  it('重置位置按钮将 position 设为 null', async () => {
    await seedSettings({ position: { side: 'right', top: 300 } });
    await act(async () => {
      renderSection();
    });

    await userEvent.click(screen.getByRole('button', { name: '重置按钮位置' }));
    await waitFor(async () => expect((await saved()).position).toBeNull());
  });

  it('写入失败时显示安全错误，重试后保存最新选择；放弃恢复上次有效值', async () => {
    await seedSettings({ enabled: true });
    await act(async () => {
      renderSection();
    });

    mockBrowser.local.set.mockRejectedValueOnce(new Error('storage quota'));
    await userEvent.click(screen.getByRole('switch', { name: '启用浮动按钮' }));
    await userEvent.click(screen.getByTestId('settings-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
    const status = screen.getByTestId('settings-save-indicator');
    expect(status.textContent).not.toContain('quota');

    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => expect((await saved()).enabled).toBe(false));
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );
  });

  it('放弃未保存改动后回到存储中的上次有效值', async () => {
    await seedSettings({ enabled: true });
    await act(async () => {
      renderSection();
    });

    mockBrowser.local.set.mockRejectedValueOnce(new Error('storage quota'));
    await userEvent.click(screen.getByRole('switch', { name: '启用浮动按钮' }));
    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
    await userEvent.click(screen.getByTestId('settings-discard-button'));

    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '启用浮动按钮' })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    );
    expect(screen.queryByTestId('settings-save-indicator')).toBeNull();
  });
});

import React from 'react';
import { render, screen, act, waitFor } from '@testing-library/react';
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

  it('关闭总开关只改草稿，点击 header 保存写入；不再显示宽度滑杆也不补 panelWidth', async () => {
    await seedSettings({ enabled: true });
    await act(async () => {
      renderSection();
    });

    expect(screen.queryByRole('slider', { name: '聊天面板宽度' })).toBeNull();

    const toggle = screen.getByRole('switch', { name: '启用浮动按钮' });
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect((await saved()).enabled).toBe(true);
    expect(screen.getByTestId('settings-save-unsaved')).toBeTruthy();

    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => {
      const stored = await saved();
      expect(stored.enabled).toBe(false);
      expect('panelWidth' in stored).toBe(false);
    });
  });

  it('保存其他设置时保留旧 panelWidth 原值（不迁移、不清理、不生效）', async () => {
    await seedSettings({ enabled: true, panelWidth: 620 });
    await act(async () => {
      renderSection();
    });

    await userEvent.click(screen.getByRole('switch', { name: '启用浮动按钮' }));
    await userEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => {
      const stored = await saved();
      expect(stored.enabled).toBe(false);
      expect(stored.panelWidth).toBe(620);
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

  it('重置位置与大小按钮将 position 设为 null 并清除 panelSize', async () => {
    await seedSettings({
      position: { side: 'right', top: 300 },
      panelSize: { width: 500, height: 600 },
      panelWidth: 620,
    });
    await act(async () => {
      renderSection();
    });

    const resetButton = screen.getByRole('button', { name: '重置位置与大小' });
    expect((resetButton as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(resetButton);
    await waitFor(async () => {
      const stored = await saved();
      expect(stored.position).toBeNull();
      expect('panelSize' in stored).toBe(false);
      // 旧 panelWidth 保留兼容，不清理
      expect(stored.panelWidth).toBe(620);
    });
  });

  it('位置与尺寸均为默认时禁用重置按钮；仅尺寸被修改也可重置', async () => {
    await seedSettings({ panelSize: { width: 420, height: 500 } });
    await act(async () => {
      renderSection();
    });

    const resetButton = screen.getByRole('button', { name: '重置位置与大小' });
    expect((resetButton as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(resetButton);
    await waitFor(async () => expect('panelSize' in (await saved())).toBe(false));
  });

  it('默认无位置与尺寸时重置按钮禁用', async () => {
    await seedSettings();
    await act(async () => {
      renderSection();
    });

    const resetButton = screen.getByRole('button', { name: '重置位置与大小' });
    expect((resetButton as HTMLButtonElement).disabled).toBe(true);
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

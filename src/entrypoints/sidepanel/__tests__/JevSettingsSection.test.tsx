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

function keyInput(): HTMLInputElement {
  return screen.getByTestId('jev-api-key-input') as HTMLInputElement;
}

async function waitForKey(value: string) {
  await waitFor(() => expect(keyInput().value).toBe(value));
}

describe('JevSettingsSection 自动保存', () => {
  it('不再渲染统一的“保存 API key”按钮', () => {
    render(<JevSettingsSection />);
    expect(screen.queryByText('保存 Jev API key')).toBeNull();
    expect(screen.getByTestId('jev-api-key-input')).toBeTruthy();
  });

  it('密钥失焦后自动保存且不回显凭据到状态提示', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    const input = keyInput();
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

  it('留空视为未改动：不清除密钥、不报错也不阻塞离开', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    const input = keyInput();
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);

    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.apiKey).toBe('sk-existing');
    });
    // 空草稿没有待提交内容，不出现错误状态
    expect(screen.queryByTestId('jev-settings-save-status')).toBeNull();

    fireEvent.click(screen.getByText('清除 Jev API key'));
    await waitFor(async () => {
      const cleared = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(cleared.apiKey).toBe('');
    });
  });

  it('输入过程中不写半截密钥，失焦后才落盘', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    const input = keyInput();
    fireEvent.change(input, { target: { value: 'sk-hal' } });
    await new Promise((resolve) => setTimeout(resolve, 500));

    // 防抖不以半截密钥覆盖已保存值
    const midway = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
    expect(midway.apiKey).toBe('sk-existing');

    fireEvent.blur(input);
    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.apiKey).toBe('sk-hal');
    });
  });

  it('半截密钥先落盘时，完成输入后的最新值最终生效', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    const input = keyInput();
    fireEvent.change(input, { target: { value: 'sk-part' } });
    fireEvent.blur(input);
    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.apiKey).toBe('sk-part');
    });

    fireEvent.change(input, { target: { value: 'sk-part-complete' } });
    fireEvent.blur(input);
    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored.apiKey).toBe('sk-part-complete');
    });
  });

  it('清除密钥写入失败后重试会真正落盘为空，而不是走空文本校验', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    mock.local.set.mockRejectedValueOnce(new Error('storage denied'));
    fireEvent.click(screen.getByText('清除 Jev API key'));

    const status = await screen.findByTestId('jev-settings-save-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('storage denied');

    fireEvent.click(screen.getByTestId('jev-settings-save-status-retry'));

    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored).toEqual({ enabled: false, apiKey: '' });
    });
  });

  it('启用开关写入失败后重试成功，并保留同一次写入的密钥', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    mock.local.set.mockRejectedValueOnce(new Error('storage quota sk-existing'));
    fireEvent.click(screen.getByRole('switch', { name: '启用 Jev' }));

    const status = await screen.findByTestId('jev-settings-save-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('sk-existing');
    expect(status.textContent).not.toContain('quota');

    // 失败时存储仍是上次有效值
    expect((await ConfigStore.getInstance().get<JevSettings>('jevSettings')).enabled).toBe(false);

    fireEvent.click(screen.getByTestId('jev-settings-save-status-retry'));

    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored).toEqual({ enabled: true, apiKey: 'sk-existing' });
    });
  });

  it('密钥写入失败后启用成功时，后续完整写入包含未生效的密钥', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    const input = keyInput();
    mock.local.set.mockRejectedValueOnce(new Error('first write failed'));
    fireEvent.change(input, { target: { value: 'sk-next' } });
    fireEvent.blur(input);
    await screen.findByTestId('jev-settings-save-status');

    // 第二次写入携带完整快照：失败过的密钥随这次成功一起落盘
    fireEvent.click(screen.getByRole('switch', { name: '启用 Jev' }));

    await waitFor(async () => {
      const stored = await ConfigStore.getInstance().get<JevSettings>('jevSettings');
      expect(stored).toEqual({ enabled: true, apiKey: 'sk-next' });
    });
  });

  it('放弃未保存改动后回到存储中的上次有效值', async () => {
    render(<JevSettingsSection />);
    await waitForKey('sk-existing');

    mock.local.set.mockRejectedValueOnce(new Error('storage denied'));
    fireEvent.click(screen.getByRole('switch', { name: '启用 Jev' }));
    await screen.findByTestId('jev-settings-save-status');

    fireEvent.click(screen.getByTestId('jev-settings-save-status-discard'));

    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '启用 Jev' })).toHaveAttribute(
        'aria-checked',
        'false',
      ),
    );
    expect(screen.queryByTestId('jev-settings-save-status')).toBeNull();
  });
});

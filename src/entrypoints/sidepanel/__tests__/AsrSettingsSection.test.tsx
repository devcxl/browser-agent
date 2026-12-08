import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AsrSettings } from '@/shared/types/asr';
import type { BrowserSpeechAdapter } from '@/asr/adapters/browser-native';

const hoisted = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  checkAvailability: vi.fn(),
  installLanguagePack: vi.fn(),
}));

vi.mock('@/shared/storage', () => ({
  ConfigStore: {
    getInstance: vi.fn(() => ({
      get: hoisted.get,
      set: hoisted.set,
    })),
  },
}));

import { AsrSettingsSection } from '../components/settings/AsrSettingsSection';

function settings(overrides: Partial<AsrSettings> = {}): AsrSettings {
  return {
    defaultEngine: 'browser',
    providers: [],
    ...overrides,
  };
}

function fakeAdapter(overrides: Partial<BrowserSpeechAdapter> = {}) {
  return {
    supported: true,
    checkAvailability: hoisted.checkAvailability,
    installLanguagePack: hoisted.installLanguagePack,
    ...overrides,
  } as unknown as BrowserSpeechAdapter;
}

function renderSection(adapter = fakeAdapter()) {
  return render(<AsrSettingsSection browserAdapter={adapter} />);
}

describe('AsrSettingsSection', () => {
  beforeEach(() => {
    hoisted.get.mockReset();
    hoisted.set.mockReset();
    hoisted.checkAvailability.mockReset();
    hoisted.installLanguagePack.mockReset();
    hoisted.get.mockResolvedValue(settings());
    hoisted.set.mockResolvedValue(undefined);
    hoisted.checkAvailability.mockResolvedValue('available');
    hoisted.installLanguagePack.mockResolvedValue({ success: true });
  });

  it('读取设置并展示浏览器本机可用状态', async () => {
    renderSection();
    await waitFor(() =>
      expect(screen.getByTestId('asr-browser-status').textContent).toContain('本机语言包就绪'),
    );
    expect((screen.getByTestId('asr-engine') as HTMLSelectElement).value).toBe('browser');
    expect(hoisted.checkAvailability).toHaveBeenCalled();
  });

  it('语言包可安装时调用安装并重新检测', async () => {
    hoisted.checkAvailability
      .mockResolvedValueOnce('downloadable')
      .mockResolvedValueOnce('available');
    renderSection();

    await userEvent.click(await screen.findByTestId('asr-install-language'));
    expect(hoisted.installLanguagePack).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.getByTestId('asr-browser-status').textContent).toContain('本机语言包就绪'),
    );
  });

  it('安装失败显示映射后的错误文案', async () => {
    hoisted.checkAvailability.mockResolvedValue('downloadable');
    hoisted.installLanguagePack.mockResolvedValue({
      success: false,
      error: { code: 'not-allowed' },
    });
    renderSection();

    await userEvent.click(await screen.findByTestId('asr-install-language'));
    await waitFor(() =>
      expect(screen.getByTestId('asr-error').textContent).toContain('麦克风权限被拒绝'),
    );
  });

  it('切换默认识别器与在线同意会持久化', async () => {
    hoisted.get.mockResolvedValue(
      settings({
        providers: [{ id: 'p1', name: 'P1', kind: 'file', type: 'deepseek', apiKey: 'k' }],
      }),
    );
    renderSection();

    await userEvent.selectOptions(await screen.findByTestId('asr-engine'), 'provider');
    expect(hoisted.set).toHaveBeenCalledWith(
      'asrSettings',
      expect.objectContaining({ defaultEngine: 'provider' }),
    );

    await userEvent.click(screen.getByTestId('asr-online-consent'));
    expect(hoisted.set).toHaveBeenLastCalledWith(
      'asrSettings',
      expect.objectContaining({ browserOnlineConsent: true }),
    );
  });

  it('新增 Provider 缺字段时提示，补齐后保存', async () => {
    renderSection();
    await userEvent.click(await screen.findByTestId('asr-add-provider'));
    await userEvent.type(screen.getByTestId('asr-draft-name'), 'Local Whisper');
    await userEvent.click(screen.getByTestId('asr-draft-save'));
    expect(screen.getByTestId('asr-draft-issues').textContent).toContain('endpoint');

    await userEvent.type(screen.getByTestId('asr-draft-endpoint'), 'http://localhost:8000/v1');
    await userEvent.type(screen.getByTestId('asr-draft-model'), 'whisper-1');
    await userEvent.click(screen.getByTestId('asr-draft-save'));

    await waitFor(() =>
      expect(hoisted.set).toHaveBeenCalledWith(
        'asrSettings',
        expect.objectContaining({
          providers: [
            expect.objectContaining({
              name: 'Local Whisper',
              type: 'openai-compatible',
              kind: 'file',
              endpoint: 'http://localhost:8000/v1',
              model: 'whisper-1',
            }),
          ],
        }),
      ),
    );
  });

  it('编辑 Provider 时密钥不回显，留空保留原密钥', async () => {
    hoisted.get.mockResolvedValue(
      settings({
        providers: [
          {
            id: 'p1',
            name: 'DeepSeek',
            kind: 'file',
            type: 'deepseek',
            apiKey: 'sk-secret',
          },
        ],
        providerId: 'p1',
      }),
    );
    renderSection();

    await userEvent.click(await screen.findByTestId('asr-edit-p1'));
    const keyInput = screen.getByTestId('asr-draft-key') as HTMLInputElement;
    expect(keyInput.value).toBe('');
    expect(keyInput.type).toBe('password');
    await userEvent.click(screen.getByTestId('asr-draft-save'));

    await waitFor(() => {
      const call = hoisted.set.mock.calls.at(-1)!;
      const saved = call[1] as AsrSettings;
      expect(saved.providers[0]?.apiKey).toBe('sk-secret');
    });
  });

  it('桥接类型要求 wss 地址并显示隐私提示', async () => {
    renderSection();
    await userEvent.click(await screen.findByTestId('asr-add-provider'));
    await userEvent.type(screen.getByTestId('asr-draft-name'), 'Doubao');
    await userEvent.selectOptions(screen.getByTestId('asr-draft-type'), 'doubao-realtime');
    expect(screen.getByTestId('asr-draft-bridge')).toBeTruthy();

    await userEvent.click(screen.getByTestId('asr-draft-save'));
    expect(screen.getByTestId('asr-draft-issues').textContent).toContain('桥接');

    await userEvent.type(screen.getByTestId('asr-draft-bridge'), 'wss://bridge.test/asr');
    await userEvent.click(screen.getByTestId('asr-draft-save'));
    await waitFor(() =>
      expect(hoisted.set).toHaveBeenCalledWith(
        'asrSettings',
        expect.objectContaining({
          providers: [expect.objectContaining({ type: 'doubao-realtime' })],
        }),
      ),
    );
  });

  it('检测 Provider 显示缺失字段或配置完整', async () => {
    hoisted.get.mockResolvedValue(
      settings({
        providers: [{ id: 'p1', name: 'DeepSeek', kind: 'file', type: 'deepseek' }],
      }),
    );
    renderSection();

    await userEvent.click(await screen.findByTestId('asr-test-p1'));
    expect(screen.getByTestId('asr-test-result-p1').textContent).toContain('API Key');
  });

  it('删除 Provider 后同步 providerId', async () => {
    hoisted.get.mockResolvedValue(
      settings({
        providers: [
          { id: 'p1', name: 'A', kind: 'file', type: 'deepseek', apiKey: 'a' },
          { id: 'p2', name: 'B', kind: 'file', type: 'deepseek', apiKey: 'b' },
        ],
        providerId: 'p1',
      }),
    );
    renderSection();

    await userEvent.click(await screen.findByTestId('asr-remove-p1'));
    await waitFor(() =>
      expect(hoisted.set).toHaveBeenCalledWith(
        'asrSettings',
        expect.objectContaining({
          providerId: 'p2',
          providers: [expect.objectContaining({ id: 'p2' })],
        }),
      ),
    );
  });
});

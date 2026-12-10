import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProviderQuickSetup } from '../components/ProviderQuickSetup';
import { mockBrowserStorage } from './test-utils';
import type { ProviderConfig } from '@/shared/types';

function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p1',
    name: 'DeepSeek',
    presetId: 'deepseek',
    sourceProviderId: 'deepseek',
    api: 'https://api.deepseek.com',
    apiKey: 'sk-stored',
    isLocal: false,
    models: {
      'deepseek-v4-flash': {
        id: 'deepseek-v4-flash',
        name: 'DeepSeek V4 Flash',
        limit: { context: 1_048_576, output: 131_072 },
        defaults: { maxOutputTokens: 8192 },
        tool_call: true,
        reasoning: true,
      },
    },
    defaultModelId: 'deepseek-v4-flash',
    ...overrides,
  };
}

beforeEach(() => {
  mockBrowserStorage();
  vi.clearAllMocks();
});

describe('ProviderQuickSetup', () => {
  it('默认展示热门供应商卡片', () => {
    render(<ProviderQuickSetup onSave={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByTestId('quick-setup')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-deepseek')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-qwen')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-zhipu')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-kimi')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-siliconflow')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-openrouter')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-ollama')).toBeTruthy();
  });

  it('选供应商 → 填 Key → 选模型 → 保存，自动带出端点与模型能力', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<ProviderQuickSetup onSave={onSave} onClose={vi.fn()} />);

    await user.click(screen.getByTestId('quick-preset-deepseek'));

    const save = screen.getByTestId('quick-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    await user.type(screen.getByTestId('quick-apikey'), 'sk-new');
    expect(save.disabled).toBe(false);

    await user.click(save);

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        presetId: 'deepseek',
        sourceProviderId: 'deepseek',
        api: 'https://api.deepseek.com',
        apiKey: 'sk-new',
        isLocal: false,
        defaultModelId: 'deepseek-v4-flash',
      }),
    );
    const saved = onSave.mock.calls[0]![0] as ProviderConfig;
    expect(Object.keys(saved.models ?? {})).toEqual(
      expect.arrayContaining(['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-flash']),
    );
    expect(saved.models?.['deepseek-v4-flash']?.limit?.context).toBe(1_048_576);
  });

  it('刷新模型会合并且不要求用户编辑参数', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const fetchModelIds = vi.fn().mockResolvedValue(['deepseek-v4-flash', 'deepseek-next']);
    render(<ProviderQuickSetup onSave={onSave} onClose={vi.fn()} fetchModelIds={fetchModelIds} />);

    await user.click(screen.getByTestId('quick-preset-deepseek'));
    await user.type(screen.getByTestId('quick-apikey'), 'sk-new');
    await user.click(screen.getByTestId('quick-refresh'));

    await waitFor(() => expect(screen.getByText('已获取 2 个模型')).toBeTruthy());
    expect(fetchModelIds).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'sk-new', api: 'https://api.deepseek.com' }),
    );

    await user.click(screen.getByTestId('quick-save'));
    const saved = onSave.mock.calls[0]![0] as ProviderConfig;
    expect(saved.models?.['deepseek-next']).toMatchObject({
      id: 'deepseek-next',
      name: 'deepseek-next',
      tool_call: true,
    });
  });

  it('刷新失败展示错误但保留内置模型', async () => {
    const user = userEvent.setup();
    const fetchModelIds = vi.fn().mockRejectedValue(new Error('HTTP 401'));
    render(<ProviderQuickSetup onSave={vi.fn()} onClose={vi.fn()} fetchModelIds={fetchModelIds} />);

    await user.click(screen.getByTestId('quick-preset-deepseek'));
    await user.click(screen.getByTestId('quick-refresh'));

    await waitFor(() => expect(screen.getByText('刷新失败：HTTP 401')).toBeTruthy());
    expect((screen.getByTestId('quick-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('编辑已有预设 Provider：不回显密钥，留空保留原 Key', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<ProviderQuickSetup provider={makeProvider()} onSave={onSave} onClose={vi.fn()} />);

    expect(screen.queryByTestId('quick-preset-deepseek')).toBeNull();
    expect((screen.getByTestId('quick-apikey') as HTMLInputElement).value).toBe('');
    expect((screen.getByTestId('quick-apikey') as HTMLInputElement).placeholder).toBe(
      '已保存密钥，留空保持不变',
    );

    await user.click(screen.getByTestId('quick-save'));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1', apiKey: 'sk-stored' }));
  });

  it('Ollama 本地预设自动检测模型且无需 Key', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const fetchModelIds = vi.fn().mockResolvedValue(['qwen3:8b']);
    render(<ProviderQuickSetup onSave={onSave} onClose={vi.fn()} fetchModelIds={fetchModelIds} />);

    await user.click(screen.getByTestId('quick-preset-ollama'));

    await waitFor(() => expect(fetchModelIds).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('quick-save')).toHaveProperty('disabled', false));

    await user.click(screen.getByTestId('quick-save'));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        presetId: 'ollama',
        api: 'http://localhost:11434/v1',
        apiKey: '',
        isLocal: true,
        defaultModelId: 'qwen3:8b',
      }),
    );
  });

  it('高级配置打开完整向导并可返回，已输入 Key 不丢失', async () => {
    const user = userEvent.setup();
    render(<ProviderQuickSetup onSave={vi.fn()} onClose={vi.fn()} />);

    await user.click(screen.getByTestId('quick-preset-deepseek'));
    await user.type(screen.getByTestId('quick-apikey'), 'sk-typed');
    await user.click(screen.getByTestId('quick-advanced'));
    expect((screen.getByTestId('provider-apikey-input') as HTMLInputElement).value).toBe(
      'sk-typed',
    );

    expect(screen.getByTestId('provider-name-input')).toBeTruthy();
    // 高级向导保留已选预设的端点，返回后回到快速配置
    expect((screen.getByTestId('provider-api-input') as HTMLInputElement).value).toBe(
      'https://api.deepseek.com',
    );
    await user.click(screen.getByRole('button', { name: /返回/ }));
    expect(screen.getByTestId('quick-apikey')).toBeTruthy();
  });
});

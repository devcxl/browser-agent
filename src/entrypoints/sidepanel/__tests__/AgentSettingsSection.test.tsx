import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentSettingsSection } from '../components/settings/AgentSettingsSection';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
} from '../components/settings/manual-save';
import { mockBrowserStorage } from './test-utils';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import type { AgentSettings } from '../types';

const AGENT_SETTINGS: AgentSettings = {
  maxToolRounds: 99,
  contextWindowTokens: 128000,
  systemPrompt: 'custom prompt',
};

beforeEach(() => {
  mockBrowserStorage();
});

function renderSection(overrides: Partial<React.ComponentProps<typeof AgentSettingsSection>> = {}) {
  const registry = createSettingsSaveRegistry();
  render(
    <SettingsSaveProvider registry={registry}>
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={vi.fn()}
        readOnlyMode={false}
        onSaveReadOnlyMode={vi.fn()}
        {...overrides}
      />
      <SettingsSaveIndicator registry={registry} />
    </SettingsSaveProvider>,
  );
  return registry;
}

describe('AgentSettingsSection 手动保存', () => {
  it('默认只读卡片说明保存后从下一次运行生效', () => {
    renderSection();

    const card = screen.getByTestId('read-only-mode-card');
    expect(card.textContent).toContain('默认只读');
    expect(screen.getByTestId('read-only-mode-scope').textContent).toContain('下一次运行生效');
    expect(screen.getByTestId('read-only-mode-scope').textContent).toContain('不改正在执行的任务');
  });

  it('只读开关只改草稿，点击 header 保存才回调', async () => {
    const onSaveReadOnlyMode = vi.fn().mockResolvedValue(undefined);
    renderSection({ onSaveReadOnlyMode });

    const toggle = screen.getByTestId('read-only-mode-switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('settings-save-button')).toBeDisabled();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(onSaveReadOnlyMode).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-save-unsaved').textContent).toContain('有未保存的改动');

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() => expect(onSaveReadOnlyMode).toHaveBeenCalledWith(true));
  });

  it('YOLO 模式默认关闭，开启后需手动保存并回传 yoloMode=true', async () => {
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    renderSection({ onSaveAgentSettings });

    const toggle = screen.getByTestId('yolo-mode-switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('yolo-mode-card').textContent).toContain('高风险');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(onSaveAgentSettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(onSaveAgentSettings).toHaveBeenCalledWith(expect.objectContaining({ yoloMode: true })),
    );
  });

  it('系统提示词输入不自动保存，点击 header 保存后才提交', async () => {
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    renderSection({ onSaveAgentSettings });

    const input = screen.getByTestId('agent-system-prompt-input');
    fireEvent.change(input, { target: { value: '新的提示词' } });
    fireEvent.blur(input);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(onSaveAgentSettings).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-save-unsaved').textContent).toContain('有未保存的改动');

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(onSaveAgentSettings).toHaveBeenCalledWith(
        expect.objectContaining({ systemPrompt: '新的提示词' }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );
  });

  it('保存失败保留输入，可重试或放弃', async () => {
    const onSaveAgentSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error('storage failed sk-live-secret'))
      .mockResolvedValueOnce(undefined);
    renderSection({ onSaveAgentSettings });

    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '未保存的提示词' } });
    fireEvent.click(screen.getByTestId('settings-save-button'));

    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
    const status = screen.getByTestId('settings-save-indicator');
    expect(status.getAttribute('role')).toBe('alert');
    expect(input.value).toBe('未保存的提示词');
    expect(status.textContent).not.toContain('sk-live-secret');
    expect(status.textContent).not.toContain('storage failed');

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() => expect(onSaveAgentSettings).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存'),
    );
  });

  it('放弃未保存输入后恢复上次有效值', async () => {
    const onSaveAgentSettings = vi.fn().mockRejectedValue(new Error('nope'));
    renderSection({ onSaveAgentSettings });

    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '坏掉的提示词' } });
    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );

    fireEvent.click(screen.getByTestId('settings-discard-button'));
    expect(input.value).toBe(AGENT_SETTINGS.systemPrompt);
    expect(screen.queryByTestId('settings-save-indicator')).toBeNull();
  });

  it('恢复默认只更新草稿，需点击 header 保存才写入', async () => {
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    renderSection({ onSaveAgentSettings });

    fireEvent.click(screen.getByTestId('agent-system-prompt-reset'));
    expect((screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement).value).toBe(
      DEFAULT_SYSTEM_PROMPT,
    );
    expect(onSaveAgentSettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(() =>
      expect(onSaveAgentSettings).toHaveBeenCalledWith(
        expect.objectContaining({ systemPrompt: DEFAULT_SYSTEM_PROMPT }),
      ),
    );
  });

  it('统一保存同时提交只读开关与提示词；失败状态不被另一项成功掩盖', async () => {
    const onSaveReadOnlyMode = vi.fn().mockRejectedValue(new Error('readonly failed'));
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    renderSection({ onSaveReadOnlyMode, onSaveAgentSettings });

    fireEvent.click(screen.getByTestId('read-only-mode-switch'));
    const input = screen.getByTestId('agent-system-prompt-input');
    fireEvent.change(input, { target: { value: '新的提示词' } });
    fireEvent.click(screen.getByTestId('settings-save-button'));

    await waitFor(() => expect(onSaveReadOnlyMode).toHaveBeenCalledWith(true));
    await waitFor(() => expect(onSaveAgentSettings).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
  });
});

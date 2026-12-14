import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentSettingsSection } from '../components/settings/AgentSettingsSection';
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

describe('AgentSettingsSection 只读模式', () => {
  it('显示当前状态并在点击时回调', async () => {
    const onSaveReadOnlyMode = vi.fn().mockResolvedValue(undefined);
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={vi.fn()}
        readOnlyMode={false}
        onSaveReadOnlyMode={onSaveReadOnlyMode}
      />,
    );

    const toggle = screen.getByTestId('read-only-mode-switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(onSaveReadOnlyMode).toHaveBeenCalledWith(true));
  });

  it('已开启时 aria-checked 为 true', () => {
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={vi.fn()}
        readOnlyMode
        onSaveReadOnlyMode={vi.fn()}
      />,
    );

    expect(screen.getByTestId('read-only-mode-switch').getAttribute('aria-checked')).toBe('true');
  });
});

describe('AgentSettingsSection 系统提示词自动保存', () => {
  it('失焦后保存，不再需要统一保存按钮', async () => {
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={onSaveAgentSettings}
        readOnlyMode={false}
        onSaveReadOnlyMode={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('agent-system-prompt-save')).toBeNull();

    const input = screen.getByTestId('agent-system-prompt-input');
    fireEvent.change(input, { target: { value: '新的提示词' } });
    fireEvent.blur(input);

    await waitFor(() =>
      expect(onSaveAgentSettings).toHaveBeenCalledWith(
        expect.objectContaining({ systemPrompt: '新的提示词' }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('agent-settings-save-status').textContent).toContain('已保存'),
    );
  });

  it('输入法组字期间不保存', async () => {
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={onSaveAgentSettings}
        readOnlyMode={false}
        onSaveReadOnlyMode={vi.fn()}
      />,
    );

    const input = screen.getByTestId('agent-system-prompt-input');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'nihao' } });
    fireEvent.blur(input);

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(onSaveAgentSettings).not.toHaveBeenCalled();
  });

  it('保存失败保留输入，可重试或放弃', async () => {
    const onSaveAgentSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error('storage failed sk-live-secret'))
      .mockResolvedValueOnce(undefined);
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={onSaveAgentSettings}
        readOnlyMode={false}
        onSaveReadOnlyMode={vi.fn()}
      />,
    );

    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '未保存的提示词' } });
    fireEvent.blur(input);

    const status = await screen.findByTestId('agent-settings-save-status');
    expect(status.getAttribute('role')).toBe('alert');
    // 失败后草稿仍在，且错误信息不包含底层存储报文
    expect(input.value).toBe('未保存的提示词');
    expect(status.textContent).not.toContain('sk-live-secret');
    expect(status.textContent).not.toContain('storage failed');

    fireEvent.click(screen.getByTestId('agent-settings-save-status-retry'));
    await waitFor(() => expect(onSaveAgentSettings).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('agent-settings-save-status').textContent).toContain('已保存'),
    );
  });

  it('放弃未保存输入后恢复上次有效值', async () => {
    const onSaveAgentSettings = vi.fn().mockRejectedValue(new Error('nope'));
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={onSaveAgentSettings}
        readOnlyMode={false}
        onSaveReadOnlyMode={vi.fn()}
      />,
    );

    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '坏掉的提示词' } });
    fireEvent.blur(input);
    await screen.findByTestId('agent-settings-save-status');

    fireEvent.click(screen.getByTestId('agent-settings-save-status-discard'));
    expect(input.value).toBe(AGENT_SETTINGS.systemPrompt);
    expect(screen.queryByTestId('agent-settings-save-status')).toBeNull();
  });

  it('恢复默认立即保存默认提示词', async () => {
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={onSaveAgentSettings}
        readOnlyMode={false}
        onSaveReadOnlyMode={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('agent-system-prompt-reset'));

    await waitFor(() =>
      expect(onSaveAgentSettings).toHaveBeenCalledWith(
        expect.objectContaining({ systemPrompt: DEFAULT_SYSTEM_PROMPT }),
      ),
    );
  });

  it('只读开关失败不会因为提示词保存成功而被掩盖', async () => {
    const onSaveReadOnlyMode = vi.fn().mockRejectedValue(new Error('readonly failed'));
    const onSaveAgentSettings = vi.fn().mockResolvedValue(undefined);
    render(
      <AgentSettingsSection
        resetToken={1}
        agentSettings={AGENT_SETTINGS}
        onSaveAgentSettings={onSaveAgentSettings}
        readOnlyMode={false}
        onSaveReadOnlyMode={onSaveReadOnlyMode}
      />,
    );

    fireEvent.click(screen.getByTestId('read-only-mode-switch'));
    const status = await screen.findByTestId('agent-settings-save-status');
    expect(status.getAttribute('role')).toBe('alert');

    const input = screen.getByTestId('agent-system-prompt-input');
    fireEvent.change(input, { target: { value: '新的提示词' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSaveAgentSettings).toHaveBeenCalled());

    // 另一字段成功也必须保留未处理失败的可见性
    const after = screen.getByTestId('agent-settings-save-status');
    expect(after.getAttribute('role')).toBe('alert');
    expect(after.textContent).toContain('保存失败');
  });
});

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentSettingsSection } from '../components/settings/AgentSettingsSection';
import { mockBrowserStorage } from './test-utils';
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
  it('显示当前状态并在点击时回调', () => {
    const onSaveReadOnlyMode = vi.fn();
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
    expect(onSaveReadOnlyMode).toHaveBeenCalledWith(true);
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

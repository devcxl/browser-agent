import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const hoisted = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  toggleMute: vi.fn(),
  interrupt: vi.fn(),
  speakLast: vi.fn(),
  state: 'idle',
  ttsAvailable: true,
  interim: '',
  muted: false,
  errorCode: null as string | null,
}));

vi.mock('@/voice/useVoiceMode', () => ({
  useVoiceMode: () => hoisted,
}));

import { VoiceModePanel } from '../components/VoiceModePanel';

function renderPanel(overrides: Partial<React.ComponentProps<typeof VoiceModePanel>> = {}) {
  return render(
    <VoiceModePanel
      open
      onClose={vi.fn()}
      onTranscript={vi.fn()}
      assistantText="回复"
      agentStatus="idle"
      {...overrides}
    />,
  );
}

describe('VoiceModePanel', () => {
  beforeEach(() => {
    hoisted.start.mockReset();
    hoisted.stop.mockReset();
    hoisted.toggleMute.mockReset();
    hoisted.interrupt.mockReset();
    hoisted.speakLast.mockReset();
    hoisted.state = 'idle';
    hoisted.interim = '';
    hoisted.muted = false;
    hoisted.errorCode = null;
  });

  it('关闭时不渲染', () => {
    const { container } = renderPanel({ open: false });
    expect(container.firstChild).toBeNull();
  });

  it('空闲时显示开始按钮并启动监听', async () => {
    renderPanel();
    expect(screen.getByTestId('voice-mode-state').textContent).toContain('空闲');
    await userEvent.click(screen.getByTestId('voice-mode-start'));
    expect(hoisted.start).toHaveBeenCalledOnce();
  });

  it('监听中显示中间转写与停止/静音按钮', async () => {
    hoisted.state = 'listening';
    hoisted.interim = '你好';
    renderPanel();
    expect(screen.getByTestId('voice-mode-interim').textContent).toBe('你好');
    await userEvent.click(screen.getByTestId('voice-mode-stop'));
    await userEvent.click(screen.getByTestId('voice-mode-mute'));
    expect(hoisted.stop).toHaveBeenCalledOnce();
    expect(hoisted.toggleMute).toHaveBeenCalledOnce();
  });

  it('朗读中提供打断按钮', async () => {
    hoisted.state = 'speaking';
    renderPanel();
    await userEvent.click(screen.getByTestId('voice-mode-interrupt'));
    expect(hoisted.interrupt).toHaveBeenCalledOnce();
  });

  it('错误码映射为本地化文案', () => {
    hoisted.state = 'error';
    hoisted.errorCode = 'not-allowed';
    renderPanel();
    expect(screen.getByTestId('voice-mode-error').textContent).toContain('麦克风权限被拒绝');
  });

  it('手动朗读最近回复', async () => {
    hoisted.state = 'listening';
    renderPanel();
    await userEvent.click(screen.getByTestId('voice-mode-speak-manual'));
    expect(hoisted.speakLast).toHaveBeenCalledOnce();
  });

  it('关闭按钮触发 onClose', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    await userEvent.click(screen.getByTestId('voice-mode-close'));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

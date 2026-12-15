import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
  createSettingsSaveRegistry,
  SettingsItemSaveActions,
  SettingsSaveIndicator,
  SettingsSaveProvider,
  SettingsSaveStatus,
  useManualSetting,
} from '../components/settings/manual-save';

function Probe({
  commit,
  initial = 'saved',
}: {
  commit: (value: string) => Promise<void>;
  initial?: string;
}) {
  const field = useManualSetting<string>({ value: initial, commit });
  return (
    <div>
      <input
        data-testid="text"
        value={field.value}
        onChange={(event) => field.setValue(event.target.value)}
      />
      <span data-testid="dirty">{String(field.dirty)}</span>
      <SettingsItemSaveActions controller={field} testId="probe" />
    </div>
  );
}

describe('useManualSetting', () => {
  it('编辑只改草稿，不自动写入；点击保存后才提交', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<Probe commit={commit} />);

    fireEvent.change(screen.getByTestId('text'), { target: { value: 'changed' } });
    expect(screen.getByTestId('dirty').textContent).toBe('true');
    expect(commit).not.toHaveBeenCalled();
    expect(screen.getByTestId('probe-unsaved')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByTestId('probe-save'));
    });

    expect(commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith('changed');
    expect(screen.getByTestId('probe-status').textContent).toContain('已保存');
    expect(screen.getByTestId('dirty').textContent).toBe('false');
  });

  it('保存失败保留草稿，可重试或放弃且错误不泄露底层信息', async () => {
    const commit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('quota exceeded sk-secret-value'))
      .mockResolvedValueOnce(undefined);
    render(<Probe commit={commit} />);

    fireEvent.change(screen.getByTestId('text'), { target: { value: 'changed' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('probe-save'));
    });

    const status = screen.getByTestId('probe-status');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('sk-secret-value');
    expect((screen.getByTestId('text') as HTMLInputElement).value).toBe('changed');

    await act(async () => {
      fireEvent.click(screen.getByTestId('probe-status-retry'));
    });
    expect(commit).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('probe-status').textContent).toContain('已保存');
  });

  it('放弃未保存改动恢复上次保存值', async () => {
    const commit = vi.fn().mockRejectedValue(new Error('fail'));
    render(<Probe commit={commit} />);

    fireEvent.change(screen.getByTestId('text'), { target: { value: 'changed' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('probe-save'));
    });
    fireEvent.click(screen.getByTestId('probe-status-discard'));

    expect((screen.getByTestId('text') as HTMLInputElement).value).toBe('saved');
    expect(screen.getByTestId('dirty').textContent).toBe('false');
    expect(screen.queryByTestId('probe-status')).toBeNull();
  });

  it('未保存时阻止离开分类，保存后才允许离开', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    const registry = createSettingsSaveRegistry();
    render(
      <SettingsSaveProvider registry={registry}>
        <Probe commit={commit} />
      </SettingsSaveProvider>,
    );

    expect(await registry.flushAll()).toBe(true);
    fireEvent.change(screen.getByTestId('text'), { target: { value: 'changed' } });
    expect(await registry.flushAll()).toBe(false);
    expect(commit).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('probe-save'));
    });
    expect(await registry.flushAll()).toBe(true);
  });
});

describe('SettingsSaveStatus', () => {
  it('失败时展示重试与放弃入口', () => {
    const onRetry = vi.fn();
    const onDiscard = vi.fn();
    render(
      <SettingsSaveStatus
        state="error"
        error="保存失败"
        onRetry={onRetry}
        onDiscard={onDiscard}
        testId="status-probe"
      />,
    );

    expect(screen.getByTestId('status-probe')).toHaveAttribute('role', 'alert');
    fireEvent.click(screen.getByTestId('status-probe-retry'));
    fireEvent.click(screen.getByTestId('status-probe-discard'));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledOnce();
  });

  it('空闲时不渲染', () => {
    render(<SettingsSaveStatus state="idle" testId="status-probe" />);
    expect(screen.queryByTestId('status-probe')).toBeNull();
  });
});

describe('SettingsSaveIndicator', () => {
  function setupIndicator(initialState: 'idle' | 'saving' | 'saved' | 'error') {
    const registry = createSettingsSaveRegistry();
    let state = initialState;
    const retry = vi.fn(async () => {
      state = 'saved';
      registry.notify();
      return true;
    });
    registry.register({
      id: 'probe',
      flush: async () => true,
      getState: () => state,
      getError: () => (state === 'error' ? '保存失败' : null),
      retry,
    });
    render(<SettingsSaveIndicator registry={registry} />);
    return { registry, retry };
  }

  it('保存中与错误状态可见，失败提供重试', async () => {
    setupIndicator('error');
    const indicator = screen.getByTestId('settings-save-indicator');
    expect(indicator).toHaveAttribute('role', 'alert');
    expect(indicator.getAttribute('data-state')).toBe('error');
    expect(screen.queryByTestId('settings-save-indicator-discard')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-indicator-retry'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('data-state', 'saved');
  });
});

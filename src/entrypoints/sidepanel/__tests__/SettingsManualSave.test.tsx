import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
  SettingsSaveStatus,
  useManualSetting,
} from '../components/settings/manual-save';

function Probe({
  commit,
  initial = 'saved',
  name = 'field',
}: {
  commit: (value: string) => Promise<void>;
  initial?: string;
  name?: string;
}) {
  const field = useManualSetting<string>({ value: initial, commit });
  return (
    <div>
      <input
        data-testid={`${name}-text`}
        value={field.value}
        onChange={(event) => field.setValue(event.target.value)}
      />
      <span data-testid={`${name}-dirty`}>{String(field.dirty)}</span>
    </div>
  );
}

function renderProbe(commit: (value: string) => Promise<void>, initial?: string) {
  const registry = createSettingsSaveRegistry();
  render(
    <SettingsSaveProvider registry={registry}>
      <Probe commit={commit} initial={initial} />
      <SettingsSaveIndicator registry={registry} />
    </SettingsSaveProvider>,
  );
  return registry;
}

describe('useManualSetting', () => {
  it('编辑只改草稿，点击 header 保存按钮后才提交', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    renderProbe(commit);

    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'changed' } });
    expect(screen.getByTestId('field-dirty').textContent).toBe('true');
    expect(commit).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-save-unsaved').textContent).toContain('有未保存的改动');
    expect(screen.getByTestId('settings-save-button')).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });

    expect(commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith('changed');
    expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存');
    expect(screen.getByTestId('field-dirty').textContent).toBe('false');
    expect(screen.getByTestId('settings-save-button')).toBeDisabled();
  });

  it('保存失败保留草稿，可重试或放弃且错误不泄露底层信息', async () => {
    const commit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('quota exceeded sk-secret-value'))
      .mockResolvedValueOnce(undefined);
    renderProbe(commit);

    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'changed' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });

    const status = screen.getByTestId('settings-save-indicator');
    expect(status.getAttribute('role')).toBe('alert');
    expect(status.textContent).not.toContain('sk-secret-value');
    expect((screen.getByTestId('field-text') as HTMLInputElement).value).toBe('changed');

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });
    expect(commit).toHaveBeenCalledTimes(2);
    await screen.findByText('已保存');
  });

  it('放弃未保存改动恢复上次保存值', async () => {
    const commit = vi.fn().mockRejectedValue(new Error('fail'));
    renderProbe(commit);

    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'changed' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert'),
    );
    fireEvent.click(screen.getByTestId('settings-discard-button'));

    expect((screen.getByTestId('field-text') as HTMLInputElement).value).toBe('saved');
    expect(screen.getByTestId('field-dirty').textContent).toBe('false');
    expect(screen.queryByTestId('settings-save-indicator')).toBeNull();
  });

  it('未保存时阻止离开分类，保存后才允许离开', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    const registry = renderProbe(commit);

    expect(await registry.flushAll()).toBe(true);
    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'changed' } });
    expect(await registry.flushAll()).toBe(false);
    expect(commit).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });
    expect(await registry.flushAll()).toBe(true);
  });

  it('保存进行中继续编辑：成功响应不覆盖较新草稿并保留待保存状态', async () => {
    let resolveCommit!: () => void;
    const commit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCommit = resolve;
        }),
    );
    renderProbe(commit);

    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'first' } });
    fireEvent.click(screen.getByTestId('settings-save-button'));
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('data-state', 'saving');

    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'newer' } });
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('data-state', 'saving');

    await act(async () => {
      resolveCommit();
    });

    expect((screen.getByTestId('field-text') as HTMLInputElement).value).toBe('newer');
    expect(screen.getByTestId('field-dirty').textContent).toBe('true');
    expect(screen.getByTestId('settings-save-unsaved')).toBeTruthy();
    expect(screen.getByTestId('settings-save-button')).not.toBeDisabled();

    resolveCommit = () => {};
    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });
    expect(commit).toHaveBeenLastCalledWith('newer');
  });

  it('保存进行中继续编辑：失败响应保留较新草稿且可重试', async () => {
    let rejectCommit!: (error: Error) => void;
    const commit = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectCommit = reject;
          }),
      )
      .mockResolvedValueOnce(undefined);
    renderProbe(commit);

    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'first' } });
    fireEvent.click(screen.getByTestId('settings-save-button'));
    fireEvent.change(screen.getByTestId('field-text'), { target: { value: 'newer' } });

    await act(async () => {
      rejectCommit(new Error('disk full sk-secret'));
    });

    expect((screen.getByTestId('field-text') as HTMLInputElement).value).toBe('newer');
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('settings-save-indicator').textContent).not.toContain('sk-secret');

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });
    expect(commit).toHaveBeenLastCalledWith('newer');
    await waitFor(() =>
      expect(screen.getByTestId('settings-save-indicator')).toHaveTextContent('已保存'),
    );
  });

  it('统一保存按顺序提交同分类内全部未保存设置项', async () => {
    const order: string[] = [];
    const registry = createSettingsSaveRegistry();
    render(
      <SettingsSaveProvider registry={registry}>
        <Probe name="a" commit={async () => { order.push('a'); }} />
        <Probe name="b" commit={async () => { order.push('b'); }} />
        <SettingsSaveIndicator registry={registry} />
      </SettingsSaveProvider>,
    );

    fireEvent.change(screen.getByTestId('a-text'), { target: { value: 'a2' } });
    fireEvent.change(screen.getByTestId('b-text'), { target: { value: 'b2' } });
    expect(screen.getByTestId('settings-save-unsaved').textContent).toContain('有未保存的改动');

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
    });

    expect(order).toEqual(['a', 'b']);
    expect(screen.getByTestId('settings-save-indicator').textContent).toContain('已保存');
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
  it('header 保存按钮驱动统一保存，失败时提供放弃入口', async () => {
    const registry = createSettingsSaveRegistry();
    let state: 'idle' | 'saving' | 'saved' | 'error' = 'idle';
    let dirty = true;
    const save = vi.fn(async () => {
      state = 'saved';
      dirty = false;
      registry.notify();
      return true;
    });
    const discard = vi.fn(() => {
      state = 'idle';
      dirty = false;
      registry.notify();
    });
    registry.register({
      id: 'probe',
      flush: async () => true,
      getState: () => state,
      getError: () => (state === 'error' ? '保存失败' : null),
      save,
      discard,
      isDirty: () => dirty,
    });
    render(<SettingsSaveIndicator registry={registry} />);

    expect(screen.getByTestId('settings-save-unsaved')).toHaveTextContent('有未保存的改动');
    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-button'));
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledOnce();
    expect(screen.getByTestId('settings-save-indicator')).toHaveTextContent('已保存');

    // 错误状态展示并允许统一放弃
    dirty = true;
    state = 'error';
    await act(async () => {
      registry.notify();
      await Promise.resolve();
    });
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('role', 'alert');
    fireEvent.click(screen.getByTestId('settings-discard-button'));
    expect(discard).toHaveBeenCalledOnce();
  });
});

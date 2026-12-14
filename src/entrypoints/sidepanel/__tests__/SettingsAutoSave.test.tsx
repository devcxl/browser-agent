import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
  SettingsSaveStatus,
  useSettingSave,
  useAutoSaveText,
} from '../components/settings/auto-save';

/** 受控的 Promise，用于模拟写入乱序完成 */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function SaveProbe({ commits }: { commits: Array<() => Promise<void>> }) {
  const saver = useSettingSave();
  return (
    <div>
      <span data-testid="state">{saver.state}</span>
      <span data-testid="error">{saver.error ?? ''}</span>
      <button
        data-testid="save-0"
        onClick={() => {
          const commit = commits[0]!;
          void saver.save(commit);
        }}
      />
      <button
        data-testid="save-1"
        onClick={() => {
          const commit = commits[1]!;
          void saver.save(commit);
        }}
      />
      <button data-testid="retry" onClick={() => void saver.retry()} />
      <button data-testid="discard" onClick={() => saver.discard()} />
      <button data-testid="editing" onClick={() => saver.markEditing()} />
    </div>
  );
}

function TextProbe({
  onCommit,
  value = '',
  registry,
}: {
  onCommit: (value: string) => Promise<void>;
  value?: string;
  registry?: ReturnType<typeof createSettingsSaveRegistry>;
}) {
  const saver = useSettingSave();
  const field = useAutoSaveText({ value, commit: onCommit, debounceMs: 100, saver });
  return (
    <div>
      <textarea
        data-testid="text"
        value={field.value}
        onChange={field.inputProps.onChange}
        onBlur={field.inputProps.onBlur}
        onCompositionStart={field.inputProps.onCompositionStart}
        onCompositionEnd={field.inputProps.onCompositionEnd}
      />
      <span data-testid="text-state">{field.state}</span>
      <button
        data-testid="flush"
        onClick={() => {
          void field.flush();
        }}
      />
      <button
        data-testid="flush-now"
        onClick={() => {
          registry ? void registry.flushAll() : void field.flush();
        }}
      />
    </div>
  );
}

describe('useSettingSave', () => {
  it('写入成功后展示最新写入成功', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<SaveProbe commits={[commit, commit]} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('save-0'));
    });

    expect(commit).toHaveBeenCalledOnce();
    expect(screen.getByTestId('state').textContent).toBe('saved');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('响应乱序时旧写入完成不得覆盖新写入状态', async () => {
    const first = deferred();
    const second = deferred();
    render(<SaveProbe commits={[() => first.promise, () => second.promise]} />);

    fireEvent.click(screen.getByTestId('save-0'));
    fireEvent.click(screen.getByTestId('save-1'));

    // 先完成的是旧写入：不得把状态改成「已保存」，因为更新的写入仍在途
    await act(async () => {
      first.resolve();
      await first.promise;
      await Promise.resolve();
    });
    expect(screen.getByTestId('state').textContent).toBe('saving');

    await act(async () => {
      second.resolve();
      await second.promise;
      await Promise.resolve();
    });

    expect(screen.getByTestId('state').textContent).toBe('saved');
  });

  it('写入失败展示安全错误并允许重试', async () => {
    const commit = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('quota exceeded: sk-secret-value'))
      .mockResolvedValueOnce(undefined);
    render(<SaveProbe commits={[commit, commit]} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('save-0'));
    });

    expect(screen.getByTestId('state').textContent).toBe('error');
    // 不得把底层错误原文（可能含密钥）暴露到界面
    expect(screen.getByTestId('error').textContent).not.toContain('sk-secret-value');
    expect(screen.getByTestId('error').textContent).not.toContain('quota');

    await act(async () => {
      fireEvent.click(screen.getByTestId('retry'));
    });

    expect(commit).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('state').textContent).toBe('saved');
  });

  it('discard 清除错误且不会把失败值标记为已保存', async () => {
    const commit = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('fail'));
    render(<SaveProbe commits={[commit, commit]} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('save-0'));
    });
    expect(screen.getByTestId('state').textContent).toBe('error');

    fireEvent.click(screen.getByTestId('discard'));
    expect(screen.getByTestId('state').textContent).toBe('idle');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('编辑中的旧写入完成后不得把新草稿误报为已保存', async () => {
    const pending = deferred();
    render(<SaveProbe commits={[() => pending.promise, () => pending.promise]} />);

    fireEvent.click(screen.getByTestId('save-0'));
    expect(screen.getByTestId('state').textContent).toBe('saving');

    // 用户继续输入：旧写入仍在途，但不能在完成时显示「已保存」
    fireEvent.click(screen.getByTestId('editing'));
    expect(screen.getByTestId('state').textContent).toBe('idle');

    await act(async () => {
      pending.resolve();
      await pending.promise;
      await Promise.resolve();
    });
    expect(screen.getByTestId('state').textContent).toBe('idle');
  });

  it('discard 会取消尚未开始执行的排队写入', async () => {
    const first = deferred();
    const second = vi.fn().mockResolvedValue(undefined);
    render(<SaveProbe commits={[() => first.promise, second]} />);

    fireEvent.click(screen.getByTestId('save-0'));
    fireEvent.click(screen.getByTestId('save-1'));
    fireEvent.click(screen.getByTestId('discard'));

    await act(async () => {
      first.resolve();
      await first.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(second).not.toHaveBeenCalled();
    expect(screen.getByTestId('state').textContent).toBe('idle');
  });
});

describe('useAutoSaveText', () => {
  it('停止输入后才提交，而不是每次按键都写', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<TextProbe onCommit={commit} />);
    const input = screen.getByTestId('text');

    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.change(input, { target: { value: 'ab' } });
    expect(commit).not.toHaveBeenCalled();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    expect(commit).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledWith('ab');
  });

  it('失焦立即提交', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<TextProbe onCommit={commit} />);
    const input = screen.getByTestId('text');

    fireEvent.change(input, { target: { value: 'draft' } });
    fireEvent.blur(input);

    await act(async () => {
      await Promise.resolve();
    });

    expect(commit).toHaveBeenCalledWith('draft');
  });

  it('输入法组字期间不提交，组字结束后才提交', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<TextProbe onCommit={commit} />);
    const input = screen.getByTestId('text');

    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'ni' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(commit).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input, { target: { value: '你' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });

    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith('你');
  });

  it('flush 会先提交防抖中的草稿再等待写入完成', async () => {
    const pending = deferred();
    const commit = vi.fn().mockReturnValue(pending.promise);
    const registry = createSettingsSaveRegistry();
    render(
      <SettingsSaveProvider registry={registry}>
        <TextProbe onCommit={commit} registry={registry} />
      </SettingsSaveProvider>,
    );

    fireEvent.change(screen.getByTestId('text'), { target: { value: 'pending' } });

    let flushed: boolean | undefined;
    await act(async () => {
      const promise = registry.flushAll().then((ok) => {
        flushed = ok;
      });
      pending.resolve();
      await promise;
    });

    expect(commit).toHaveBeenCalledWith('pending');
    expect(flushed).toBe(true);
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
        testId="probe-status"
      />,
    );

    expect(screen.getByTestId('probe-status')).toHaveAttribute('role', 'alert');
    fireEvent.click(screen.getByTestId('probe-status-retry'));
    fireEvent.click(screen.getByTestId('probe-status-discard'));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledOnce();
  });

  it('空闲时不渲染', () => {
    render(<SettingsSaveStatus state="idle" testId="probe-status" />);
    expect(screen.queryByTestId('probe-status')).toBeNull();
  });
});

describe('SettingsSaveIndicator', () => {
  /** 注册一个可手动切换状态的假控制器，验证汇总提示与重试/放弃接线 */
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
    return {
      registry,
      retry,
      setState(next: typeof initialState) {
        state = next;
        registry.notify();
      },
    };
  }

  it('保存中与已保存以固定状态展示，空闲不占位', () => {
    setupIndicator('idle');
    expect(screen.queryByTestId('settings-save-indicator')).toBeNull();

    cleanup();
    setupIndicator('saving');
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('data-state', 'saving');
  });

  it('失败时提供重试，重试成功后更新为已保存', async () => {
    const probe = setupIndicator('error');
    const indicator = screen.getByTestId('settings-save-indicator');
    expect(indicator).toHaveAttribute('role', 'alert');
    expect(indicator.getAttribute('data-state')).toBe('error');

    // 头部只提供重试；放弃仍在具体设置项上完成
    expect(screen.queryByTestId('settings-save-indicator-discard')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByTestId('settings-save-indicator-retry'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(probe.retry).toHaveBeenCalledOnce();
    expect(screen.getByTestId('settings-save-indicator')).toHaveAttribute('data-state', 'saved');
  });
});

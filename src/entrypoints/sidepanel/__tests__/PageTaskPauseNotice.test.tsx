import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PageTaskPauseNotice } from '../components/PageTaskPauseNotice';
import type { PageTaskPauseInfo } from '@/shared/run-continuity';

const basePause: PageTaskPauseInfo = {
  reason: 'unexpected-navigation',
  canResume: true,
  pausedAt: 10,
  lastProgress: {
    completedToolCalls: 2,
    lastTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
    expectedUrl: 'https://shop-b.test/item',
    tabId: 7,
    windowId: 1,
  },
};

describe('PageTaskPauseNotice', () => {
  it('无暂停时不渲染', () => {
    const { container } = render(<PageTaskPauseNotice pause={null} onContinue={() => undefined} />);
    expect(container.firstChild).toBeNull();
  });

  it('展示暂停原因、最后进度与预期目标，可点击重新核验并继续', () => {
    const onContinue = vi.fn();
    render(<PageTaskPauseNotice pause={basePause} onContinue={onContinue} />);

    expect(screen.getByTestId('page-task-pause-reason').textContent).toContain('页面任务已暂停');
    expect(screen.getByTestId('page-task-pause-reason').textContent).toContain('改道');
    const progress = screen.getByTestId('page-task-pause-progress').textContent ?? '';
    expect(progress).toContain('2');
    expect(progress).toContain('tab_navigate');
    expect(screen.getByText(/https:\/\/shop-b\.test\/item/)).toBeDefined();

    fireEvent.click(screen.getByTestId('page-task-pause-continue'));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('不可继续时只展示提示，不提供继续按钮', () => {
    render(
      <PageTaskPauseNotice
        pause={{
          ...basePause,
          reason: 'result-unknown',
          canResume: false,
          lastProgress: { completedToolCalls: 0 },
        }}
        onContinue={() => undefined}
      />,
    );
    expect(screen.getByTestId('page-task-pause-reason').textContent).toContain('结果未知');
    expect(screen.queryByTestId('page-task-pause-continue')).toBeNull();
    expect(screen.getByTestId('page-task-pause-hint')).toBeDefined();
    // 未知原因回退到默认文案而不崩溃
    expect(screen.queryByText(/https:/)).toBeNull();
  });

  it('未知原因回退到进度不明文案，且忙时禁用继续按钮', () => {
    render(
      <PageTaskPauseNotice
        pause={{
          ...basePause,
          reason: 'unknown-reason' as PageTaskPauseInfo['reason'],
        }}
        busy
        onContinue={() => undefined}
      />,
    );
    expect(screen.getByTestId('page-task-pause-continue')).toBeDisabled();
    expect(screen.getByTestId('page-task-pause-reason').textContent).toContain('无法核实最后进度');
  });
});

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WorkspaceCard } from '../components/WorkspaceCard';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import { createI18nMock } from '@/test/i18n-mock';

const workspace: AgentWorkspaceRecord = {
  groupTitle: 'Agent · 整理标签',
  tabIds: [1, 2, 3],
  groupId: 12,
  createdAt: 100,
};

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

async function expand(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('workspace-toggle'));
}

describe('WorkspaceCard', () => {
  it('没有工作区或没有 agent 标签时不渲染', () => {
    const { container, rerender } = render(
      <WorkspaceCard workspace={null} onCloseTabs={vi.fn()} onCollapseGroup={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <WorkspaceCard
        workspace={{ ...workspace, tabIds: [] }}
        onCloseTabs={vi.fn()}
        onCollapseGroup={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('默认收成一行工作区摘要，不展示管理动作', () => {
    render(<WorkspaceCard workspace={workspace} onCloseTabs={vi.fn()} onCollapseGroup={vi.fn()} />);

    expect(screen.getByTestId('workspace-card')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-summary')).toHaveTextContent('工作区 · 3 个标签页');
    expect(screen.getByTestId('workspace-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('workspace-collapse')).toBeNull();
    expect(screen.queryByTestId('workspace-close-tabs')).toBeNull();
    expect(screen.queryByTestId('workspace-group')).toBeNull();
  });

  it('展开后展示本运行 agent 标签数量、分组标题与管理动作', async () => {
    const user = userEvent.setup();
    render(<WorkspaceCard workspace={workspace} onCloseTabs={vi.fn()} onCollapseGroup={vi.fn()} />);

    await expand(user);

    expect(screen.getByTestId('workspace-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('workspace-count')).toHaveTextContent('3 个标签');
    expect(screen.getByTestId('workspace-group')).toHaveTextContent('Agent · 整理标签');
    expect(screen.getByTestId('workspace-collapse')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-close-tabs')).toBeInTheDocument();
  });

  it('分组不可用时显示未分组，并禁用收起按钮', async () => {
    const user = userEvent.setup();
    render(
      <WorkspaceCard
        workspace={{ ...workspace, groupId: undefined }}
        onCloseTabs={vi.fn()}
        onCollapseGroup={vi.fn()}
      />,
    );

    await expand(user);

    expect(screen.getByTestId('workspace-group')).toHaveTextContent('未分组');
    expect(screen.getByTestId('workspace-collapse')).toBeDisabled();
  });

  it('收起分组直接触发回调，不进入关闭确认', async () => {
    const user = userEvent.setup();
    const onCollapseGroup = vi.fn();
    const onCloseTabs = vi.fn();
    render(
      <WorkspaceCard
        workspace={workspace}
        onCloseTabs={onCloseTabs}
        onCollapseGroup={onCollapseGroup}
      />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-collapse'));

    expect(onCollapseGroup).toHaveBeenCalledTimes(1);
    expect(onCloseTabs).not.toHaveBeenCalled();
  });

  it('关闭 agent 标签需要二次确认：首次点击不执行', async () => {
    const user = userEvent.setup();
    const onCloseTabs = vi.fn();
    render(
      <WorkspaceCard workspace={workspace} onCloseTabs={onCloseTabs} onCollapseGroup={vi.fn()} />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-close-tabs'));

    expect(onCloseTabs).not.toHaveBeenCalled();
    expect(screen.getByTestId('workspace-close-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-close-confirm')).toHaveTextContent('3');
    expect(screen.getByTestId('workspace-close-confirm')).toHaveTextContent(
      '你已有的标签不会受影响',
    );
  });

  it('确认后执行关闭；取消时保持标签', async () => {
    const user = userEvent.setup();
    const onCloseTabs = vi.fn().mockResolvedValue(undefined);
    render(
      <WorkspaceCard workspace={workspace} onCloseTabs={onCloseTabs} onCollapseGroup={vi.fn()} />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-close-tabs'));
    await user.click(screen.getByTestId('workspace-close-cancel'));
    expect(onCloseTabs).not.toHaveBeenCalled();
    expect(screen.queryByTestId('workspace-close-confirm')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('workspace-close-tabs'));
    await user.click(screen.getByTestId('workspace-close-confirm-button'));
    expect(onCloseTabs).toHaveBeenCalledTimes(1);
  });

  it('关闭操作完成后退出确认态', async () => {
    const user = userEvent.setup();
    let resolveClose: () => void = () => {};
    const onCloseTabs = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveClose = () => resolve(true);
        }),
    );
    render(
      <WorkspaceCard workspace={workspace} onCloseTabs={onCloseTabs} onCollapseGroup={vi.fn()} />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-close-tabs'));
    await user.click(screen.getByTestId('workspace-close-confirm-button'));

    // 等待期间按钮禁用，防止重复提交
    expect(screen.getByTestId('workspace-close-confirm-button')).toBeDisabled();

    resolveClose();
    await waitFor(() => {
      expect(screen.queryByTestId('workspace-close-confirm')).not.toBeInTheDocument();
    });
  });

  it('清理失败时显示错误并保留确认态，避免静默空转', async () => {
    const user = userEvent.setup();
    const onCloseTabs = vi.fn().mockResolvedValue(false);
    render(
      <WorkspaceCard workspace={workspace} onCloseTabs={onCloseTabs} onCollapseGroup={vi.fn()} />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-close-tabs'));
    await user.click(screen.getByTestId('workspace-close-confirm-button'));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-error')).toHaveTextContent('清理失败');
    });
    expect(screen.getByTestId('workspace-close-confirm')).toBeInTheDocument();
  });

  it('回调抛错时转为可感知错误而不是未处理 rejection', async () => {
    const user = userEvent.setup();
    const onCollapseGroup = vi.fn().mockRejectedValue(new Error('boom'));
    render(
      <WorkspaceCard
        workspace={workspace}
        onCloseTabs={vi.fn()}
        onCollapseGroup={onCollapseGroup}
      />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-collapse'));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-error')).toHaveTextContent('清理失败');
    });
  });

  it('工作区记录变化时复位未完成的确认态', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <WorkspaceCard workspace={workspace} onCloseTabs={vi.fn()} onCollapseGroup={vi.fn()} />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-close-tabs'));
    expect(screen.getByTestId('workspace-close-confirm')).toBeInTheDocument();

    rerender(
      <WorkspaceCard
        workspace={{ ...workspace, createdAt: 200 }}
        onCloseTabs={vi.fn()}
        onCollapseGroup={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('workspace-close-confirm')).not.toBeInTheDocument();
  });

  it('切换会话时清除确认意图并恢复为一行摘要', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <WorkspaceCard
        workspace={workspace}
        conversationId="conv-a"
        onCloseTabs={vi.fn()}
        onCollapseGroup={vi.fn()}
      />,
    );

    await expand(user);
    await user.click(screen.getByTestId('workspace-close-tabs'));
    expect(screen.getByTestId('workspace-close-confirm')).toBeInTheDocument();

    rerender(
      <WorkspaceCard
        workspace={workspace}
        conversationId="conv-b"
        onCloseTabs={vi.fn()}
        onCollapseGroup={vi.fn()}
      />,
    );

    expect(screen.getByTestId('workspace-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('workspace-close-confirm')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workspace-close-tabs')).toBeNull();

    await expand(user);
    expect(screen.queryByTestId('workspace-close-confirm')).not.toBeInTheDocument();
    expect(screen.getByTestId('workspace-close-tabs')).toBeInTheDocument();
  });
});

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TabClassificationCard } from '../components/TabClassificationCard';
import { mockBrowserStorage } from './test-utils';
import type {
  TabClassificationPlan,
  TabClassificationPreview,
} from '@/shared/types/tab-classification';

beforeEach(() => {
  mockBrowserStorage();
});

function makePlan(overrides: Partial<TabClassificationPlan> = {}): TabClassificationPlan {
  return {
    windowId: 7,
    categories: ['工作', '学习'],
    groups: [
      {
        category: '工作',
        color: 'blue',
        tabIds: [1, 2],
        tabs: [
          { id: 1, title: '周报文档', hostname: 'docs.example.com' },
          { id: 2, title: '项目看板', hostname: 'board.example.com' },
        ],
      },
    ],
    unclassified: [
      { id: 3, title: '随便看看', hostname: 'random.example.net', reason: 'low-confidence' },
    ],
    failed: [{ id: 4, title: '坏掉的页', hostname: 'broken.example.org', reason: 'timeout' }],
    skipped: { pinned: 2, grouped: 1 },
    sentFields: ['hostname', 'title'],
    ...overrides,
  };
}

function makePreview(overrides: Partial<TabClassificationPreview> = {}): TabClassificationPreview {
  return {
    id: 'tab-classify:tc-1',
    plan: makePlan(),
    status: 'proposed',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('TabClassificationCard', () => {
  it('只读展示分组（类别名/颜色/标题+域名）、未分类、失败原因与跳过数量，不展示数据披露', () => {
    const { container } = render(<TabClassificationCard preview={makePreview()} />);

    expect(screen.getByTestId('tab-classification-card')).toBeDefined();
    expect(screen.getByTestId('tab-classification-status').textContent).toContain('待确认');
    expect(screen.getByText('工作')).toBeDefined();
    expect(screen.getByTestId('tab-classification-color-0').getAttribute('data-color')).toBe(
      'blue',
    );
    expect(screen.getByText('周报文档')).toBeDefined();
    expect(screen.getByText('docs.example.com')).toBeDefined();
    expect(screen.getByText('项目看板')).toBeDefined();
    expect(screen.getByText('board.example.com')).toBeDefined();
    expect(screen.getByTestId('tab-classification-unclassified').textContent).toContain('随便看看');
    expect(screen.getByTestId('tab-classification-failed').textContent).toContain('坏掉的页');
    expect(screen.getByTestId('tab-classification-failed').textContent).toContain('请求超时');
    const skipped = screen.getByTestId('tab-classification-skipped').textContent ?? '';
    expect(skipped).toContain('固定标签页：2');
    expect(skipped).toContain('已分组：1');
    // 不展示数据披露/sentFields
    expect(container.textContent).not.toContain('sentFields');
    expect(container.textContent).not.toContain('发送给');
  });

  it('待确认卡片点击应用/取消触发回调', () => {
    const onApply = vi.fn();
    const onDismiss = vi.fn();
    render(
      <TabClassificationCard preview={makePreview()} onApply={onApply} onDismiss={onDismiss} />,
    );

    fireEvent.click(screen.getByTestId('tab-classification-apply'));
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('tab-classification-dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('只读模式禁用应用并说明原因，仍可取消', () => {
    const onApply = vi.fn();
    const onDismiss = vi.fn();
    render(
      <TabClassificationCard
        preview={makePreview()}
        onApply={onApply}
        onDismiss={onDismiss}
        readOnlyMode
      />,
    );

    const apply = screen.getByTestId('tab-classification-apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getByTestId('tab-classification-readonly-notice').textContent).toContain(
      '只读模式',
    );
    fireEvent.click(apply);
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId('tab-classification-dismiss')).toBeDefined();
  });

  it('无回调（历史重载）时不提供操作按钮', () => {
    render(<TabClassificationCard preview={makePreview()} />);
    expect(screen.queryByTestId('tab-classification-apply')).toBeNull();
    expect(screen.queryByTestId('tab-classification-dismiss')).toBeNull();
  });

  it('已应用/部分应用展示结果明细且不可再操作', () => {
    const preview = makePreview({
      status: 'partially-applied',
      result: {
        windowId: 7,
        groups: [
          {
            category: '工作',
            color: 'blue',
            status: 'success',
            reused: true,
            groupId: 50,
            appliedTabIds: [1],
            skippedTabs: [{ tabId: 2, reason: 'pinned' }],
          },
          {
            category: '学习',
            color: 'cyan',
            status: 'failed',
            reused: false,
            appliedTabIds: [],
            skippedTabs: [],
            error: 'group failed',
          },
        ],
        appliedGroupCount: 1,
        skippedGroupCount: 0,
        failedGroupCount: 1,
      },
    });
    render(<TabClassificationCard preview={preview} onApply={vi.fn()} onDismiss={vi.fn()} />);

    expect(screen.getByTestId('tab-classification-status').textContent).toContain('部分应用');
    expect(screen.queryByTestId('tab-classification-apply')).toBeNull();
    expect(screen.queryByTestId('tab-classification-dismiss')).toBeNull();
    const result = screen.getByTestId('tab-classification-result').textContent ?? '';
    expect(result).toContain('复用同名分组');
    expect(result).toContain('已分组 1 个标签页');
    expect(result).toContain('固定标签页');
    expect(result).toContain('group failed');
  });

  it('已取消状态只读展示且不可再操作', () => {
    render(
      <TabClassificationCard preview={makePreview({ status: 'dismissed' })} onApply={vi.fn()} />,
    );
    expect(screen.getByTestId('tab-classification-status').textContent).toContain('已取消');
    expect(screen.queryByTestId('tab-classification-apply')).toBeNull();
  });

  it('目标窗口不存在时展示未应用说明', () => {
    const preview = makePreview({
      status: 'partially-applied',
      result: {
        windowId: 7,
        windowMissing: true,
        groups: [
          {
            category: '工作',
            color: 'blue',
            status: 'failed',
            reused: false,
            appliedTabIds: [],
            skippedTabs: [],
            error: 'window-missing',
          },
        ],
        appliedGroupCount: 0,
        skippedGroupCount: 0,
        failedGroupCount: 1,
      },
    });
    render(<TabClassificationCard preview={preview} />);
    expect(screen.getByTestId('tab-classification-window-missing').textContent).toContain(
      '目标窗口已不存在',
    );
  });
});

import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataGrantDialog } from '../components/DataGrantDialog';
import { createI18nMock } from '@/test/i18n-mock';

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

const request = {
  providerId: 'p1',
  providerName: 'Remote Provider',
  sensitivity: 'sensitive' as const,
  reason: '敏感数据需会话授权才能发送给远程 Provider',
  purpose: 'tool' as const,
  preview: {
    providerId: 'p1',
    providerName: 'Remote Provider',
    isLocal: false,
    purpose: 'tool' as const,
    items: [
      {
        category: 'page-content' as const,
        toolName: 'page_read_content',
        sourceUrl: 'https://example.com/a',
        sensitivity: 'critical' as const,
        charCount: 1234,
        criticalStripped: 1,
      },
    ],
    totalSensitive: 1,
    totalCriticalStripped: 1,
  },
};

describe('DataGrantDialog', () => {
  it('展示目的地、敏感级、类别级预览与 critical 剥离数量', () => {
    render(<DataGrantDialog request={request} onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByTestId('data-grant-dialog')).toBeDefined();
    expect(screen.getByText(/Remote Provider/)).toBeDefined();
    expect(screen.getByText('sensitive')).toBeDefined();
    expect(screen.getByTestId('data-grant-preview')).toBeDefined();
    expect(screen.getByText('页面正文')).toBeDefined();
    expect(screen.getByText('page_read_content')).toBeDefined();
    expect(screen.getByText('https://example.com/a')).toBeDefined();
    expect(screen.getByText(/已剥离 1 个 critical 字段/)).toBeDefined();
  });

  it('仅本次、本会话与取消分别触发对应回调', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<DataGrantDialog request={request} onConfirm={onConfirm} onCancel={onCancel} />);

    await userEvent.click(screen.getByTestId('data-grant-once'));
    await userEvent.click(screen.getByTestId('data-grant-session'));
    await userEvent.click(screen.getByTestId('data-grant-cancel'));

    expect(onConfirm).toHaveBeenNthCalledWith(1, 'once');
    expect(onConfirm).toHaveBeenNthCalledWith(2, 'session');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('没有 preview 时显示通用提示', () => {
    const withoutPreview = { ...request, preview: undefined };
    render(<DataGrantDialog request={withoutPreview} onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByText('将发送对话中的敏感内容。')).toBeDefined();
  });

  it('没有请求时不渲染弹窗', () => {
    render(<DataGrantDialog request={null} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('data-grant-dialog')).toBeNull();
  });

  it('独立的交接入口只触发交接，不授权/拒绝或关闭当前数据请求', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const onHandoff = vi.fn();
    render(
      <DataGrantDialog
        request={request}
        onConfirm={onConfirm}
        onCancel={onCancel}
        handoffAction={{
          label: '返回悬浮聊天',
          hint: '保留当前数据授权请求',
          testId: 'data-grant-handoff-action',
          onClick: onHandoff,
        }}
      />,
    );

    await userEvent.click(screen.getByTestId('data-grant-handoff-action'));
    expect(onHandoff).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByTestId('data-grant-dialog')).toBeDefined();
  });
});

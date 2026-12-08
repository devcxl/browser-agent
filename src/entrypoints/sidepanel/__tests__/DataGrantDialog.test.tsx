import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DataGrantDialog } from '../components/DataGrantDialog';
import { createI18nMock } from '@/test/i18n-mock';

afterEach(() => {
  vi.unstubAllGlobals();
});

vi.stubGlobal('browser', { i18n: createI18nMock() });

const request = {
  providerId: 'p1',
  providerName: 'Remote Provider',
  sensitivity: 'sensitive' as const,
  reason: '敏感数据需会话授权才能发送给远程 Provider',
  purpose: 'chat' as const,
};

describe('DataGrantDialog', () => {
  it('展示目的地、敏感级与警告', () => {
    render(<DataGrantDialog request={request} onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByTestId('data-grant-dialog')).toBeDefined();
    expect(screen.getByText(/Remote Provider/)).toBeDefined();
    expect(screen.getByText('sensitive')).toBeDefined();
  });

  it('确认与取消分别触发回调', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<DataGrantDialog request={request} onConfirm={onConfirm} onCancel={onCancel} />);

    await userEvent.click(screen.getByTestId('data-grant-confirm'));
    await userEvent.click(screen.getByTestId('data-grant-cancel'));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('没有请求时不渲染弹窗', () => {
    render(<DataGrantDialog request={null} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('data-grant-dialog')).toBeNull();
  });
});

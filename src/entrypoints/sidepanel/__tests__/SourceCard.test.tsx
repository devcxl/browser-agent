import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SourceCard } from '../components/SourceCard';
import { createI18nMock } from '@/test/i18n-mock';

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

const sources = [
  { ref: 1, url: 'https://a.test/', title: 'A 页面', tabId: 7 },
  { ref: 2, url: 'https://b.test/' },
];

describe('SourceCard', () => {
  it('没有来源时不渲染', () => {
    const { container } = render(<SourceCard sources={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('展示 [n]、标题、URL 与来源标签页', () => {
    render(<SourceCard sources={sources} />);

    expect(screen.getByTestId('source-card')).toBeInTheDocument();
    expect(screen.getByTestId('source-1')).toHaveTextContent('[1]');
    expect(screen.getByTestId('source-1')).toHaveTextContent('A 页面');
    expect(screen.getByTestId('source-1')).toHaveTextContent('https://a.test/');
    expect(screen.getByTestId('source-1')).toHaveTextContent('标签页 7');
    expect(screen.getByTestId('source-2')).toHaveTextContent('https://b.test/');
  });

  it('点击来源调用打开回调，失败时给出降级提示', async () => {
    const onOpen = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    render(<SourceCard sources={sources} onOpen={onOpen} />);

    await userEvent.click(screen.getByTestId('source-1'));
    expect(onOpen).toHaveBeenCalledWith(sources[0]);
    expect(screen.queryByTestId('source-error-1')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('source-2'));
    expect(screen.getByTestId('source-error-2')).toHaveTextContent('无法打开');
  });

  it('没有打开回调时来源卡仍可展示但按钮不可用', () => {
    render(<SourceCard sources={sources} />);

    expect(screen.getByTestId('source-1')).toBeDisabled();
  });
});

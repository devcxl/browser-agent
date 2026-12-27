import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { RunSummaryCard } from '../components/RunSummaryCard';
import { mockBrowserStorage } from './test-utils';
import type { RunSummary } from '@/shared/types/run-summary';

const baseSummary: RunSummary = {
  steps: 3,
  durationMs: 12_300,
  toolCalls: 2,
  failures: 1,
  changes: 1,
  handovers: 1,
  outcome: 'complete',
  tokenUsage: { prompt: 900, completion: 100 },
  timeline: [
    {
      toolName: 'page_read_markdown',
      riskLevel: 'high',
      status: 'success',
      durationMs: 450,
      sensitivity: 'sensitive',
      target: { title: '示例页面', url: 'https://example.com/page', tabId: 3 },
    },
    {
      toolName: 'bookmark_add',
      riskLevel: 'medium',
      status: 'failure',
      sensitivity: 'low',
      target: { url: 'https://example.com/' },
    },
  ],
};

beforeEach(() => {
  mockBrowserStorage();
});

describe('RunSummaryCard', () => {
  it('展示步数、耗时、token、失败、变更与接管统计', () => {
    render(<RunSummaryCard summary={baseSummary} />);

    expect(screen.getByTestId('run-summary-steps').textContent).toContain('3');
    expect(screen.getByTestId('run-summary-duration').textContent).toContain('12.3s');
    expect(screen.getByTestId('run-summary-tokens').textContent).toContain('1,000');
    expect(screen.getByTestId('run-summary-failures').textContent).toContain('1');
    expect(screen.getByTestId('run-summary-changes').textContent).toContain('1');
    expect(screen.getByTestId('run-summary-handovers').textContent).toContain('1');
  });

  it('缺少 tokenUsage 时不渲染 token 统计', () => {
    const { steps, durationMs, toolCalls, failures, changes, handovers, outcome, timeline } =
      baseSummary;
    render(
      <RunSummaryCard
        summary={{ steps, durationMs, toolCalls, failures, changes, handovers, outcome, timeline }}
      />,
    );
    expect(screen.queryByTestId('run-summary-tokens')).toBeNull();
  });

  it('默认折叠；点击后展示工具时间线的低敏列', () => {
    render(<RunSummaryCard summary={baseSummary} />);

    expect(screen.queryByTestId('run-summary-timeline')).toBeNull();
    fireEvent.click(screen.getByTestId('run-summary-toggle'));

    const timeline = screen.getByTestId('run-summary-timeline');
    expect(timeline).toBeDefined();
    expect(timeline.textContent).toContain('page_read_markdown');
    expect(timeline.textContent).toContain('bookmark_add');
    expect(timeline.textContent).toContain('示例页面');
    expect(timeline.textContent).toContain('450ms');
    expect(timeline.textContent).toContain('敏感');
    expect(screen.getAllByTestId('run-summary-risk').map((el) => el.textContent)).toEqual([
      'high',
      'medium',
    ]);
    expect(screen.getAllByTestId('run-summary-status').map((el) => el.textContent)).toEqual([
      '成功',
      '失败',
    ]);
  });

  it('再次点击可收起时间线', () => {
    render(<RunSummaryCard summary={baseSummary} />);
    const toggle = screen.getByTestId('run-summary-toggle');
    fireEvent.click(toggle);
    expect(screen.getByTestId('run-summary-timeline')).toBeDefined();
    fireEvent.click(toggle);
    expect(screen.queryByTestId('run-summary-timeline')).toBeNull();
  });

  it('detailed 详细度下时间线仍默认收起，按需展开', () => {
    render(<RunSummaryCard summary={baseSummary} detailLevel="detailed" />);
    expect(screen.getByTestId('run-summary-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('run-summary-timeline')).toBeNull();
    fireEvent.click(screen.getByTestId('run-summary-toggle'));
    expect(screen.getByTestId('run-summary-timeline')).toBeDefined();
  });

  it('minimal 详细度只显示统计，不提供时间线入口', () => {
    render(<RunSummaryCard summary={baseSummary} detailLevel="minimal" />);

    expect(screen.getByTestId('run-summary-steps')).toBeDefined();
    expect(screen.queryByTestId('run-summary-toggle')).toBeNull();
    expect(screen.queryByTestId('run-summary-timeline')).toBeNull();
  });

  it('没有工具调用时不渲染时间线入口', () => {
    render(<RunSummaryCard summary={{ ...baseSummary, toolCalls: 0, timeline: [] }} />);
    expect(screen.queryByTestId('run-summary-toggle')).toBeNull();
  });

  it('时间线缺省字段用占位符，不渲染页面正文或参数原文', () => {
    const summary: RunSummary = {
      ...baseSummary,
      timeline: [
        { toolName: 'tabs_query', riskLevel: 'low', status: 'unknown' },
        {
          toolName: 'page_read_content',
          riskLevel: 'high',
          status: 'success',
          target: { url: 'https://example.com/a' },
        },
      ],
    };
    render(<RunSummaryCard summary={summary} />);
    fireEvent.click(screen.getByTestId('run-summary-toggle'));

    const timeline = screen.getByTestId('run-summary-timeline');
    expect(timeline.textContent).not.toContain('页面正文');
    expect(timeline.textContent).not.toContain('params');
    expect(screen.queryAllByText('—').length).toBeGreaterThan(0);
  });
});

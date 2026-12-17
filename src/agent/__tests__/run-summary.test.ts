import { describe, it, expect } from 'vitest';
import { buildRunSummary } from '../run-summary';
import type { ToolCallRecord } from '@/shared/types/agent';
import type { ToolResult } from '@/shared/types/tool';
import { TASK_REQUEST_HANDOVER_TOOL_NAME } from '@/shared/types/handover';
import type { ToolSummaryFacts } from '../run-summary';

function record(
  toolName: string,
  result: ToolResult | undefined,
  extra: Partial<ToolCallRecord> = {},
): ToolCallRecord {
  return {
    toolName,
    params: {},
    ...(result ? { result } : {}),
    riskLevel: 'low',
    confirmed: true,
    timestamp: 1000,
    toolCallId: `${toolName}-call`,
    ...extra,
  };
}

const FACTS: Record<string, ToolSummaryFacts> = {
  tabs_query: { riskLevel: 'low', sideEffect: 'none' },
  bookmark_add: { riskLevel: 'medium', sideEffect: 'write' },
  tab_close: { riskLevel: 'high', sideEffect: 'destructive' },
  page_read_markdown: { riskLevel: 'low', sideEffect: 'none' },
  page_type: { riskLevel: 'medium', sideEffect: 'write' },
  [TASK_REQUEST_HANDOVER_TOOL_NAME]: { riskLevel: 'low', sideEffect: 'none' },
};

const getToolFacts = (name: string) => FACTS[name];

describe('buildRunSummary', () => {
  it('成功运行：派生步数、耗时、token、失败、变更与时间线', () => {
    const summary = buildRunSummary({
      steps: 3,
      durationMs: 1234,
      outcome: 'complete',
      tokenUsage: { prompt: 100, completion: 50 },
      toolCalls: [
        record('tabs_query', { success: true, data: { tabs: 1 } }),
        record('bookmark_add', { success: true, data: { id: 'b1' } }),
        record('page_read_markdown', { success: true, data: '# 标题', sensitivity: 'sensitive' }),
      ],
      getToolFacts,
    });

    expect(summary).toMatchObject({
      steps: 3,
      durationMs: 1234,
      toolCalls: 3,
      failures: 0,
      changes: 1,
      handovers: 0,
      outcome: 'complete',
      tokenUsage: { prompt: 100, completion: 50 },
    });
    expect(summary!.timeline).toEqual([
      { toolName: 'tabs_query', riskLevel: 'low', status: 'success' },
      { toolName: 'bookmark_add', riskLevel: 'medium', status: 'success' },
      {
        toolName: 'page_read_markdown',
        riskLevel: 'low',
        status: 'success',
        sensitivity: 'sensitive',
      },
    ]);
  });

  it('失败与未知状态：只统计真实失败，未知不计失败也不算变更', () => {
    const summary = buildRunSummary({
      steps: 2,
      durationMs: 10,
      outcome: 'complete',
      toolCalls: [
        record('bookmark_add', { success: false, error: '被拒绝' }),
        record('tab_close', undefined),
        record('tabs_query', { success: true }),
      ],
      getToolFacts,
    });

    expect(summary?.failures).toBe(1);
    expect(summary?.changes).toBe(0);
    expect(summary?.timeline.map((entry) => entry.status)).toEqual([
      'failure',
      'unknown',
      'success',
    ]);
  });

  it('变更只统计成功的 write/destructive；只读高风险工具不计变更', () => {
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 10,
      outcome: 'complete',
      toolCalls: [
        record('tab_close', { success: true }),
        record('page_read_markdown', { success: true }),
        record('bookmark_add', { success: false, error: '失败' }),
      ],
      getToolFacts,
    });

    expect(summary?.changes).toBe(1);
    expect(summary?.failures).toBe(1);
  });

  it('接管次数包含取消/超时的失败结果', () => {
    const summary = buildRunSummary({
      steps: 2,
      durationMs: 10,
      outcome: 'complete',
      toolCalls: [
        record(TASK_REQUEST_HANDOVER_TOOL_NAME, { success: true, data: { status: 'completed' } }),
        record(TASK_REQUEST_HANDOVER_TOOL_NAME, {
          success: false,
          error: '用户取消了本次接管任务',
        }),
        record('tabs_query', { success: true }),
      ],
      getToolFacts,
    });

    expect(summary?.handovers).toBe(2);
    expect(summary?.failures).toBe(1);
  });

  it('中止运行保留 outcome=aborted，并保留已完成的工具记录', () => {
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 500,
      outcome: 'aborted',
      toolCalls: [record('tabs_query', { success: true })],
      getToolFacts,
    });

    expect(summary?.outcome).toBe('aborted');
    expect(summary?.toolCalls).toBe(1);
  });

  it('没有任何步骤与工具调用时返回 undefined（无运行数据不显示）', () => {
    expect(
      buildRunSummary({ steps: 0, durationMs: 0, outcome: 'error', toolCalls: [] }),
    ).toBeUndefined();
  });

  it('带工具记录但零步骤时仍生成摘要（中止早于步骤完成）', () => {
    const summary = buildRunSummary({
      steps: 0,
      durationMs: 20,
      outcome: 'aborted',
      toolCalls: [record('tabs_query', { success: true })],
      getToolFacts,
    });
    expect(summary?.toolCalls).toBe(1);
  });

  it('工具耗时按 toolCallId 回填，缺失或非法值不写入条目', () => {
    const durations = new Map<string, number>([
      ['tabs_query-call', 42.6],
      ['bookmark_add-call', -5],
    ]);
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 100,
      outcome: 'complete',
      toolCalls: [
        record('tabs_query', { success: true }),
        record('bookmark_add', { success: true }),
        { ...record('tab_close', { success: true }), toolCallId: undefined },
      ],
      getToolFacts,
      getDurationMs: (toolCallId) => (toolCallId ? durations.get(toolCallId) : undefined),
    });

    expect(summary?.timeline[0]?.durationMs).toBe(43);
    expect(summary?.timeline[1]?.durationMs).toBeUndefined();
    expect(summary?.timeline[2]?.durationMs).toBeUndefined();
  });

  it('目标只保留 title/url/tabId 并裁剪长度，不复制参数或正文', () => {
    const longTitle = '标'.repeat(200);
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 100,
      outcome: 'complete',
      toolCalls: [
        record(
          'page_read_markdown',
          { success: true, data: '页面正文机密内容' },
          {
            params: { tabId: 7, password: 'p@ssw0rd' },
          },
        ),
      ],
      getToolFacts,
      getTarget: () =>
        ({
          title: longTitle,
          url: 'https://example.com/secret-path',
          tabId: 7,
          // 额外字段不应进入摘要
          extra: 'should-not-copy',
        }) as never,
    });

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('页面正文机密内容');
    expect(serialized).not.toContain('p@ssw0rd');
    expect(serialized).not.toContain('should-not-copy');
    const target = summary?.timeline[0]?.target;
    expect(target?.title).toHaveLength(121); // 120 字符 + 省略号
    expect(target?.title?.endsWith('…')).toBe(true);
    expect(target?.url).toBe('https://example.com/secret-path');
    expect(target?.tabId).toBe(7);
  });

  it('目标缺少有效字段时不生成 target', () => {
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 100,
      outcome: 'complete',
      toolCalls: [record('tabs_query', { success: true })],
      getToolFacts,
      getTarget: () => ({ title: '   ', url: '', tabId: Number.NaN }),
    });
    expect(summary?.timeline[0]?.target).toBeUndefined();
  });

  it('缺少工具事实时退回调用记录风险级，且不推断变更', () => {
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 100,
      outcome: 'complete',
      toolCalls: [record('unknown_tool', { success: true }, { riskLevel: 'medium' })],
    });

    expect(summary?.timeline[0]).toEqual({
      toolName: 'unknown_tool',
      riskLevel: 'medium',
      status: 'success',
    });
    expect(summary?.changes).toBe(0);
  });

  it('非法/负数时长归零，不会写出 NaN', () => {
    const summary = buildRunSummary({
      steps: 1,
      durationMs: Number.NaN,
      outcome: 'complete',
      toolCalls: [record('tabs_query', { success: true })],
      getToolFacts,
      getDurationMs: () => Number.POSITIVE_INFINITY,
    });
    expect(summary?.durationMs).toBe(0);
    expect(summary?.timeline[0]?.durationMs).toBeUndefined();
  });

  it('page_type 输入文本不出现在运行摘要（仅统计变更与目标）', () => {
    const summary = buildRunSummary({
      steps: 1,
      durationMs: 10,
      outcome: 'complete',
      toolCalls: [
        {
          ...record('page_type', {
            success: true,
            data: { ref: 's1:0', mode: 'replace', length: 12 },
          }),
          params: { ref: 's1:0', text: 'my private text', tabId: 5 },
        },
      ],
      getToolFacts,
      getTarget: () => ({ tabId: 5, title: '表单', url: 'https://a.test/form' }),
    });
    expect(summary?.changes).toBe(1);
    expect(summary?.timeline[0]).toMatchObject({
      toolName: 'page_type',
      riskLevel: 'medium',
      status: 'success',
      target: { tabId: 5, title: '表单', url: 'https://a.test/form' },
    });
    expect(JSON.stringify(summary)).not.toContain('my private text');
  });
});

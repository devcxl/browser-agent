import { describe, it, expect } from 'vitest';
import type { StoredMessage } from '@/shared/types';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';
import {
  storedMessagesToUIMessages,
  formatTime,
  formatDateTime,
  formatNum,
  formatDuration,
} from '../utils';

describe('formatTime', () => {
  it('formats with default locale (zh-CN)', () => {
    const ts = new Date(2024, 0, 15, 14, 30, 0).getTime();
    const result = formatTime(ts);
    expect(result).toMatch(/14:30|02:30/);
  });

  it('formats with custom locale (en-US)', () => {
    const ts = new Date(2024, 0, 15, 14, 30, 0).getTime();
    const result = formatTime(ts, 'en-US');
    expect(result).toMatch(/14:30|02:30/);
  });
});

describe('formatDateTime', () => {
  it('formats with default locale (zh-CN)', () => {
    const ts = new Date(2024, 0, 15, 14, 30, 0).getTime();
    const result = formatDateTime(ts);
    expect(result).toContain('15');
  });

  it('formats with custom locale (en-US)', () => {
    const ts = new Date(2024, 0, 15, 14, 30, 0).getTime();
    const result = formatDateTime(ts, 'en-US');
    expect(result).toContain('15');
  });
});

describe('formatNum', () => {
  it('formats number with default locale (zh-CN)', () => {
    expect(formatNum(1234567)).toBe('1,234,567');
  });

  it('formats number with custom locale', () => {
    expect(formatNum(1234567, 'de-DE')).toMatch(/1\.234\.567/);
  });

  it('formats zero', () => {
    expect(formatNum(0)).toBe('0');
  });

  it('formats small number without separator', () => {
    expect(formatNum(123)).toBe('123');
  });
});

describe('formatDuration', () => {
  it('毫秒级保留整数毫秒', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(450.4)).toBe('450ms');
  });

  it('秒级保留一位小数', () => {
    expect(formatDuration(1000)).toBe('1.0s');
    expect(formatDuration(12_345)).toBe('12.3s');
  });

  it('超过一分钟显示分秒', () => {
    expect(formatDuration(60_000)).toBe('1m 0s');
    expect(formatDuration(125_000)).toBe('2m 5s');
  });

  it('非法或负数归零', () => {
    expect(formatDuration(Number.NaN)).toBe('0ms');
    expect(formatDuration(-10)).toBe('0ms');
  });
});

describe('storedMessagesToUIMessages', () => {
  it('converts user message', () => {
    const stored: StoredMessage[] = [
      { id: 'msg-1', role: 'user', content: 'hello', timestamp: 1000 },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('msg-1');
    expect(result[0]!.role).toBe('user');
    expect(result[0]!.content).toBe('hello');
    expect(result[0]!.status).toBe('complete');
  });

  it('恢复 assistant 消息的来源卡快照', () => {
    const sources = [{ ref: 1, url: 'https://a.test/', title: 'A', tabId: 7 }];
    const stored: StoredMessage[] = [
      {
        id: 'msg-src',
        role: 'assistant',
        content: '结论 [1]',
        sources,
        timestamp: 1000,
      },
    ];

    const result = storedMessagesToUIMessages(stored);
    expect(result[0]!.sources).toEqual(sources);
  });

  it('计划行复用 plan.id 并携带 plan', () => {
    const plan = {
      id: 'plan-1',
      goal: '整理',
      sites: [],
      allowedTools: ['task_propose_plan'],
      steps: [{ description: '步骤', sideEffect: 'none' as const }],
      expectedChanges: [],
      status: 'proposed' as const,
      createdAt: 1,
    };
    const stored: StoredMessage[] = [
      {
        id: 'msg-plan',
        role: 'assistant',
        content: '',
        timestamp: 3000,
        toolCalls: [{ id: 'tc-plan', name: 'task_propose_plan', params: {} }],
      },
      {
        id: 'plan-1',
        role: 'tool',
        content: JSON.stringify({ success: true, data: { planId: 'plan-1' } }),
        toolCallId: 'tc-plan',
        plan,
        timestamp: 3001,
      },
    ];

    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('plan-1');
    expect(result[0]!.plan).toEqual(plan);
  });

  it('孤立计划行即使没有配对调用也渲染计划卡', () => {
    const plan = {
      id: 'plan-orphan',
      goal: '整理',
      sites: [],
      allowedTools: [],
      steps: [{ description: '步骤', sideEffect: 'none' as const }],
      expectedChanges: [],
      status: 'approved' as const,
      createdAt: 1,
    };
    const result = storedMessagesToUIMessages([
      { id: 'plan-orphan', role: 'tool', content: '', plan, timestamp: 4000 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('plan-orphan');
    expect(result[0]!.plan).toEqual(plan);
  });

  it('整理预览行复用预览 ID 并携带 tabClassification', () => {
    const tabClassification: TabClassificationPreview = {
      id: 'tab-classify:tc-1',
      plan: {
        windowId: 7,
        categories: ['工作'],
        groups: [
          {
            category: '工作',
            color: 'blue',
            tabIds: [1],
            tabs: [{ id: 1, title: '周报', hostname: 'docs.example.com' }],
          },
        ],
        unclassified: [],
        failed: [],
        skipped: { pinned: 0, grouped: 0 },
        sentFields: ['hostname', 'title'],
      },
      status: 'applied',
      updatedAt: 2,
    };
    const stored: StoredMessage[] = [
      {
        id: 'msg-classify',
        role: 'assistant',
        content: '',
        timestamp: 3000,
        toolCalls: [{ id: 'tc-1', name: 'tab_classify', params: {} }],
      },
      {
        id: tabClassification.id,
        role: 'tool',
        content: JSON.stringify({ success: true, data: { previewId: tabClassification.id } }),
        toolCallId: 'tc-1',
        tabClassification,
        timestamp: 3001,
      },
    ];

    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('tab-classify:tc-1');
    expect(result[0]!.tabClassification).toEqual(tabClassification);
  });

  it('孤立整理预览行即使没有配对调用也渲染卡片', () => {
    const tabClassification: TabClassificationPreview = {
      id: 'tab-classify:orphan',
      plan: {
        windowId: 7,
        categories: [],
        groups: [],
        unclassified: [],
        failed: [],
        skipped: { pinned: 0, grouped: 0 },
        sentFields: ['hostname', 'title'],
      },
      status: 'dismissed',
      updatedAt: 2,
    };
    const result = storedMessagesToUIMessages([
      { id: tabClassification.id, role: 'tool', content: '', tabClassification, timestamp: 4000 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('tab-classify:orphan');
    expect(result[0]!.tabClassification).toEqual(tabClassification);
  });

  it('splits assistant(tool_calls) with text into text + tool bubbles', () => {
    const stored: StoredMessage[] = [
      {
        id: 'msg-2',
        role: 'assistant',
        content: 'let me check',
        timestamp: 2000,
        toolCalls: [
          {
            id: 'tc-1',
            name: 'tabs_query',
            params: { url: 'example.com' },
            result: 'found 2 tabs',
          },
        ],
      },
      {
        id: 'tool-1',
        role: 'tool',
        content: '{"success":true,"data":[1,2]}',
        toolCallId: 'tc-1',
        timestamp: 2001,
      },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(2);

    expect(result[0]!.id).toBe('msg-2_text');
    expect(result[0]!.role).toBe('assistant');
    expect(result[0]!.content).toBe('let me check');

    expect(result[1]!.id).toBe('msg-2_tool_0');
    expect(result[1]!.role).toBe('tool');
    expect(result[1]!.toolCallDisplay).toBeDefined();
    expect(result[1]!.toolCallDisplay!.name).toBe('tabs_query');
    expect(result[1]!.toolCallDisplay!.result).toEqual({ success: true, data: [1, 2] });
    expect(result[1]!.toolCallDisplay!.status).toBe('success');
  });

  it('handles assistant(tool_calls) without text content', () => {
    const stored: StoredMessage[] = [
      {
        id: 'msg-3',
        role: 'assistant',
        content: '',
        timestamp: 3000,
        toolCalls: [{ id: 'tc-2', name: 'close_tab', params: { id: 5 }, result: 'closed' }],
      },
      {
        id: 'tool-2',
        role: 'tool',
        content: '{"success":false,"error":"not found"}',
        toolCallId: 'tc-2',
        timestamp: 3001,
      },
    ];
    const result = storedMessagesToUIMessages(stored);
    // 纯 tool_calls 无文本的 assistant 不生成文本气泡，只生成 tool 气泡
    expect(result).toHaveLength(1);
    expect(result[0]!.role).toBe('tool');
    expect(result[0]!.toolCallDisplay!.result).toEqual({ success: false, error: 'not found' });
    expect(result[0]!.toolCallDisplay!.status).toBe('error');
  });

  it('converts plain assistant message', () => {
    const stored: StoredMessage[] = [
      { id: 'msg-4', role: 'assistant', content: 'plain response', timestamp: 4000 },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(1);
    expect(result[0]!.role).toBe('assistant');
    expect(result[0]!.content).toBe('plain response');
  });

  it('skips tool messages (results paired into tool calls)', () => {
    const stored: StoredMessage[] = [
      {
        id: 'tool-3',
        role: 'tool',
        content: '{"result":"done"}',
        toolCallId: 'tc-3',
        timestamp: 5000,
      },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(0);
  });

  it('handles tool result that is not valid JSON', () => {
    const stored: StoredMessage[] = [
      {
        id: 'msg-5',
        role: 'assistant',
        content: '',
        timestamp: 6000,
        toolCalls: [{ id: 'tc-4', name: 'unknown', params: {}, result: 'raw text' }],
      },
      {
        id: 'tool-4',
        role: 'tool',
        content: 'plain error message',
        toolCallId: 'tc-4',
        timestamp: 6001,
      },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(1);
    expect(result[0]!.toolCallDisplay!.result).toEqual({
      success: false,
      error: 'plain error message',
    });
    expect(result[0]!.toolCallDisplay!.status).toBe('error');
  });

  it('empty toolCalls array is ignored', () => {
    const stored: StoredMessage[] = [
      { id: 'msg-6', role: 'assistant', content: 'no tools', timestamp: 7000, toolCalls: [] },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(1);
    expect(result[0]!.role).toBe('assistant');
    expect(result[0]!.toolCallDisplay).toBeUndefined();
  });

  it('full conversation with user, tool_calls, and final assistant', () => {
    const stored: StoredMessage[] = [
      { id: 'u1', role: 'user', content: '帮我打开标签页', timestamp: 1000 },
      {
        id: 'a1',
        role: 'assistant',
        content: '好的',
        timestamp: 2000,
        toolCalls: [{ id: 'tc1', name: 'tabs_query', params: {}, result: '...' }],
      },
      {
        id: 't1',
        role: 'tool',
        content: '{"success":true,"data":[1]}',
        toolCallId: 'tc1',
        timestamp: 2001,
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        timestamp: 3000,
        toolCalls: [{ id: 'tc2', name: 'close_tab', params: { id: 1 }, result: '...' }],
      },
      { id: 't2', role: 'tool', content: '{"success":true}', toolCallId: 'tc2', timestamp: 3001 },
      { id: 'a3', role: 'assistant', content: '已完成操作', timestamp: 4000 },
    ];
    const result = storedMessagesToUIMessages(stored);
    expect(result).toHaveLength(5);
    expect(result[0]!.role).toBe('user');
    expect(result[1]!.role).toBe('assistant');
    expect(result[1]!.content).toBe('好的');
    expect(result[2]!.role).toBe('tool');
    expect(result[2]!.toolCallDisplay!.name).toBe('tabs_query');
    expect(result[3]!.role).toBe('tool');
    expect(result[3]!.toolCallDisplay!.name).toBe('close_tab');
    expect(result[4]!.role).toBe('assistant');
    expect(result[4]!.content).toBe('已完成操作');
  });

  it('keeps both occurrences of a duplicated toolCallId as separate bubbles', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [{ id: 'dup', name: 'tabs_query', params: { round: 1 } }],
      },
      {
        id: 'r1',
        role: 'tool',
        content: '{"success":true,"data":"first"}',
        toolCallId: 'dup',
        parentMessageId: 'a1',
        timestamp: 1001,
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        timestamp: 2000,
        toolCalls: [{ id: 'dup', name: 'tabs_query', params: { round: 2 } }],
      },
      {
        id: 'r2',
        role: 'tool',
        content: '{"success":true,"data":"second"}',
        toolCallId: 'dup',
        parentMessageId: 'a2',
        timestamp: 2001,
      },
    ];

    const result = storedMessagesToUIMessages(stored);

    expect(result).toHaveLength(2);
    expect(result[0]!.id).toBe('a1_tool_0');
    expect(result[1]!.id).toBe('a2_tool_0');
    expect(result[0]!.id).not.toBe(result[1]!.id);

    expect(result[0]!.toolCallDisplay!.params).toEqual({ round: 1 });
    expect(result[0]!.toolCallDisplay!.result).toEqual({ success: true, data: 'first' });
    expect(result[0]!.toolCallDisplay!.status).toBe('success');

    expect(result[1]!.toolCallDisplay!.params).toEqual({ round: 2 });
    expect(result[1]!.toolCallDisplay!.result).toEqual({ success: true, data: 'second' });
    expect(result[1]!.toolCallDisplay!.status).toBe('success');
  });

  it('produces the same UI ids on repeated conversion (stable)', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [{ id: 'dup', name: 'tabs_query', params: {} }],
      },
      {
        id: 'r1',
        role: 'tool',
        content: '{"success":true}',
        toolCallId: 'dup',
        parentMessageId: 'a1',
        timestamp: 1001,
      },
    ];

    const first = storedMessagesToUIMessages(stored).map((m) => m.id);
    const second = storedMessagesToUIMessages(stored).map((m) => m.id);
    expect(first).toEqual(second);
  });

  it('pairs parallel distinct toolCallIds by order', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [
          { id: 'tc-a', name: 'tabs_query', params: { q: 'a' } },
          { id: 'tc-b', name: 'tabs_query', params: { q: 'b' } },
        ],
      },
      {
        id: 'ra',
        role: 'tool',
        content: '{"success":true,"data":"A"}',
        toolCallId: 'tc-a',
        parentMessageId: 'a1',
        timestamp: 1001,
      },
      {
        id: 'rb',
        role: 'tool',
        content: '{"success":true,"data":"B"}',
        toolCallId: 'tc-b',
        parentMessageId: 'a1',
        timestamp: 1002,
      },
    ];

    const result = storedMessagesToUIMessages(stored);

    expect(result.map((m) => m.id)).toEqual(['a1_tool_0', 'a1_tool_1']);
    expect(result[0]!.toolCallDisplay!.params).toEqual({ q: 'a' });
    expect(result[0]!.toolCallDisplay!.result).toEqual({ success: true, data: 'A' });
    expect(result[1]!.toolCallDisplay!.params).toEqual({ q: 'b' });
    expect(result[1]!.toolCallDisplay!.result).toEqual({ success: true, data: 'B' });
  });

  it('ignores orphan tool results that have no matching call', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [{ id: 'tc-1', name: 'tabs_query', params: {} }],
      },
      {
        id: 'r1',
        role: 'tool',
        content: '{"success":true}',
        toolCallId: 'tc-1',
        parentMessageId: 'a1',
        timestamp: 1001,
      },
      {
        id: 'ghost',
        role: 'tool',
        content: '{"success":true,"data":"orphan"}',
        toolCallId: 'no-such-call',
        timestamp: 1002,
      },
    ];

    const result = storedMessagesToUIMessages(stored);

    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('a1_tool_0');
    expect(result[0]!.toolCallDisplay!.result).toEqual({ success: true });
  });

  it('leaves result undefined and sets status to unknown when the tool result is genuinely missing', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [{ id: 'tc-1', name: 'tabs_query', params: {} }],
      },
    ];

    const result = storedMessagesToUIMessages(stored);

    expect(result).toHaveLength(1);
    // 不臆测成功/失败：真实结果缺失时 result 保持 undefined，status 显式设为 unknown
    expect(result[0]!.toolCallDisplay!.result).toBeUndefined();
    expect(result[0]!.toolCallDisplay!.status).toBe('unknown');
  });

  it('distinguishes real success, real failure, malformed json, and synthetic unknown', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [
          { id: 'c-ok', name: 'call_ok', params: {} },
          { id: 'c-fail', name: 'call_fail', params: {} },
          { id: 'c-malformed', name: 'call_malformed', params: {} },
          { id: 'c-missing', name: 'call_missing', params: {} },
        ],
      },
      {
        id: 'r-ok',
        role: 'tool',
        content: '{"success":true,"data":"done"}',
        toolCallId: 'c-ok',
        parentMessageId: 'a1',
        timestamp: 1001,
      },
      {
        id: 'r-fail',
        role: 'tool',
        content: '{"success":false,"error":"element not found"}',
        toolCallId: 'c-fail',
        parentMessageId: 'a1',
        timestamp: 1002,
      },
      {
        id: 'r-malformed',
        role: 'tool',
        content: 'Internal Error: unexpected crash',
        toolCallId: 'c-malformed',
        parentMessageId: 'a1',
        timestamp: 1003,
      },
    ];

    const result = storedMessagesToUIMessages(stored);

    expect(result).toHaveLength(4);

    // 0: real success
    expect(result[0]!.id).toBe('a1_tool_0');
    expect(result[0]!.toolCallDisplay!.status).toBe('success');
    expect(result[0]!.toolCallDisplay!.result).toEqual({ success: true, data: 'done' });

    // 1: real error
    expect(result[1]!.id).toBe('a1_tool_1');
    expect(result[1]!.toolCallDisplay!.status).toBe('error');
    expect(result[1]!.toolCallDisplay!.result).toEqual({
      success: false,
      error: 'element not found',
    });

    // 2: malformed json -> real error fallback
    expect(result[2]!.id).toBe('a1_tool_2');
    expect(result[2]!.toolCallDisplay!.status).toBe('error');
    expect(result[2]!.toolCallDisplay!.result).toEqual({
      success: false,
      error: 'Internal Error: unexpected crash',
    });

    // 3: missing result -> unknown, result stays undefined
    expect(result[3]!.id).toBe('a1_tool_3');
    expect(result[3]!.toolCallDisplay!.status).toBe('unknown');
    expect(result[3]!.toolCallDisplay!.result).toBeUndefined();
  });

  it('handles repeated toolCallId with mixed outcomes (success vs unknown)', () => {
    const stored: StoredMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: 1000,
        toolCalls: [{ id: 'dup-id', name: 'tabs_query', params: { round: 1 } }],
      },
      {
        id: 'r1',
        role: 'tool',
        content: '{"success":true,"data":"ok"}',
        toolCallId: 'dup-id',
        parentMessageId: 'a1',
        timestamp: 1001,
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        timestamp: 2000,
        toolCalls: [{ id: 'dup-id', name: 'tabs_query', params: { round: 2 } }],
      },
      // a2 has no tool result row, simulate missing result
    ];

    const result = storedMessagesToUIMessages(stored);

    expect(result).toHaveLength(2);
    expect(result[0]!.id).toBe('a1_tool_0');
    expect(result[0]!.toolCallDisplay!.status).toBe('success');
    expect(result[0]!.toolCallDisplay!.result).toEqual({ success: true, data: 'ok' });

    expect(result[1]!.id).toBe('a2_tool_0');
    expect(result[1]!.toolCallDisplay!.status).toBe('unknown');
    expect(result[1]!.toolCallDisplay!.result).toBeUndefined();
  });
});

describe('storedMessagesToUIMessages 运行摘要', () => {
  const runSummary = {
    steps: 2,
    durationMs: 1200,
    toolCalls: 1,
    failures: 0,
    changes: 1,
    handovers: 0,
    outcome: 'complete' as const,
    timeline: [
      { toolName: 'bookmark_add', riskLevel: 'medium' as const, status: 'success' as const },
    ],
  };

  it('最终纯文本 assistant 消息携带 runSummary', () => {
    const result = storedMessagesToUIMessages([
      { id: 'assistant-1', role: 'assistant', content: '完成', runSummary, timestamp: 1 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.runSummary).toEqual(runSummary);
  });

  it('内容为空但有 runSummary 时仍生成可渲染消息', () => {
    const result = storedMessagesToUIMessages([
      { id: 'assistant-2', role: 'assistant', content: '', runSummary, timestamp: 2 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.content).toBe('');
    expect(result[0]!.runSummary).toEqual(runSummary);
  });

  it('没有 runSummary 的历史消息保持 undefined', () => {
    const result = storedMessagesToUIMessages([
      { id: 'assistant-3', role: 'assistant', content: '旧回复', timestamp: 3 },
    ]);
    expect(result[0]!.runSummary).toBeUndefined();
  });
});

describe('storedMessagesToUIMessages 运行中断片段', () => {
  it('保留已知片段并按运行状态映射流式/中断标记', () => {
    const interrupted = storedMessagesToUIMessages([
      {
        id: 'draft-1',
        role: 'assistant',
        content: '已知片段',
        timestamp: 1,
        runId: 'run-1',
        runStatus: 'interrupted',
      },
    ]);
    expect(interrupted[0]).toMatchObject({
      id: 'draft-1',
      content: '已知片段',
      runStatus: 'interrupted',
      status: 'complete',
    });

    const unknown = storedMessagesToUIMessages([
      {
        id: 'draft-2',
        role: 'assistant',
        content: '片段',
        timestamp: 2,
        runId: 'run-2',
        runStatus: 'resultUnknown',
      },
    ]);
    expect(unknown[0]?.runStatus).toBe('resultUnknown');

    const streaming = storedMessagesToUIMessages([
      {
        id: 'draft-3',
        role: 'assistant',
        content: '生成中',
        timestamp: 3,
        runId: 'run-3',
        runStatus: 'streaming',
      },
    ]);
    expect(streaming[0]).toMatchObject({ status: 'streaming', runStatus: 'streaming' });
  });

  it('旧记录没有 runStatus 时按正常完成消息处理', () => {
    const result = storedMessagesToUIMessages([
      { id: 'old', role: 'assistant', content: '旧回复', timestamp: 1 },
    ]);
    expect(result[0]).toMatchObject({ status: 'complete' });
    expect(result[0]?.runStatus).toBeUndefined();
  });
});

import { describe, it, expect } from 'vitest';
import {
  extractTabClassificationPlan,
  isTabClassificationPlan,
  tabClassificationPreviewId,
  type TabClassificationPlan,
} from '@/shared/types/tab-classification';
import { AGENT_RUN_PROTOCOL, isAgentRunClientCommand } from '@/shared/agent-run';

const VALID_PLAN: TabClassificationPlan = {
  windowId: 7,
  categories: ['工作'],
  groups: [],
  unclassified: [],
  failed: [],
  skipped: { pinned: 0, grouped: 0 },
  sentFields: ['hostname', 'title'],
};

describe('tab-classification 类型守卫与预览 ID', () => {
  it('isTabClassificationPlan 拒绝空值、非对象与非法 skipped', () => {
    expect(isTabClassificationPlan(null)).toBe(false);
    expect(isTabClassificationPlan(undefined)).toBe(false);
    expect(isTabClassificationPlan('plan')).toBe(false);
    expect(isTabClassificationPlan({ ...VALID_PLAN, skipped: null })).toBe(false);
    expect(isTabClassificationPlan(VALID_PLAN)).toBe(true);
  });

  it('isTabClassificationPlan 校验分组/标签/跳过字段的嵌套结构', () => {
    const validGroup = {
      category: '工作',
      color: 'blue',
      tabIds: [1],
      tabs: [{ id: 1, title: '周报', hostname: 'docs.example.com' }],
    };
    const base = { ...VALID_PLAN, groups: [validGroup] };
    expect(isTabClassificationPlan(base)).toBe(true);

    expect(
      isTabClassificationPlan({ ...base, groups: [{ ...validGroup, color: 'magenta' }] }),
    ).toBe(false);
    expect(isTabClassificationPlan({ ...base, groups: [{ ...validGroup, tabIds: ['1'] }] })).toBe(
      false,
    );
    expect(
      isTabClassificationPlan({
        ...base,
        groups: [{ ...validGroup, tabs: [{ id: 1, title: 'x' }] }],
      }),
    ).toBe(false);
    expect(
      isTabClassificationPlan({
        ...base,
        unclassified: [{ id: 2, title: 'x', hostname: 'a.com', reason: 'other' }],
      }),
    ).toBe(false);
    expect(
      isTabClassificationPlan({
        ...base,
        failed: [{ id: 3, reason: 'unknown' }],
      }),
    ).toBe(false);
    expect(isTabClassificationPlan({ ...base, failed: [{ id: 3, reason: 'timeout' }] })).toBe(true);
    expect(isTabClassificationPlan({ ...base, skipped: { pinned: 1 } })).toBe(false);
    expect(
      isTabClassificationPlan({ ...base, skipped: { pinned: 0, grouped: 0, missing: 'x' } }),
    ).toBe(false);
    expect(isTabClassificationPlan({ ...base, sentFields: ['hostname'] })).toBe(false);
  });

  it('extractTabClassificationPlan 对失败/缺失结果返回 undefined', () => {
    expect(extractTabClassificationPlan(undefined)).toBeUndefined();
    expect(extractTabClassificationPlan({ success: false, data: VALID_PLAN })).toBeUndefined();
    expect(extractTabClassificationPlan({ success: true, data: { nope: true } })).toBeUndefined();
    expect(extractTabClassificationPlan({ success: true, data: VALID_PLAN })).toBe(VALID_PLAN);
  });

  it('tabClassificationPreviewId 有 toolCallId 时派生稳定 ID，否则生成 UUID', () => {
    expect(tabClassificationPreviewId('call-1')).toBe('tab-classify:call-1');
    const generated = tabClassificationPreviewId();
    expect(generated).toMatch(/^[0-9a-f-]{36}$/i);
  });
});

describe('agent-run 协议校验整理预览命令', () => {
  const base = {
    protocol: AGENT_RUN_PROTOCOL,
    requestId: 'req-1',
    conversationId: 'conv-1',
    messageId: 'msg-1',
  };

  it('applyTabClassification 接受缺省 runId 与合法 runId，拒绝非法 runId', () => {
    expect(isAgentRunClientCommand({ ...base, type: 'applyTabClassification' })).toBe(true);
    expect(
      isAgentRunClientCommand({ ...base, type: 'applyTabClassification', runId: 'run-1' }),
    ).toBe(true);
    expect(isAgentRunClientCommand({ ...base, type: 'applyTabClassification', runId: '' })).toBe(
      false,
    );
    expect(isAgentRunClientCommand({ ...base, type: 'applyTabClassification', runId: 123 })).toBe(
      false,
    );
  });

  it('dismissTabClassification 接受缺省 runId，拒绝非法 runId', () => {
    expect(isAgentRunClientCommand({ ...base, type: 'dismissTabClassification' })).toBe(true);
    expect(
      isAgentRunClientCommand({ ...base, type: 'dismissTabClassification', runId: 'run-1' }),
    ).toBe(true);
    expect(isAgentRunClientCommand({ ...base, type: 'dismissTabClassification', runId: 123 })).toBe(
      false,
    );
  });
});

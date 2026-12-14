import { describe, expect, it } from 'vitest';
import {
  AGENT_RUN_RECORD_VERSION,
  isAgentRunHostMessage,
  classifyLostRunOutcome,
  isActiveRunState,
  isAgentRunClientCommand,
  normalizeAgentRunRecord,
} from '../agent-run';

describe('Agent 运行协议', () => {
  it('规范化持久化运行记录：只接受最小低敏字段', () => {
    const record = {
      version: AGENT_RUN_RECORD_VERSION,
      runId: 'run-1',
      conversationId: 'conv-1',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
      pendingSideEffect: 'write',
    };
    expect(normalizeAgentRunRecord(record)).toEqual(record);
  });

  it('旧版本/损坏/多余字段的记录按无记录或丢弃未知字段处理', () => {
    expect(normalizeAgentRunRecord(null)).toBeNull();
    expect(normalizeAgentRunRecord({ version: 0, runId: 'r', conversationId: 'c' })).toBeNull();
    expect(
      normalizeAgentRunRecord({
        version: AGENT_RUN_RECORD_VERSION,
        runId: '',
        conversationId: 'c',
        status: 'running',
        startedAt: 1,
        updatedAt: 2,
      }),
    ).toBeNull();
    expect(
      normalizeAgentRunRecord({
        version: AGENT_RUN_RECORD_VERSION,
        runId: 'r',
        conversationId: 'c',
        status: 'unknown-state',
        startedAt: 1,
        updatedAt: 2,
      }),
    ).toBeNull();
    expect(
      normalizeAgentRunRecord({
        version: AGENT_RUN_RECORD_VERSION,
        runId: 'r',
        conversationId: 'c',
        status: 'running',
        startedAt: 1,
        updatedAt: 2,
        pendingSideEffect: 'bogus',
      }),
    ).toBeNull();
    // 即使旧数据混入消息正文/凭据字段，规范化后也不会保留
    expect(
      normalizeAgentRunRecord({
        version: AGENT_RUN_RECORD_VERSION,
        runId: 'r',
        conversationId: 'c',
        status: 'idle',
        startedAt: 1,
        updatedAt: 2,
        content: 'sensitive',
        apiKey: 'secret',
      }),
    ).toEqual({
      version: AGENT_RUN_RECORD_VERSION,
      runId: 'r',
      conversationId: 'c',
      status: 'idle',
      startedAt: 1,
      updatedAt: 2,
    });
  });

  it('执行者丢失时按副作用分类中断/结果未知', () => {
    expect(classifyLostRunOutcome({})).toBe('interrupted');
    expect(classifyLostRunOutcome({ pendingSideEffect: 'none' })).toBe('interrupted');
    expect(classifyLostRunOutcome({ pendingSideEffect: 'navigation' })).toBe('interrupted');
    expect(classifyLostRunOutcome({ pendingSideEffect: 'write' })).toBe('resultUnknown');
    expect(classifyLostRunOutcome({ pendingSideEffect: 'destructive' })).toBe('resultUnknown');
  });

  it('区分活动运行状态与终态', () => {
    expect(isActiveRunState('running')).toBe(true);
    expect(isActiveRunState('waitingConfirmation')).toBe(true);
    expect(isActiveRunState('waitingHandover')).toBe(true);
    expect(isActiveRunState('planReview')).toBe(true);
    expect(isActiveRunState('idle')).toBe(false);
    expect(isActiveRunState('aborted')).toBe(false);
    expect(isActiveRunState('interrupted')).toBe(false);
    expect(isActiveRunState('resultUnknown')).toBe(false);
  });

  it('只接受协议内、带请求 ID 的客户端命令', () => {
    expect(
      isAgentRunClientCommand({
        protocol: 'agent-run',
        type: 'attach',
        requestId: 'r1',
        conversationId: 'conv-1',
      }),
    ).toBe(true);
    expect(
      isAgentRunClientCommand({
        protocol: 'other',
        type: 'attach',
        requestId: 'r1',
        conversationId: 'conv-1',
      }),
    ).toBe(false);
    expect(
      isAgentRunClientCommand({
        protocol: 'agent-run',
        type: 'attach',
        conversationId: 'conv-1',
      }),
    ).toBe(false);
    expect(
      isAgentRunClientCommand({
        protocol: 'agent-run',
        type: 'resolveConfirm',
        requestId: 'r2',
        conversationId: 'c',
        runId: 'run',
        pendingRequestId: 'pending-1',
        decision: 'approve',
      }),
    ).toBe(true);
    expect(
      isAgentRunClientCommand({
        protocol: 'agent-run',
        type: 'unknown',
        requestId: 'r3',
      }),
    ).toBe(false);
  });
});

describe('Agent 运行协议补充校验', () => {
  it('拒绝非有限时间戳与非法副作用，保留合法旧字段兼容', () => {
    const base = {
      version: AGENT_RUN_RECORD_VERSION,
      runId: 'run-1',
      conversationId: 'conv-1',
      status: 'running',
      startedAt: 1,
      updatedAt: 2,
    };
    expect(normalizeAgentRunRecord({ ...base, startedAt: Number.NaN })).toBeNull();
    expect(normalizeAgentRunRecord({ ...base, updatedAt: Infinity })).toBeNull();
    expect(normalizeAgentRunRecord({ ...base, pendingSideEffect: 'none' })).toEqual({
      ...base,
      pendingSideEffect: 'none',
    });
  });

  it('校验全部客户端命令形状', () => {
    const base = { protocol: 'agent-run', requestId: 'r1' };
    const valid = [
      { ...base, type: 'abort', conversationId: 'c1' },
      { ...base, type: 'abort', conversationId: 'c1', runId: 'run' },
      {
        ...base,
        type: 'takeControl',
        conversationId: 'c1',
        runId: 'run',
        expectedEpoch: 2,
      },
      { ...base, type: 'closeWorkspaceTabs', conversationId: 'c1' },
      { ...base, type: 'collapseWorkspaceGroup', conversationId: 'c1' },
      {
        ...base,
        type: 'resolveConfirm',
        conversationId: 'c1',
        runId: 'run',
        pendingRequestId: 'pending-1',
        decision: 'approve',
      },
      {
        ...base,
        type: 'resolveDataGrant',
        conversationId: 'c1',
        runId: 'run',
        pendingRequestId: 'pending-2',
        scope: 'once',
      },
      {
        ...base,
        type: 'resolveHandover',
        conversationId: 'c1',
        runId: 'run',
        pendingRequestId: 'pending-3',
        outcome: 'completed',
      },
      { ...base, type: 'setApprovedPlan', conversationId: 'c1', plan: null },
      { ...base, type: 'setApprovedPlan', conversationId: 'c1', plan: { id: 'p1' } },
      { ...base, type: 'setApprovedPlan', conversationId: 'c1', runId: 'run', plan: null },
      { ...base, type: 'focusHandoverTab', request: { reason: 'login' } },
      { ...base, type: 'openSource', source: { ref: 1, url: 'https://a.test' } },
      { ...base, type: 'restoreWorkspace', conversationId: 'c1' },
      { ...base, type: 'attach', conversationId: null },
      { ...base, type: 'attach' },
    ];
    for (const cmd of valid) expect(isAgentRunClientCommand(cmd)).toBe(true);

    const invalid = [
      null,
      {},
      { ...base, protocol: 'wrong', type: 'abort', conversationId: 'c1' },
      { ...base, type: 123 },
      { ...base, type: 'abort', conversationId: '' },
      { ...base, type: 'abort', conversationId: 'c1', runId: '' },
      { ...base, type: 'takeControl', conversationId: '' },
      { ...base, type: 'takeControl', conversationId: 'c1' },
      { ...base, type: 'takeControl', conversationId: 'c1', runId: 'run' },
      { ...base, type: 'takeControl', conversationId: 'c1', expectedEpoch: 1 },
      { ...base, type: 'takeControl', conversationId: 'c1', runId: '', expectedEpoch: 1 },
      { ...base, type: 'takeControl', conversationId: 'c1', runId: 'run', expectedEpoch: -1 },
      { ...base, type: 'takeControl', conversationId: 'c1', runId: 'run', expectedEpoch: 1.5 },
      { ...base, type: 'takeControl', conversationId: 'c1', runId: 'run', expectedEpoch: '1' },
      {
        ...base,
        type: 'resolveConfirm',
        conversationId: 'c1',
        runId: 'run',
        decision: 'approve',
      },
      {
        ...base,
        type: 'resolveDataGrant',
        conversationId: 'c1',
        runId: 'run',
        scope: 'once',
      },
      {
        ...base,
        type: 'resolveHandover',
        conversationId: 'c1',
        runId: 'run',
        outcome: 'completed',
      },
      {
        ...base,
        type: 'resolveConfirm',
        conversationId: 'c1',
        runId: 'run',
        pendingRequestId: '',
        decision: 'approve',
      },
      { ...base, type: 'setApprovedPlan', conversationId: 'c1', plan: 'bad' },
      { ...base, type: 'setApprovedPlan', conversationId: 'c1', runId: '', plan: null },
      { ...base, type: 'focusHandoverTab', request: 'bad' },
      { ...base, type: 'openSource', source: 'bad' },
      { ...base, type: 'restoreWorkspace', conversationId: '' },
      { ...base, type: 'attach', conversationId: '' },
      { ...base, type: 'start', payload: 'bad' },
    ];
    for (const cmd of invalid) expect(isAgentRunClientCommand(cmd)).toBe(false);
  });

  it('宿主消息校验要求协议标识与字符串类型', () => {
    expect(isAgentRunHostMessage(null)).toBe(false);
    expect(isAgentRunHostMessage({})).toBe(false);
    expect(isAgentRunHostMessage({ protocol: 'agent-run', type: 'hello' })).toBe(true);
    expect(isAgentRunHostMessage({ protocol: 'agent-run', type: 1 })).toBe(false);
  });
});

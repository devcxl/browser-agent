import { describe, expect, it, vi } from 'vitest';
import { persistStepMessages, recordStepToolCalls } from '../step-persistence';
import type { IConversationManager, StoredMessage } from '@/shared/types/conversation';
import type {
  TabClassificationPlan,
  TabClassificationPreview,
} from '@/shared/types/tab-classification';

function makeManager() {
  const addMessages = vi.fn(async () => undefined);
  const get = vi.fn(async () => undefined);
  return {
    addMessages,
    get,
    manager: { addMessages, get } as unknown as IConversationManager,
  };
}

const plan: TabClassificationPlan = {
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
};

describe('persistStepMessages：整理预览消息', () => {
  it('tab_classify 成功方案附带 proposed 预览，ID 由 toolCallId 派生且 content 不重复保存方案', async () => {
    const { addMessages, manager } = makeManager();
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'tab_classify', input: {} }],
      toolResults: [{ toolCallId: 'tc-1', output: { success: true, data: plan } }],
    });

    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const resultRow = rows.find((row) => row.toolCallId === 'tc-1')!;
    expect(resultRow.id).toBe('tab-classify:tc-1');
    expect(resultRow.tabClassification).toMatchObject({
      id: 'tab-classify:tc-1',
      status: 'proposed',
      plan,
    });
    expect(resultRow.plan).toBeUndefined();
    const content = JSON.parse(resultRow.content);
    expect(content).toMatchObject({
      success: true,
      data: { previewId: 'tab-classify:tc-1', windowId: 7, groupCount: 1 },
    });
    expect(resultRow.content).not.toContain('docs.example.com');
  });

  it('落库前宿主已完成的应用状态与结果被保留', async () => {
    const { addMessages, get, manager } = makeManager();
    const applied: TabClassificationPreview = {
      id: 'tab-classify:tc-1',
      plan,
      status: 'partially-applied',
      result: {
        windowId: 7,
        groups: [
          {
            category: '工作',
            color: 'blue',
            status: 'failed',
            reused: false,
            appliedTabIds: [],
            skippedTabs: [],
            error: 'group failed',
          },
        ],
      },
      updatedAt: 5,
    };
    get.mockResolvedValueOnce({
      messages: [{ id: applied.id, tabClassification: applied }],
    } as never);

    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-1', toolName: 'tab_classify', input: {} }],
      toolResults: [{ toolCallId: 'tc-1', output: { success: true, data: plan } }],
    });

    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const resultRow = rows.find((row) => row.toolCallId === 'tc-1')!;
    expect(resultRow.tabClassification).toEqual(applied);
  });

  it('无方案的成功结果与失败结果不附带预览', async () => {
    const { addMessages, manager } = makeManager();
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [
        { toolCallId: 'tc-empty', toolName: 'tab_classify', input: {} },
        { toolCallId: 'tc-fail', toolName: 'tab_classify', input: {} },
      ],
      toolResults: [
        {
          toolCallId: 'tc-empty',
          output: { success: true, data: { message: '没有可分类的标签页' } },
        },
        { toolCallId: 'tc-fail', output: { success: false, error: '所有标签页分类失败' } },
      ],
    });

    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    expect(rows.find((row) => row.toolCallId === 'tc-empty')!.tabClassification).toBeUndefined();
    expect(rows.find((row) => row.toolCallId === 'tc-fail')!.tabClassification).toBeUndefined();
  });
});

describe('step-persistence 分支边界（#548）', () => {
  it('空或缺失 toolCalls 时不写入任何消息', async () => {
    const { addMessages, manager } = makeManager();
    await persistStepMessages(manager, 'conv-1', {});
    await persistStepMessages(manager, 'conv-1', { toolCalls: [] });
    expect(addMessages).not.toHaveBeenCalled();
  });

  it('recordStepToolCalls 容忍缺失 toolCalls 与非对象 input', () => {
    const records: Array<{ params: Record<string, unknown>; toolCallId: string }> = [];
    recordStepToolCalls({}, records as never);
    expect(records).toHaveLength(0);

    recordStepToolCalls(
      { toolCalls: [{ toolCallId: 't1', toolName: 'x', input: null }] },
      records as never,
    );
    expect(records[0]).toMatchObject({ toolCallId: 't1', params: {} });
  });

  it('tab_classify 结果带 sensitivity 时 content 保留 sensitivity', async () => {
    const { addMessages, manager } = makeManager();
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-s', toolName: 'tab_classify', input: {} }],
      toolResults: [
        { toolCallId: 'tc-s', output: { success: true, data: plan, sensitivity: 'sensitive' } },
      ],
    });
    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const row = rows.find((item) => item.toolCallId === 'tc-s')!;
    expect(JSON.parse(row.content)).toMatchObject({ sensitivity: 'sensitive' });
  });

  it('已存在 proposed 预览时采用新生成的 proposed 预览', async () => {
    const { addMessages, get, manager } = makeManager();
    get.mockResolvedValueOnce({
      messages: [
        {
          id: 'tab-classify:tc-p',
          tabClassification: {
            id: 'tab-classify:tc-p',
            plan,
            status: 'proposed',
            createdAt: 1,
            updatedAt: 1,
          },
        },
      ],
    } as never);
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-p', toolName: 'tab_classify', input: {} }],
      toolResults: [{ toolCallId: 'tc-p', output: { success: true, data: plan } }],
    });
    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    expect(rows.find((item) => item.toolCallId === 'tc-p')!.tabClassification).toMatchObject({
      status: 'proposed',
    });
  });

  it('计划结果带 sensitivity 且 step 无 tool 时保留 sensitivity 并省略 tool', async () => {
    const { addMessages, manager } = makeManager();
    const planData = {
      id: 'plan-2',
      goal: '整理',
      sites: ['example.com'],
      allowedTools: [],
      steps: [{ description: '直接执行', sideEffect: 'none' }],
      expectedChanges: ['无'],
      status: 'proposed',
      createdAt: 1,
    };
    await persistStepMessages(manager, 'conv-1', {
      toolCalls: [{ toolCallId: 'tc-plan', toolName: 'task_propose_plan', input: {} }],
      toolResults: [
        {
          toolCallId: 'tc-plan',
          output: { success: true, data: { plan: planData }, sensitivity: 'sensitive' },
        },
      ],
    });
    const rows = (addMessages.mock.calls[0] as unknown as [string, StoredMessage[]])[1]!;
    const row = rows.find((item) => item.toolCallId === 'tc-plan')!;
    const content = JSON.parse(row.content);
    expect(content).toMatchObject({ sensitivity: 'sensitive' });
    expect(content.data.steps[0]).not.toHaveProperty('tool');
  });
});

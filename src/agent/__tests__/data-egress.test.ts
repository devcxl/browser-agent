import { describe, it, expect } from 'vitest';
import type { Conversation, StoredMessage } from '@/shared/types/conversation';
import type { SensitivityLevel } from '@/shared/types/tool';
import { collectConversationSensitivity, DataEgressBlockedError } from '../data-egress';

function conversation(
  messages: StoredMessage[],
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id: 'c1',
    title: 'test',
    titleGenerated: true,
    createdAt: 1,
    updatedAt: 1,
    messages,
    ...overrides,
  };
}

const resolveTool = (name: string): SensitivityLevel | undefined => {
  if (name === 'page_read') return 'sensitive';
  if (name === 'tabs_query') return 'low';
  return undefined;
};

function toolCall(name: string, id = 'c1'): StoredMessage {
  return {
    id: 'a1',
    role: 'assistant',
    content: '',
    toolCalls: [{ id, name, params: {} }],
  };
}

function toolResult(content: unknown, id = 'c1', overrides: Partial<StoredMessage> = {}) {
  return {
    id: 't1',
    role: 'tool' as const,
    toolCallId: id,
    content: JSON.stringify(content),
    ...overrides,
  };
}

describe('collectConversationSensitivity', () => {
  it('没有摘要与工具结果时是 low', () => {
    expect(collectConversationSensitivity(conversation([]), resolveTool)).toBe('low');
  });

  it('使用工具消息上显式的 sensitivity', () => {
    const conv = conversation([
      toolCall('tabs_query'),
      toolResult({ success: true, data: {} }, 'c1', { sensitivity: 'sensitive' }),
    ]);
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('sensitive');
  });

  it('从结果 JSON 的 sensitivity 字段取值', () => {
    const conv = conversation([
      toolCall('tabs_query'),
      toolResult({ success: true, data: {}, sensitivity: 'critical' }),
    ]);
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('critical');
  });

  it('从结果 JSON 的 sensitivityMap 取最高值', () => {
    const conv = conversation([
      toolCall('tabs_query'),
      toolResult({
        success: true,
        data: { url: 'x', text: 'y' },
        sensitivityMap: { url: 'low', text: 'sensitive' },
      }),
    ]);
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('sensitive');
  });

  it('回退到工具定义的 resultSensitivity', () => {
    const conv = conversation([toolCall('page_read'), toolResult({ success: true, data: {} })]);
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('sensitive');
  });

  it('无法解析的旧工具行按 sensitive 处理', () => {
    const conv = conversation([
      { id: 't1', role: 'tool', toolCallId: 'unknown-call', content: 'not-json' },
    ]);
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('sensitive');
  });

  it('失败的工具结果不提升敏感级', () => {
    const conv = conversation([
      toolCall('page_read'),
      toolResult({ success: false, error: 'failed' }, 'c1', { sensitivity: 'critical' }),
    ]);
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('low');
  });

  it('旧摘要缺失 summarySensitivity 时按 sensitive 处理', () => {
    const conv = conversation([], { summary: '旧摘要' });
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('sensitive');
  });

  it('使用摘要的 summarySensitivity', () => {
    const conv = conversation([], { summary: '摘要', summarySensitivity: 'critical' });
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('critical');
  });

  it('取摘要与工具结果中的最高级', () => {
    const conv = conversation(
      [toolCall('page_read'), toolResult({ success: true, data: {}, sensitivity: 'critical' })],
      { summary: '摘要', summarySensitivity: 'sensitive' },
    );
    expect(collectConversationSensitivity(conv, resolveTool)).toBe('critical');
  });
});

describe('DataEgressBlockedError', () => {
  it('保留错误名称与消息', () => {
    const error = new DataEgressBlockedError('blocked');
    expect(error.name).toBe('DataEgressBlockedError');
    expect(error.message).toBe('blocked');
    expect(error).toBeInstanceOf(Error);
  });
});

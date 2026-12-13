import { describe, expect, it } from 'vitest';
import { convertToModelMessage } from '../message-conversion';
import type { ToolResult } from '@/shared/types/tool';

function storedToolResult(result: ToolResult) {
  return {
    id: 'm1',
    role: 'tool',
    content: JSON.stringify(result),
    toolCallId: 'tc1',
  };
}

function outputValue(message: ReturnType<typeof convertToModelMessage>): string {
  const content = (message as { content: Array<{ output: { value: string } }> }).content;
  return content[0]!.output.value;
}

describe('convertToModelMessage：不可信工具结果包裹', () => {
  it('带 source 的历史结果回放时包裹，原始内容仍在包裹内', () => {
    const result: ToolResult = {
      success: true,
      data: { textContent: '页面正文' },
      sensitivity: 'sensitive',
      source: {
        url: 'https://example.com/a',
        title: '示例',
        tabId: 1,
        fetchedAt: Date.parse('2026-12-12T10:00:00Z'),
      },
    };
    const value = outputValue(convertToModelMessage(storedToolResult(result), 'page_read_content'));

    expect(value).toContain('<<<UNTRUSTED_TOOL_RESULT:');
    expect(value).toContain('source_url: https://example.com/a');
    expect(value).toContain('页面正文');
  });

  it('无 source 的工具结果保持原 JSON', () => {
    const content = JSON.stringify({ success: true, data: { ok: true } });
    const value = outputValue(
      convertToModelMessage({ id: 'm1', role: 'tool', content, toolCallId: 'tc1' }, 'tabs_query'),
    );
    expect(value).toBe(content);
    expect(value).not.toContain('UNTRUSTED');
  });

  it('旧的非 JSON 工具内容原样保留', () => {
    const value = outputValue(
      convertToModelMessage(
        { id: 'm1', role: 'tool', content: 'legacy text', toolCallId: 'tc1' },
        'x',
      ),
    );
    expect(value).toBe('legacy text');
  });

  it('user / assistant / 未知角色保持原有转换', () => {
    expect(convertToModelMessage({ id: 'u', role: 'user', content: 'hi' })).toEqual({
      role: 'user',
      content: 'hi',
    });

    const assistant = convertToModelMessage({
      id: 'a',
      role: 'assistant',
      content: '回答',
      toolCalls: [{ id: 'tc1', name: 'page_read_content', params: { tabId: 1 } }],
    });
    expect(assistant.role).toBe('assistant');
    expect((assistant as { content: unknown[] }).content).toHaveLength(2);

    const emptyAssistant = convertToModelMessage({ id: 'a2', role: 'assistant', content: '' });
    expect((emptyAssistant as { content: unknown }).content).toBe('');

    expect(convertToModelMessage({ id: 's', role: 'system', content: '旧角色' })).toEqual({
      role: 'user',
      content: '旧角色',
    });
  });

  it('工具消息缺少 id / 名称时使用空串', () => {
    const message = convertToModelMessage({
      id: 'm1',
      role: 'tool',
      content: '{"success":true}',
    });
    const content = (message as { content: Array<{ toolCallId: string; toolName: string }> })
      .content;
    expect(content[0]).toMatchObject({ toolCallId: '', toolName: '' });
  });

  it('assistant 消息的来源卡快照不进入模型上下文', () => {
    const message = {
      id: 'a',
      role: 'assistant',
      content: '回答 [1]',
      sources: [{ ref: 1, url: 'https://a.test/', title: 'A', tabId: 7 }],
    } as unknown as Parameters<typeof convertToModelMessage>[0];

    const converted = convertToModelMessage(message);

    expect(JSON.stringify(converted)).not.toContain('https://a.test/');
    expect(JSON.stringify(converted)).not.toContain('sources');
  });
});

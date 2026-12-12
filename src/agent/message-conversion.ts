import type { ModelMessage, ToolModelMessage } from 'ai';
import type { ToolResult } from '@/shared/types/tool';
import { formatUntrustedToolResult } from './untrusted-content';

interface StoredMessageLike {
  id: string;
  role: string;
  content: string;
  toolCalls?: Array<{ id: string; name: string; params: Record<string, unknown> }>;
  toolCallId?: string;
}

/** StoredMessage → AI SDK ModelMessage 转换。未知/旧角色按 user 处理，避免丢历史。 */
export function convertToModelMessage(msg: StoredMessageLike, toolName?: string): ModelMessage {
  switch (msg.role) {
    case 'user':
      return { role: 'user', content: msg.content };
    case 'assistant': {
      const parts: Array<
        | { type: 'text'; text: string }
        | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
      > = [];
      if (msg.content) {
        parts.push({ type: 'text', text: msg.content });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          parts.push({
            type: 'tool-call' as const,
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.params,
          });
        }
      }
      return {
        role: 'assistant',
        content: parts.length > 0 ? parts : msg.content,
      } as ModelMessage;
    }
    case 'tool':
      return {
        role: 'tool',
        content: [
          {
            type: 'tool-result' as const,
            toolCallId: msg.toolCallId ?? '',
            toolName: toolName ?? '',
            output: { type: 'text', value: toolResultForModel(msg.content, toolName ?? '') },
          },
        ],
      } satisfies ToolModelMessage;
    default:
      return { role: 'user', content: msg.content };
  }
}

/**
 * 历史回放时把带 source 的页面结果重新包成不可信内容。
 * 落库内容仍是原始 JSON；只有喂模型的副本被包裹，旧的非 JSON 内容保持原样。
 */
function toolResultForModel(content: string, toolName: string): string {
  try {
    const parsed = JSON.parse(content) as ToolResult;
    if (parsed && typeof parsed === 'object' && parsed.source) {
      return formatUntrustedToolResult(parsed, toolName);
    }
  } catch {
    // 旧数据或非 JSON 工具结果：原样返回
  }
  return content;
}

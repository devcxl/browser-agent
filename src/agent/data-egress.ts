import type { Conversation } from '@/shared/types/conversation';
import type { SensitivityLevel, ToolResult } from '@/shared/types/tool';
import { maxSensitivity, normalizeSensitivity } from '@/shared/policy';

/** 发送时策略拒绝把数据发往当前目的地。 */
export class DataEgressBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataEgressBlockedError';
  }
}

function parseStoredToolResult(content: string): ToolResult | undefined {
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && 'success' in parsed) {
      return parsed as ToolResult;
    }
  } catch {
    // 旧/异常内容按未知处理
  }
  return undefined;
}

function resultSensitivity(result: ToolResult): SensitivityLevel | undefined {
  if (result.success === false) return undefined;
  if (result.sensitivity) return normalizeSensitivity(result.sensitivity);

  let level: SensitivityLevel | undefined;
  for (const value of Object.values(result.sensitivityMap ?? {})) {
    const normalized = normalizeSensitivity(value);
    level = level ? maxSensitivity(level, normalized) : normalized;
  }
  return level;
}

/**
 * 计算会话当前应执行的最高敏感级。
 *
 * - 摘要：显式 `summarySensitivity`；旧摘要缺失标记时按 sensitive 处理；
 * - 工具结果：消息上的 `sensitivity`、结果 JSON 中的 `sensitivity`/`sensitivityMap`，
 *   再回退到工具定义的 `resultSensitivity`；
 * - 仍无法分类的旧工具行按 sensitive 处理；
 * - 用户/助手正文不单独分类，随会话最高级一起处理。
 */
export function collectConversationSensitivity(
  conversation: Pick<Conversation, 'summary' | 'summarySensitivity' | 'messages'>,
  resolveToolSensitivity: (toolName: string) => SensitivityLevel | undefined,
): SensitivityLevel {
  let level: SensitivityLevel = 'low';

  if (conversation.summary) {
    level = maxSensitivity(level, conversation.summarySensitivity ?? 'sensitive');
  }

  const toolNames = new Map<string, string>();
  for (const msg of conversation.messages) {
    for (const toolCall of msg.toolCalls ?? []) {
      toolNames.set(toolCall.id, toolCall.name);
    }
  }

  for (const msg of conversation.messages) {
    if (msg.role !== 'tool') continue;

    const parsed = parseStoredToolResult(msg.content);
    if (parsed?.success === false) continue;

    let messageLevel: SensitivityLevel | undefined = msg.sensitivity
      ? normalizeSensitivity(msg.sensitivity)
      : resultSensitivity(parsed ?? { success: true });

    if (!messageLevel) {
      const toolName = msg.toolCallId ? toolNames.get(msg.toolCallId) : undefined;
      if (toolName) messageLevel = resolveToolSensitivity(toolName);
    }

    level = maxSensitivity(level, messageLevel ?? 'sensitive');
  }

  return level;
}

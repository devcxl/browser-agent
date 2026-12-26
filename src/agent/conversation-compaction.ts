import type { StoredMessage } from '@/shared/types/conversation';
import { estimateTokens } from '@/shared/token-estimate';

const SUMMARY_TRIGGER_RATIO = 0.75;
const SUMMARY_TARGET_RATIO = 0.1;

export function calculateContextBudget(
  contextWindowTokens: number,
  maxOutputTokens: number,
  safetyMargin: number,
) {
  const usableTokens = Math.max(1, contextWindowTokens - Math.max(maxOutputTokens, safetyMargin));
  return {
    usableTokens,
    triggerTokens: Math.floor(usableTokens * SUMMARY_TRIGGER_RATIO),
    targetTokens: Math.floor(usableTokens * SUMMARY_TARGET_RATIO),
  };
}

export function estimateStoredMessagesTokens(messages: StoredMessage[]): number {
  return estimateTokens(JSON.stringify(messages));
}

/** 压缩后需要保留的已激活技能内容（免裁剪）。 */
export interface PreservedSkillActivation {
  name: string;
  source?: string;
  /** 无 path 激活时的技能正文 */
  instructions?: string;
  /** 带 path 读取的资源路径与内容 */
  path?: string;
  content?: string;
}

/**
 * 从被压缩（索引 < endIndex）的历史中提取成功的 skill 工具结果。
 * 同一技能（或同一技能资源路径）只保留最后一次，供压缩后重新注入模型上下文。
 */
export function extractActivatedSkills(
  messages: StoredMessage[],
  endIndex: number,
): PreservedSkillActivation[] {
  const skillCallIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      if (call.name === 'skill') skillCallIds.add(call.id);
    }
  }
  if (skillCallIds.size === 0) return [];

  const limit = Math.max(0, Math.min(endIndex, messages.length));
  const preserved = new Map<string, PreservedSkillActivation>();
  for (let index = 0; index < limit; index++) {
    const message = messages[index]!;
    if (message.role !== 'tool' || !message.toolCallId || !skillCallIds.has(message.toolCallId)) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(message.content);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const result = parsed as { success?: unknown; data?: unknown };
    if (result.success !== true || !result.data || typeof result.data !== 'object') continue;
    const data = result.data as Record<string, unknown>;
    const name = typeof data.activated === 'string' ? data.activated : undefined;
    if (!name) continue;
    const source = typeof data.source === 'string' ? data.source : undefined;
    const path = typeof data.path === 'string' ? data.path : undefined;
    const instructions = typeof data.instructions === 'string' ? data.instructions : undefined;
    const content = typeof data.content === 'string' ? data.content : undefined;
    if (instructions === undefined && !(path && content !== undefined)) continue;
    const entry: PreservedSkillActivation = {
      name,
      ...(source ? { source } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
      ...(path ? { path } : {}),
      ...(content !== undefined ? { content } : {}),
    };
    preserved.set(path ? `${name}\u0000${path}` : name, entry);
  }
  return Array.from(preserved.values());
}

export function selectSummaryCutoff(
  messages: StoredMessage[],
  startIndex: number,
  targetTokens: number,
  recentTurnsToKeep: number,
): number | null {
  const userIndexes = messages
    .map((message, index) => ({ message, index }))
    .filter(({ message, index }) => message.role === 'user' && index >= startIndex)
    .map(({ index }) => index);

  if (userIndexes.length <= recentTurnsToKeep) return null;

  const latestCutoff = userIndexes[userIndexes.length - recentTurnsToKeep]!;
  for (const cutoff of userIndexes) {
    if (cutoff <= startIndex) continue;
    if (cutoff > latestCutoff) break;
    if (estimateStoredMessagesTokens(messages.slice(cutoff)) <= targetTokens) {
      return cutoff;
    }
  }

  return latestCutoff > startIndex ? latestCutoff : null;
}

function formatMessage(message: StoredMessage): string {
  const toolCalls = message.toolCalls
    ?.map((call) => `${call.name}(${JSON.stringify(call.params)})`)
    .join(', ');
  const metadata = [
    toolCalls ? `tool_calls=${toolCalls}` : '',
    message.toolCallId ? `tool_call_id=${message.toolCallId}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `[${message.role}${metadata ? ` ${metadata}` : ''}]: ${message.content}`;
}

export function buildSummaryPrompt(messages: StoredMessage[], existingSummary?: string): string {
  return `压缩以下浏览器助手会话，并输出可直接作为后续上下文使用的中文摘要。

必须保留：
- 用户目标、约束、偏好和明确决策
- 已执行工具的名称、关键参数、成功或失败结果
- 标签页、窗口、分组相关的 URL、标题、顺序、标识符和状态变化
- 未完成事项及后续操作所需事实

不要编造，不要省略可能影响后续恢复或反向操作的信息。

## 已有摘要
${existingSummary || '(无)'}

## 待压缩会话
${messages.map(formatMessage).join('\n')}`;
}

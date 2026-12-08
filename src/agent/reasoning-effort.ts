import type { AgentConfig } from '@/shared/types/agent';

/** 项目内 reasoning effort → AI SDK 参数映射（max 对应 xhigh）。 */
export function mapReasoningEffort(
  effort?: AgentConfig['reasoningEffort'],
): 'low' | 'medium' | 'high' | 'xhigh' | undefined {
  if (!effort) return undefined;
  return effort === 'max' ? 'xhigh' : effort;
}

import { pruneMessages } from 'ai';
import type { ModelMessage } from 'ai';
import type { IToolRegistry } from '@/registry/types';
import type { AgentConfig } from '@/shared/types/agent';
import { estimateTokens } from '@/shared/token-estimate';
import { calculateContextBudget } from './conversation-compaction';

export function estimateContextTokens(
  messages: ModelMessage[],
  toolRegistry: IToolRegistry,
): number {
  const tools = toolRegistry.getAllTools().map(({ name, description, schema }) => ({
    name,
    description,
    schema,
  }));
  return estimateTokens(JSON.stringify(messages)) + estimateTokens(JSON.stringify(tools));
}

interface PruneOptions {
  messages: ModelMessage[];
  agentConfig: AgentConfig;
  toolRegistry: IToolRegistry;
  maxOutputTokens?: number;
}

/** 达到 75% 预算时用 AI SDK pruneMessages 裁剪旧工具调用；未达到返回 undefined。 */
export function pruneContextIfNeeded({
  messages,
  agentConfig,
  toolRegistry,
  maxOutputTokens = 0,
}: PruneOptions): ModelMessage[] | undefined {
  const budget = calculateContextBudget(
    agentConfig.contextWindowTokens,
    maxOutputTokens,
    agentConfig.tokenBudgetMargin,
  );
  if (estimateContextTokens(messages, toolRegistry) < budget.triggerTokens) return undefined;
  return pruneMessages({
    messages,
    reasoning: 'all',
    toolCalls: 'none',
    emptyMessages: 'remove',
  });
}

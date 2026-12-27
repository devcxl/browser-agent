import { isLoopFinished } from 'ai';
import type { AgentConfig } from '@/shared/types/agent';
import type { BudgetStop, CircuitBreaker } from './circuit-breaker';
import { logger } from '@/shared/logger';

interface Deps {
  agentConfig: AgentConfig;
  circuitBreaker: CircuitBreaker;
  /** 本次运行的耗时截止时间 */
  getDeadline: () => number;
  /** 缺少计划导致变更动作被拦截的次数 */
  getPlanGateFailures?: () => number;
  /** 记录预算停止原因（只保留首次） */
  setBudgetStop: (stop: BudgetStop) => void;
}

/**
 * 工具循环停止条件：自然收敛 + 步数/耗时硬预算 + 死循环熔断。
 * 硬预算与熔断并存：前者兜住持续产生新步骤的长任务，后者兜住重复/连续失败。
 */
export function createStopConditions({
  agentConfig,
  circuitBreaker,
  getDeadline,
  getPlanGateFailures,
  setBudgetStop,
}: Deps) {
  return [
    // 循环自然收敛：模型不再调用工具时结束
    isLoopFinished(),
    // 缺少计划时变更动作被拦截：最多 2 次重试后停止，要求用户先批准计划
    () => {
      if ((getPlanGateFailures?.() ?? 0) >= 2) {
        setBudgetStop({
          reason: 'plan-required',
          message:
            '需要先提交并批准执行计划才能继续变更操作。请停止当前操作，向用户说明并等待计划审阅。',
        });
        return true;
      }
      return false;
    },
    // 硬预算 1：模型/工具步数上限（agentSettings.maxToolRounds，默认 99）
    ({ steps }: { steps: unknown[] }) => {
      const maxSteps = Math.max(1, agentConfig.maxToolRounds);
      if (steps.length >= maxSteps) {
        setBudgetStop({
          reason: 'max-steps',
          message: `已达到本次任务的最大执行步数（${maxSteps} 步），停止继续调用工具。已完成的操作不会被撤销。`,
        });
        return true;
      }
      return false;
    },
    // 硬预算 2：总耗时上限；避免持续产生不同步骤的长运行无限占用
    () => {
      if (Date.now() >= getDeadline()) {
        setBudgetStop({
          reason: 'max-duration',
          message: '本次任务已达到总耗时上限，停止继续调用工具。已完成的操作不会被撤销。',
        });
        return true;
      }
      return false;
    },
    // 熔断条件：重扫全部 steps，CircuitBreaker 按 toolCallId 去重不会重复计数。
    // 重复调用第 3 次起已由工具层软拦截注入提示，这里在连续第 6 次才真正熔断。
    ({
      steps,
    }: {
      steps: Array<{
        toolCalls?: ReadonlyArray<{ toolCallId: string; toolName: string; input?: unknown }>;
        toolResults?: ReadonlyArray<{ toolCallId: string; output?: unknown }>;
        content?: ReadonlyArray<{ type: string; toolCallId?: string }>;
      }>;
    }) => {
      for (const step of steps) {
        circuitBreaker.recordStep({
          toolCalls: step.toolCalls ?? [],
          toolResults: step.toolResults,
          toolErrors: step.content?.flatMap((part) =>
            part.type === 'tool-error' ? [{ toolCallId: part.toolCallId ?? '' }] : [],
          ),
        });
      }
      const trip = circuitBreaker.tripReason;
      if (trip) {
        logger.warn('[ToolLoopAdapter] 熔断触发', {
          reason: trip.reason,
          toolName: trip.toolName,
        });
      }
      return trip !== null;
    },
  ];
}

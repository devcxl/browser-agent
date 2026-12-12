import { describe, expect, it, vi } from 'vitest';
import { createStopConditions } from '../tool-loop-stop-conditions';
import { CircuitBreaker } from '../circuit-breaker';
import type { AgentConfig } from '@/shared/types/agent';

function makeDeps(planFailures: number) {
  const setBudgetStop = vi.fn();
  const config: AgentConfig = {
    maxToolRounds: 99,
    contextWindowTokens: 128000,
    tokenBudgetMargin: 4096,
  };
  return {
    setBudgetStop,
    conditions: createStopConditions({
      agentConfig: config,
      circuitBreaker: new CircuitBreaker(),
      getDeadline: () => Date.now() + 60_000,
      getPlanGateFailures: () => planFailures,
      setBudgetStop,
    }),
  };
}

describe('createStopConditions 计划门槛', () => {
  it('连续 2 次缺少计划被拦截后停止运行', () => {
    const { conditions, setBudgetStop } = makeDeps(2);
    expect(conditions[1]!({ steps: [] })).toBe(true);
    expect(setBudgetStop).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'plan-required' }),
    );
  });

  it('未达到上限时继续运行', () => {
    const { conditions, setBudgetStop } = makeDeps(1);
    expect(conditions[1]!({ steps: [] })).toBe(false);
    expect(setBudgetStop).not.toHaveBeenCalled();
  });
});

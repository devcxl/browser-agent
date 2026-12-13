import type { RiskLevel, SensitivityLevel } from './tool';

/**
 * 运行摘要：一次 agent 运行结束后从现有记录（工具调用、耗时、token、接管）
 * 派生的低敏回顾数据（F10）。
 *
 * 约束（#396 毕业决策）：
 * - 只允许工具名、风险/敏感级、耗时、成功/失败与低敏目标（title/url/tabId）；
 * - 绝不包含页面正文、工具参数原文或截图；
 * - 不新增持久表，随最终 assistant 消息的可选 metadata 落库。
 */

/** 时间线条目里的低敏目标（来自结果 source 或运行起点标签快照） */
export interface RunSummaryTarget {
  title?: string;
  url?: string;
  tabId?: number;
}

/** 时间线里单个工具调用的低敏摘要 */
export interface RunSummaryTimelineEntry {
  toolName: string;
  /** 工具定义声明的风险级；工具不在注册表时退回调用记录的风险级 */
  riskLevel: RiskLevel;
  status: 'success' | 'failure' | 'unknown';
  /** 工具执行耗时；未计时（计划/接管等元工具）时缺省 */
  durationMs?: number;
  /** 结果的敏感级；结果未产生时缺省 */
  sensitivity?: SensitivityLevel;
  /** 目标标签/页面的低敏标识 */
  target?: RunSummaryTarget;
}

/** 运行结束原因；与 UI 的完成/中止/出错一致 */
export type RunSummaryOutcome = 'complete' | 'aborted' | 'error';

export interface RunSummary {
  /** 模型步骤数（每个 onStepFinish 计一步） */
  steps: number;
  durationMs: number;
  /** 工具调用总数（时间线长度） */
  toolCalls: number;
  /** 真实失败的工具调用数；结果缺失的「未知」不计入 */
  failures: number;
  /** 成功的 write/destructive 调用数 */
  changes: number;
  /** 接管请求次数（含取消/超时） */
  handovers: number;
  outcome: RunSummaryOutcome;
  /** 最后一步的单步 token 用量；缺失时不展示 */
  tokenUsage?: { prompt: number; completion: number };
  timeline: RunSummaryTimelineEntry[];
}

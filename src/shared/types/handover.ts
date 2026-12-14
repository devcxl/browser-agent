import type { RiskLevel, SensitivityLevel, ToolSideEffect } from './tool';

/**
 * F6 接管请求（handover）契约。
 *
 * 模型遇到登录、2FA、验证码、支付确认等不应代做的步骤时，调用
 * `task_request_handover` 请求用户在当前标签页完成；应用暂停工具循环，
 * 用户完成后继续，取消或超时（10 分钟）则结束本次接管。
 *
 * 该元工具不执行任何浏览器动作，也不携带密码/验证码：`instructions`
 * 只是给用户看的普通文本，不会写入日志或持久化敏感内容。
 */

export const TASK_REQUEST_HANDOVER_TOOL_NAME = 'task_request_handover';

/** 接管原因：决定卡片上的标题文案，不改变任何权限。 */
export const HANDOVER_REASONS = ['login', '2fa', 'captcha', 'payment', 'consent', 'other'] as const;

export type HandoverReason = (typeof HANDOVER_REASONS)[number];

/** instructions 的字符上限（按 Unicode 码点计数，不是 UTF-16 长度）。 */
export const HANDOVER_INSTRUCTIONS_MAX_LENGTH = 300;

/** 等待用户完成接管的硬上限；超时后运行恢复并交由模型决定下一步。 */
export const HANDOVER_TIMEOUT_MS = 10 * 60_000;

/**
 * 元工具元数据：与 ToolDefinition 的必填字段同名，但它不是注册表工具。
 * 只用于分类快照与只读模式判定，不授予任何权限。
 */
export const HANDOVER_TOOL_METADATA = {
  name: TASK_REQUEST_HANDOVER_TOOL_NAME,
  riskLevel: 'low' satisfies RiskLevel,
  sideEffect: 'none' satisfies ToolSideEffect,
  siteScoped: false,
  confirmationRequired: false,
  resultSensitivity: 'low' satisfies SensitivityLevel,
} as const;

/** 交给应用层渲染接管卡的最小信息；标题/URL 来自运行起点快照，不发给模型。 */
export interface HandoverRequest {
  /** 宿主为每个待确认请求生成的独立身份；客户端结算时必须回传，避免旧回调命中新请求 */
  pendingRequestId?: string;
  reason: HandoverReason;
  instructions: string;
  tabId?: number;
  windowId?: number;
  tabTitle?: string;
  tabUrl?: string;
}

/** 用户对接管请求的答复。 */
export type HandoverOutcome = 'completed' | 'cancelled';

/**
 * 应用层回调：展示接管卡并等待用户决定。
 * `signal` 在本次接管结束时触发（完成、取消、超时或运行中止），
 * 应用层据此收起卡片，避免超时后卡片悬挂。
 */
export type OnRequestHandover = (
  request: HandoverRequest,
  signal: AbortSignal,
) => Promise<HandoverOutcome>;

/** 结构化失败原因；模型据此决定停止或换路径。 */
export type HandoverFailureReason = 'cancelled' | 'timeout';

/** 工具结果里的接管状态；取消/超时不得继续执行变更类工具。 */
export type HandoverToolStatus =
  { status: 'completed' } | { status: 'failed'; reason: HandoverFailureReason };

export type HandoverValidation =
  { ok: true; request: HandoverRequest } | { ok: false; errors: string[] };

/** 按 Unicode 码点计数，避免 emoji 等字符被算成两个。 */
function countCharacters(value: string): number {
  return Array.from(value).length;
}

export function isHandoverReason(value: unknown): value is HandoverReason {
  return typeof value === 'string' && (HANDOVER_REASONS as readonly string[]).includes(value);
}

/**
 * 校验并归一化模型入参。失败时返回可修正的错误列表，由模型重试；
 * 不做静默截断，避免用户看到被削掉一半的操作说明。
 */
export function normalizeHandoverRequest(input: unknown): HandoverValidation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['参数必须是对象'] };
  }

  const raw = input as Record<string, unknown>;
  const errors: string[] = [];

  const reason = raw.reason;
  if (!isHandoverReason(reason)) {
    errors.push(`reason 必须是 ${HANDOVER_REASONS.join('/')} 之一`);
  }

  const rawInstructions = raw.instructions;
  let instructions = '';
  if (typeof rawInstructions !== 'string' || rawInstructions.trim().length === 0) {
    errors.push('instructions 不能为空');
  } else {
    instructions = rawInstructions.trim();
    if (countCharacters(instructions) > HANDOVER_INSTRUCTIONS_MAX_LENGTH) {
      errors.push(`instructions 不能超过 ${HANDOVER_INSTRUCTIONS_MAX_LENGTH} 字`);
    }
  }

  const tabId = raw.tabId;
  const hasTabId = tabId !== undefined && tabId !== null;
  if (hasTabId) {
    if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId <= 0) {
      errors.push('tabId 必须是正整数');
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    request: {
      reason: reason as HandoverReason,
      instructions,
      ...(hasTabId ? { tabId: tabId as number } : {}),
    },
  };
}

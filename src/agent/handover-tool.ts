import type { Tool as AISdkTool } from 'ai';
import type { ToolResult } from '@/shared/types/tool';
import {
  HANDOVER_INSTRUCTIONS_MAX_LENGTH,
  HANDOVER_REASONS,
  HANDOVER_TIMEOUT_MS,
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  normalizeHandoverRequest,
  type HandoverOutcome,
  type HandoverRequest,
  type HandoverToolStatus,
  type OnRequestHandover,
} from '@/shared/types/handover';
import { jsonSchemaToZod } from '@/shared/json-schema-to-zod';

export interface HandoverToolDeps {
  /** 应用层接管回调；缺失时工具立即返回失败，不暂停运行 */
  getCallback?: () => OnRequestHandover | undefined;
  /** 等待上限，默认 10 分钟 */
  timeoutMs?: number;
  /** 运行中止信号；中止时接管等待随之取消 */
  getAbortSignal?: () => AbortSignal | undefined;
  /** 把模型给的 tabId 解析为运行起点快照中的标签信息（展示与切换用） */
  resolveTarget?: (params: {
    tabId?: number;
  }) => Pick<HandoverRequest, 'tabId' | 'windowId' | 'tabTitle' | 'tabUrl'>;
  /** 等待结束时通知运行层；取消/超时用于关闭后续变更类工具 */
  onSettled?: (status: HandoverToolStatus) => void;
}

/** 与运行层一致的中止语义：AbortError 必须向上传播，不能降级为普通失败。 */
function createAbortError(): Error {
  const error = new Error('接管请求已中止');
  error.name = 'AbortError';
  return error;
}

type WaitOutcome = HandoverOutcome | 'timeout';

/**
 * 等待用户完成接管。三种结束条件：用户答复、超时、运行中止。
 * 无论哪种结束，都会 abort 内部控制信号，让应用层收起接管卡。
 */
function waitForHandover(
  callback: OnRequestHandover,
  request: HandoverRequest,
  timeoutMs: number,
  runSignal: AbortSignal | undefined,
): Promise<WaitOutcome> {
  return new Promise<WaitOutcome>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;

    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      runSignal?.removeEventListener('abort', onRunAbort);
      // 完成/取消/超时后同样触发：应用层据此收起接管卡
      controller.abort();
    };
    const settle = (outcome: WaitOutcome) => {
      if (settled) return;
      cleanup();
      resolve(outcome);
    };
    const onRunAbort = () => {
      if (settled) return;
      cleanup();
      reject(createAbortError());
    };
    const timer = setTimeout(() => settle('timeout'), timeoutMs);

    runSignal?.addEventListener('abort', onRunAbort, { once: true });

    callback(request, controller.signal).then(
      (outcome) => settle(outcome === 'completed' ? 'completed' : 'cancelled'),
      (error: unknown) => {
        if (settled) return;
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * 常驻元工具：遇到登录/2FA/验证码/支付确认等步骤时请求用户接管。
 * 只暂停工具循环并返回结构化结果，不执行任何浏览器动作，也不携带凭据。
 */
export function createTaskRequestHandoverTool(deps: HandoverToolDeps = {}): AISdkTool {
  return {
    description:
      '请求用户在浏览器标签页中完成登录、双因素验证、验证码、支付确认或授权确认等不应由代理代做的步骤（不执行任何浏览器动作）。调用后工具循环会暂停，等待用户点击「我已完成，继续」；用户取消或 10 分钟未完成时返回结构化失败。instructions 只写需要用户做什么，绝不包含或索取密码、验证码等凭据。',
    inputSchema: jsonSchemaToZod({
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          enum: [...HANDOVER_REASONS],
          description: '接管原因：login/2fa/captcha/payment/consent/other',
        },
        instructions: {
          type: 'string',
          description: `给用户看的操作说明（纯文本，最多 ${HANDOVER_INSTRUCTIONS_MAX_LENGTH} 字，不含凭据）`,
        },
        tabId: {
          type: 'number',
          description: '需要用户操作的标签页 ID（可选，默认运行起点绑定的标签页）',
        },
      },
      required: ['reason', 'instructions'],
    }),
    execute: async (input: unknown): Promise<ToolResult> => {
      const validation = normalizeHandoverRequest(input);
      if (!validation.ok) {
        return {
          success: false,
          error: `接管请求无效：${validation.errors.join('；')}`,
          data: { errors: validation.errors },
        };
      }

      const callback = deps.getCallback?.();
      if (!callback) {
        return { success: false, error: '当前运行不支持接管请求' };
      }

      const signal = deps.getAbortSignal?.();
      if (signal?.aborted) throw createAbortError();

      const request: HandoverRequest = {
        ...validation.request,
        ...(deps.resolveTarget?.(validation.request) ?? {}),
      };
      const outcome = await waitForHandover(
        callback,
        request,
        deps.timeoutMs ?? HANDOVER_TIMEOUT_MS,
        signal,
      );

      if (outcome === 'completed') {
        const status: HandoverToolStatus = { status: 'completed' };
        deps.onSettled?.(status);
        return { success: true, data: status };
      }

      const status: HandoverToolStatus = {
        status: 'failed',
        reason: outcome === 'timeout' ? 'timeout' : 'cancelled',
      };
      deps.onSettled?.(status);
      return {
        success: false,
        error:
          outcome === 'timeout'
            ? '等待用户接管超时（10 分钟），接管未完成'
            : '用户取消了本次接管任务',
        data: status,
      };
    },
  } as AISdkTool;
}

export { TASK_REQUEST_HANDOVER_TOOL_NAME };

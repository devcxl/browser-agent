import { describe, it, expect } from 'vitest';
import {
  HANDOVER_INSTRUCTIONS_MAX_LENGTH,
  HANDOVER_REASONS,
  HANDOVER_TIMEOUT_MS,
  HANDOVER_TOOL_METADATA,
  TASK_REQUEST_HANDOVER_TOOL_NAME,
  isHandoverReason,
  normalizeHandoverRequest,
} from '../handover';

describe('接管请求契约', () => {
  it('工具名固定为 task_request_handover', () => {
    expect(TASK_REQUEST_HANDOVER_TOOL_NAME).toBe('task_request_handover');
  });

  it('原因取值固定为 login/2fa/captcha/payment/consent/other', () => {
    expect(HANDOVER_REASONS).toEqual(['login', '2fa', 'captcha', 'payment', 'consent', 'other']);
  });

  it('说明上限 300 字，超时 10 分钟', () => {
    expect(HANDOVER_INSTRUCTIONS_MAX_LENGTH).toBe(300);
    expect(HANDOVER_TIMEOUT_MS).toBe(10 * 60_000);
  });

  it('元数据不执行浏览器动作：none/low/非站点作用', () => {
    expect(HANDOVER_TOOL_METADATA).toEqual({
      name: 'task_request_handover',
      riskLevel: 'low',
      sideEffect: 'none',
      siteScoped: false,
      confirmationRequired: false,
      resultSensitivity: 'low',
    });
  });

  it('isHandoverReason 只接受枚举值', () => {
    expect(isHandoverReason('login')).toBe(true);
    expect(isHandoverReason('other')).toBe(true);
    expect(isHandoverReason('password')).toBe(false);
    expect(isHandoverReason(undefined)).toBe(false);
    expect(isHandoverReason({ reason: 'login' })).toBe(false);
  });

  it('归一化合法请求并去除说明首尾空白', () => {
    const result = normalizeHandoverRequest({
      reason: '2fa',
      instructions: '  请在页面上输入验证码  ',
      tabId: 12,
    });

    expect(result).toEqual({
      ok: true,
      request: { reason: '2fa', instructions: '请在页面上输入验证码', tabId: 12 },
    });
  });

  it('按字符数而不是 UTF-16 单元计算说明长度', () => {
    const emoji = '😀'.repeat(HANDOVER_INSTRUCTIONS_MAX_LENGTH);
    expect(normalizeHandoverRequest({ reason: 'other', instructions: emoji }).ok).toBe(true);
    expect(normalizeHandoverRequest({ reason: 'other', instructions: `${emoji}😀` }).ok).toBe(
      false,
    );
  });

  it('拒绝缺失/非法 reason、空说明与超长说明', () => {
    expect(normalizeHandoverRequest({ instructions: 'x' }).ok).toBe(false);
    expect(normalizeHandoverRequest({ reason: 'password', instructions: 'x' }).ok).toBe(false);
    expect(normalizeHandoverRequest({ reason: 'login', instructions: '   ' }).ok).toBe(false);
    expect(
      normalizeHandoverRequest({
        reason: 'login',
        instructions: 'x'.repeat(HANDOVER_INSTRUCTIONS_MAX_LENGTH + 1),
      }),
    ).toEqual({
      ok: false,
      errors: [expect.stringContaining('300')],
    });
  });

  it('拒绝非正整数 tabId', () => {
    for (const tabId of [0, -1, 1.5, '3']) {
      expect(normalizeHandoverRequest({ reason: 'login', instructions: 'x', tabId }).ok).toBe(
        false,
      );
    }
    expect(normalizeHandoverRequest({ reason: 'login', instructions: 'x', tabId: 3 }).ok).toBe(
      true,
    );
  });

  it('非对象输入返回可修正的错误', () => {
    expect(normalizeHandoverRequest(null)).toEqual({ ok: false, errors: [expect.any(String)] });
    expect(normalizeHandoverRequest('login')).toEqual({
      ok: false,
      errors: [expect.any(String)],
    });
  });
});

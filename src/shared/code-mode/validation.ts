import {
  DEFAULT_CODE_MODE_TIMEOUT_MS,
  MAX_CODE_MODE_SOURCE_BYTES,
  MAX_CODE_MODE_TIMEOUT_MS,
  type CodeModeWorkerRequest,
} from './types';

const encoder = new TextEncoder();

export type CodeModeInputValidation =
  { ok: true; source: string; timeoutMs: number } | { ok: false; message: string };

/** 校验工具入参（code + timeoutMs）；工具层与执行器共用同一套限制与文案。 */
export function validateCodeModeInput(input: {
  code?: unknown;
  timeoutMs?: unknown;
}): CodeModeInputValidation {
  if (typeof input.code !== 'string') {
    return { ok: false, message: 'code 必须是字符串' };
  }
  if (!input.code.trim()) {
    return { ok: false, message: 'code 不能为空' };
  }
  if (encoder.encode(input.code).length > MAX_CODE_MODE_SOURCE_BYTES) {
    return { ok: false, message: `code 不能超过 ${MAX_CODE_MODE_SOURCE_BYTES} 字节` };
  }

  let timeoutMs = DEFAULT_CODE_MODE_TIMEOUT_MS;
  if (input.timeoutMs !== undefined && input.timeoutMs !== null) {
    if (
      typeof input.timeoutMs !== 'number' ||
      !Number.isFinite(input.timeoutMs) ||
      input.timeoutMs <= 0
    ) {
      return { ok: false, message: 'timeoutMs 必须是正数' };
    }
    timeoutMs = Math.min(input.timeoutMs, MAX_CODE_MODE_TIMEOUT_MS);
  }

  return { ok: true, source: input.code, timeoutMs };
}

export type CodeModeWorkerRequestValidation =
  { ok: true; request: CodeModeWorkerRequest } | { ok: false; message: string };

/** 校验 worker 收到的执行请求（不依赖宿主回调）。 */
export function validateCodeModeWorkerRequest(input: unknown): CodeModeWorkerRequestValidation {
  if (!input || typeof input !== 'object') {
    return { ok: false, message: '执行请求无效' };
  }
  const record = input as { source?: unknown; timeoutMs?: unknown; toolNames?: unknown };
  const checked = validateCodeModeInput({ code: record.source, timeoutMs: record.timeoutMs });
  if (!checked.ok) return checked;

  if (!Array.isArray(record.toolNames)) {
    return { ok: false, message: 'toolNames 必须是字符串数组' };
  }
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of record.toolNames) {
    if (typeof raw !== 'string' || !raw.trim()) {
      return { ok: false, message: 'toolNames 必须是字符串数组' };
    }
    const name = raw.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }

  return {
    ok: true,
    request: {
      source: checked.source,
      timeoutMs: checked.timeoutMs,
      toolNames: names,
    },
  };
}

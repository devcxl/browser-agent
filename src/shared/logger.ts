/**
 * 统一日志入口：运行时代码禁止直接调用 console。
 *
 * - debug：默认关闭，仅在开发/调试时通过 `setDebugEnabled(true)` 开启；
 * - info/warn/error：始终输出，保持与原有 console 行为一致；
 * - 底层仍转发到对应 console 方法，方便浏览器 DevTools 过滤与现有测试 spy。
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

let debugEnabled = false;

export function isDebugEnabled(): boolean {
  return debugEnabled;
}

export function setDebugEnabled(enabled: boolean): void {
  debugEnabled = enabled;
}

function emit(level: LogLevel, args: unknown[]): void {
  console[level](...args);
}

export const logger = {
  debug(...args: unknown[]): void {
    if (!debugEnabled) return;
    emit('debug', args);
  },
  info(...args: unknown[]): void {
    emit('info', args);
  },
  warn(...args: unknown[]): void {
    emit('warn', args);
  },
  error(...args: unknown[]): void {
    emit('error', args);
  },
};

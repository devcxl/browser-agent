import type { ToolResult } from '@/shared/types';

/** 单个工具结果进入上下文的长度上限，超出即截断（保护长文本类工具） */
export const MAX_TOOL_RESULT_CHARS = 8_000;

/**
 * 截断超过上限的工具结果，保留截断标记与原始长度信息。
 * `limit` 由工具定义按需放宽；缺省使用全局上限。
 */
export function truncateToolResult(result: ToolResult, limit = MAX_TOOL_RESULT_CHARS): ToolResult {
  if (JSON.stringify(result).length <= limit) return result;

  if (typeof result.data === 'string' && result.data.length > limit) {
    return { ...result, data: truncateWithMarker(result.data, limit) };
  }
  if (typeof result.error === 'string' && result.error.length > limit) {
    return { ...result, error: truncateWithMarker(result.error, limit) };
  }
  const dataText = JSON.stringify(result.data ?? {});
  if (dataText.length > limit) {
    return { ...result, data: truncateWithMarker(dataText, limit) };
  }
  return result;
}

function truncateWithMarker(text: string, limit: number): string {
  return `${text.slice(0, limit)}\n…[结果过长已截断，原始长度 ${text.length} 字符]`;
}

import type { ToolResult } from '@/shared/types';

/** 单个工具结果进入上下文的长度上限，超出即截断（保护长文本类工具） */
export const MAX_TOOL_RESULT_CHARS = 8_000;

/** 截断超过上限的工具结果，保留截断标记与原始长度信息 */
export function truncateToolResult(result: ToolResult): ToolResult {
  if (JSON.stringify(result).length <= MAX_TOOL_RESULT_CHARS) return result;

  if (typeof result.data === 'string' && result.data.length > MAX_TOOL_RESULT_CHARS) {
    return { ...result, data: truncateWithMarker(result.data) };
  }
  if (typeof result.error === 'string' && result.error.length > MAX_TOOL_RESULT_CHARS) {
    return { ...result, error: truncateWithMarker(result.error) };
  }
  const dataText = JSON.stringify(result.data ?? {});
  if (dataText.length > MAX_TOOL_RESULT_CHARS) {
    return { ...result, data: truncateWithMarker(dataText) };
  }
  return result;
}

function truncateWithMarker(text: string): string {
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n…[结果过长已截断，原始长度 ${text.length} 字符]`;
}

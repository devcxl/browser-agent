import type { ToolDefinition } from '@/shared/types/tool';

/**
 * Code Mode 一期只读工具白名单：
 * 仅允许当前运行可用的 sideEffect=none 工具，排除系统类工具与 code_run/skill_run 自身。
 */
export function isCodeModeCallableTool(
  tool: Pick<ToolDefinition, 'name' | 'category' | 'sideEffect'>,
): boolean {
  if (tool.name === 'code_run' || tool.name === 'skill_run') return false;
  if (tool.category === 'system') return false;
  return tool.sideEffect === 'none';
}

function truncate(text: string, max: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > max ? `${singleLine.slice(0, max)}…` : singleLine;
}

function summarizeSchema(tool: ToolDefinition): string {
  const properties = tool.schema?.properties ?? {};
  const required = new Set(tool.schema?.required ?? []);
  const entries = Object.entries(properties);
  if (entries.length === 0) return '无参数';
  return entries
    .map(([name, raw]) => {
      const property = (raw ?? {}) as { type?: unknown; description?: unknown };
      const type = typeof property.type === 'string' ? property.type : 'any';
      const mark = required.has(name) ? '*' : '?';
      const description =
        typeof property.description === 'string' ? ` - ${truncate(property.description, 60)}` : '';
      return `${name}${mark}:${type}${description}`;
    })
    .join('; ');
}

/** 生成给模型看的可调用工具清单摘要（名称、简述与参数摘要）。 */
export function summarizeCodeModeTools(tools: readonly ToolDefinition[]): string {
  if (tools.length === 0) return '（当前运行没有可调用的只读工具）';
  return tools
    .map(
      (tool) =>
        `- ${tool.name}: ${truncate(tool.description, 120)}；参数：${summarizeSchema(tool)}`,
    )
    .join('\n');
}

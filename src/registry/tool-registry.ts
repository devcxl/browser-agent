import type { IToolRegistry, ToolCategory, ToolDefinition } from './types';
import { normalizeToolSideEffect } from '@/shared/policy';

export class ToolRegistry implements IToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  get size(): number {
    return this.tools.size;
  }

  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.name)) {
      throw new Error(
        `Tool "${tool.name}" is already registered. Use a different name or unregister it first.`,
      );
    }
    // 动态注册或测试桩可能绕过类型检查；缺失/非法 sideEffect 一律按 destructive 处理。
    const sideEffect = normalizeToolSideEffect(tool.sideEffect);
    this.tools.set(tool.name, sideEffect === tool.sideEffect ? tool : { ...tool, sideEffect });
  }

  setTool(tool: ToolDefinition): void {
    const sideEffect = normalizeToolSideEffect(tool.sideEffect);
    this.tools.set(tool.name, sideEffect === tool.sideEffect ? tool : { ...tool, sideEffect });
  }

  removeTool(name: string): void {
    this.tools.delete(name);
  }

  registerAll(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  getAllTools(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  getTool(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  getToolsByCategory(category: ToolCategory): ToolDefinition[] {
    return this.getAllTools().filter((t) => t.category === category);
  }

  unregisterCategory(category: ToolCategory): void {
    for (const [name, tool] of this.tools) {
      if (tool.category === category) {
        this.tools.delete(name);
      }
    }
  }
}

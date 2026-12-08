import type { Tool as AISdkTool } from 'ai';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { ToolResult } from '@/shared/types/tool';
import { jsonSchemaToZod } from '@/shared/json-schema-to-zod';
import { DuplicateCallGuard, duplicateBlockResult } from './duplicate-call-guard';
import { truncateToolResult } from './tool-result-utils';

export type AdapterTools = Record<string, AISdkTool>;

interface Deps {
  registry: IToolRegistry;
  guardrail: IGuardrail;
  getGuardrailContext: () => GuardrailContext;
  duplicateGuard: DuplicateCallGuard;
}

/** 把 ToolDefinition 转成 AI SDK 工具，并负责 guardrail → preflight → execute → 过滤/截断。 */
export class ToolExecutor {
  private tools: AdapterTools | null = null;

  constructor(private deps: Deps) {}

  getTools(): AdapterTools {
    this.tools ??= this.buildTools();
    return this.tools;
  }

  private buildTools(): AdapterTools {
    const tools: AdapterTools = {};
    for (const t of this.deps.registry.getAllTools()) {
      tools[t.name] = {
        description: t.description,
        inputSchema: jsonSchemaToZod(t.schema as unknown as Record<string, unknown>),
        execute: async (args) => {
          // 重复调用软拦截：第 3 次相同参数调用起不执行工具，把纠正提示
          // 作为工具错误结果注入上下文，让模型自行调整后继续（真正终止
          // 由 stopWhen 的 CircuitBreaker 在连续第 6 次兜底）。
          if (this.deps.duplicateGuard.shouldBlock(t.name, args)) {
            return duplicateBlockResult();
          }
          return this.executeTool(t, args as Record<string, unknown>);
        },
      } as AISdkTool;
    }
    return tools;
  }

  /** 执行单个工具：guardrail → preflight → execute → filterResult */
  private async executeTool(
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ): Promise<ToolResult> {
    const context = this.deps.getGuardrailContext();
    const check = await this.deps.guardrail.check(tool.name, params, context);

    if (!check.allowed) {
      return { success: false, error: check.reason };
    }

    if (check.requiresPreflight && tool.preflight) {
      await tool.preflight(params);
    }

    const result = await tool.execute(params);
    const filtered = this.deps.guardrail.filterResultForRemote(tool, result, context);
    return truncateToolResult(filtered);
  }
}

/** 页面侧 WebMCP 的最小结构；扩展没有 chrome.* API，只能消费 document.modelContext。 */
interface ModelContextLike {
  getTools(): Promise<Array<Record<string, unknown>>>;
  executeTool(
    tool: unknown,
    input: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
}

import type {
  WebMcpCallResult,
  WebMcpListResult,
  WebMcpStatus,
  WebMcpToolDescriptor,
} from '@/shared/types/webmcp';

export type {
  WebMcpCallResult,
  WebMcpListResult,
  WebMcpStatus,
  WebMcpToolDescriptor,
} from '@/shared/types/webmcp';

const MAX_RESULT_CHARS = 8_000;
const MAX_TOOLS = 50;
const MAX_TEXT_CHARS = 2_000;

function defaultContext(): ModelContextLike | undefined {
  return (document as unknown as { modelContext?: ModelContextLike }).modelContext;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'unknown');
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * WebMCP 只读适配器（content script 内运行）。
 *
 * - 只发现/执行 annotations.readOnlyHint === true 的工具；
 * - Tool 对象不可序列化，因此只在本地 map 里按 id 保存，跨端口只传描述；
 * - 导航/文档替换会重建 content script；toolchange 时 invalidate。
 */
export class WebMcpAdapter {
  private tools = new Map<
    string,
    { tool: Record<string, unknown>; annotations: Record<string, unknown> }
  >();
  private controllers = new Map<string, AbortController>();

  constructor(private getContext: () => ModelContextLike | undefined = defaultContext) {}

  getStatus(): WebMcpStatus {
    return { available: this.getContext() !== undefined, origin: location.origin };
  }

  async listTools(): Promise<WebMcpListResult> {
    const context = this.getContext();
    if (!context) {
      return { available: false, origin: location.origin, tools: [] };
    }

    try {
      const rawTools = await context.getTools();
      this.tools.clear();
      const tools: WebMcpToolDescriptor[] = [];

      for (const tool of rawTools ?? []) {
        if (tools.length >= MAX_TOOLS) break;
        const annotations = isPlainObject(tool.annotations) ? tool.annotations : {};
        if (annotations.readOnlyHint !== true) continue;
        const name = typeof tool.name === 'string' ? tool.name : '';
        if (!name) continue;
        const id = `${tools.length}:${name}`;
        this.tools.set(id, { tool, annotations });
        tools.push({
          id,
          name: name.slice(0, MAX_TEXT_CHARS),
          ...(typeof tool.title === 'string'
            ? { title: tool.title.slice(0, MAX_TEXT_CHARS) }
            : {}),
          ...(typeof tool.description === 'string'
            ? { description: tool.description.slice(0, MAX_TEXT_CHARS) }
            : {}),
          ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
          ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
          annotations,
          origin: location.origin,
          frame: 'top',
        });
      }

      return { available: true, origin: location.origin, tools };
    } catch (error) {
      return {
        available: true,
        origin: location.origin,
        tools: [],
        error: errorMessage(error),
      };
    }
  }

  async callTool(toolId: string, input: unknown, executionId: string): Promise<WebMcpCallResult> {
    const context = this.getContext();
    if (!context) throw new Error('当前页面不支持 WebMCP');
    const entry = this.tools.get(toolId);
    if (!entry) throw new Error('页面工具已失效，请重新列出');
    if (entry.annotations.readOnlyHint !== true) {
      throw new Error('首版仅支持只读 WebMCP 工具');
    }
    if (!isPlainObject(input)) {
      throw new Error('WebMCP 工具入参必须是对象');
    }

    const controller = new AbortController();
    this.controllers.set(executionId, controller);

    try {
      const result = await context.executeTool(entry.tool, input, {
        signal: controller.signal,
      });
      const text = typeof result === 'string' ? result : String(result ?? '');
      return {
        result:
          text.length > MAX_RESULT_CHARS
            ? `${text.slice(0, MAX_RESULT_CHARS)}\n…[结果过长已截断，原始长度 ${text.length} 字符]`
            : text,
      };
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error('WebMCP 调用已取消');
      }
      throw error;
    } finally {
      this.controllers.delete(executionId);
    }
  }

  cancel(executionId: string): { success: boolean } {
    const controller = this.controllers.get(executionId);
    if (!controller) return { success: false };
    controller.abort();
    return { success: true };
  }

  /** 工具集合变化/导航后调用：清空快照并中止正在执行的旧工具。 */
  invalidate(): void {
    this.tools.clear();
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
  }
}

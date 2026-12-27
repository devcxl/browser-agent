import type { ToolDefinition, ToolResultSource } from '@/shared/types';
import { createMarkerNonce } from '@/shared/types/tool';
import {
  DEFAULT_CODE_MODE_TIMEOUT_MS,
  MAX_CODE_MODE_SOURCE_BYTES,
  MAX_CODE_MODE_TIMEOUT_MS,
  MAX_CODE_MODE_TOOL_CALLS,
  getCodeModeExecutor,
  summarizeCodeModeTools,
  validateCodeModeInput,
  type CodeModeExecutionResult,
  type CodeModeToolBridgeResult,
} from '@/shared/code-mode';
import { errorResult } from './skill-tool';

export interface CodeRunToolOptions {
  /** 当前运行可调用的只读工具（用于生成说明与执行时二次校验） */
  listCallableTools: () => ToolDefinition[];
  /** 宿主桥接：复用现有 Guardrail/站点策略/页面目标核验执行只读工具 */
  callTool: (name: string, args: unknown) => Promise<CodeModeToolBridgeResult>;
  /** 可取消正在执行的脚本（例如运行中止）。 */
  getAbortSignal?: () => AbortSignal | undefined;
}

function buildDescription(tools: readonly ToolDefinition[]): string {
  return [
    '在受限 JS 沙箱（QuickJS，无网络/文件系统/DOM/扩展 API/模块解析）中执行单文件脚本，编排当前运行可用的只读工具。',
    '调用方式：`tools.<name>(args)`（可 `await`，也可直接使用返回值）；成功返回工具 data，失败抛出错误（错误含 code）。',
    `一期只允许只读工具；写、导航、破坏性工具及需要确认/站点审批/计划批准的调用会返回错误，请改用普通工具调用。`,
    '用 console.log 输出最终结果；脚本 return 的值也会作为 result 返回。',
    `限制：代码 ≤ ${MAX_CODE_MODE_SOURCE_BYTES} 字节，超时默认 ${DEFAULT_CODE_MODE_TIMEOUT_MS}ms（最大 ${MAX_CODE_MODE_TIMEOUT_MS}ms），最多 ${MAX_CODE_MODE_TOOL_CALLS} 次工具调用，stdout/stderr 各 256KB。`,
    '当前可调用工具：',
    summarizeCodeModeTools(tools),
  ].join('\n');
}

function buildSource(): ToolResultSource {
  return {
    url: 'code-run://inline',
    title: 'code_run',
    fetchedAt: Date.now(),
    markerNonce: createMarkerNonce(),
  };
}

/**
 * code_run 工具：模型提交单文件 JS 在 QuickJS asyncify 沙箱中编排只读工具。
 *
 * - `system` 类别核心工具，`high` / `sideEffect: none` / 每次确认 / `sensitive`；
 * - 可调用集合在执行时按当前运行只读白名单二次过滤，桥接调用复用 Guardrail/站点策略；
 * - 输出按不可信外部内容包裹（source + resultSensitivity），沿用数据外发授权。
 */
export function createCodeRunTool(options: CodeRunToolOptions): ToolDefinition {
  const initialTools = options.listCallableTools();
  return {
    name: 'code_run',
    description: buildDescription(initialTools),
    schema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: `要执行的单文件 JS 代码（最多 ${MAX_CODE_MODE_SOURCE_BYTES} 字节）；通过 tools.<name>(args) 调用只读工具`,
        },
        timeoutMs: {
          type: 'number',
          description: `可选：超时毫秒数（默认 ${DEFAULT_CODE_MODE_TIMEOUT_MS}，最大 ${MAX_CODE_MODE_TIMEOUT_MS}）`,
        },
      },
      required: ['code'],
    },
    category: 'system',
    riskLevel: 'high',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
    maxResultChars: 600_000,
    preflight: async (params) => {
      const code = typeof params.code === 'string' ? params.code : '';
      const sizeBytes = new TextEncoder().encode(code).length;
      const tools = options.listCallableTools();
      return {
        affectedObjects: [
          {
            type: 'script',
            id: 'code_run',
            title: `code_run · ${sizeBytes} 字节`,
            reason:
              tools.length > 0
                ? `可调用只读工具：${tools.map((tool) => tool.name).join(', ')}`
                : '当前运行没有可调用的只读工具',
          },
        ],
        warnings: [],
      };
    },
    execute: async (params) => {
      const checked = validateCodeModeInput({
        code: params.code,
        timeoutMs: params.timeoutMs,
      });
      if (!checked.ok) {
        return errorResult(checked.message, 'invalid-params');
      }

      const callable = options.listCallableTools();
      const allowedNames = new Set(callable.map((tool) => tool.name));
      const toolNames = callable.map((tool) => tool.name);
      const startedAt = Date.now();
      let result: CodeModeExecutionResult;
      try {
        const signal = options.getAbortSignal?.();
        result = await getCodeModeExecutor().execute({
          source: checked.source,
          timeoutMs: checked.timeoutMs,
          toolNames,
          ...(signal ? { signal } : {}),
          callTool: async (name, args) => {
            if (!allowedNames.has(name)) {
              return {
                ok: false,
                code: 'unavailable-tool',
                error: `工具不在当前运行的只读白名单中: ${name}`,
              };
            }
            return options.callTool(name, args);
          },
        });
      } catch (err) {
        result = {
          ok: false,
          exitCode: -1,
          stdout: '',
          stderr: '',
          error: {
            reason: 'runtime',
            message: err instanceof Error ? err.message : String(err),
          },
          elapsedMs: Math.max(0, Date.now() - startedAt),
          toolCalls: [],
        };
      }

      return {
        success: true,
        data: result,
        source: buildSource(),
      };
    },
  };
}

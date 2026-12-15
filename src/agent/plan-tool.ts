import type { Tool as AISdkTool } from 'ai';
import { normalizeAgentPlan, TASK_PROPOSE_PLAN_TOOL_NAME } from '@/shared/types/plan';
import { TOOL_SIDE_EFFECTS } from '@/shared/types/tool';
import { jsonSchemaToZod } from '@/shared/json-schema-to-zod';

/**
 * 常驻元工具：提交执行计划供用户审阅。
 * 只做结构校验与归一化，不执行任何浏览器动作，也不授予工具/权限。
 */
export function createTaskProposePlanTool(): AISdkTool {
  return {
    description:
      '提交执行计划供用户审阅（不执行任何浏览器动作）。预计超过 3 步、涉及多站点或包含写入/删除时先调用本工具；计划获批后仍需按风险与站点策略执行。结构错误会返回可修正的错误，请修正后重试。' +
      'allowedTools 中的每一项都必须至少出现在某个 steps[].tool 中（计划卡需展示实际使用的工具）。',
    inputSchema: jsonSchemaToZod({
      type: 'object',
      properties: {
        goal: { type: 'string', description: '任务目标（纯文本）' },
        sites: {
          type: 'array',
          items: { type: 'string' },
          description: '涉及的站点键（eTLD+1 或精确 origin），最多 5 个',
        },
        allowedTools: {
          type: 'array',
          items: { type: 'string' },
          description:
            '计划使用的工具名列表；每一项都必须至少出现在某个 steps[].tool 中，不能列出步骤未使用的工具',
        },
        steps: {
          type: 'array',
          description: '执行步骤（最多 12 步）',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string', description: '步骤说明' },
              tool: {
                type: 'string',
                description: '该步骤使用的工具名；步骤调用工具时必填，并需出现在 allowedTools 中',
              },
              sideEffect: {
                type: 'string',
                enum: [...TOOL_SIDE_EFFECTS],
                description: '步骤最高副作用级别',
              },
              sites: {
                type: 'array',
                items: { type: 'string' },
                description: '步骤涉及站点（可选）',
              },
            },
            required: ['description', 'sideEffect'],
          },
        },
        expectedChanges: {
          type: 'array',
          items: { type: 'string' },
          description: '预期变更（最多 10 条）',
        },
        risks: {
          type: 'array',
          items: { type: 'string' },
          description: '风险说明（可选，最多 10 条）',
        },
      },
      required: ['goal', 'sites', 'allowedTools', 'steps', 'expectedChanges'],
    }),
    execute: async (input: unknown) => {
      const validation = normalizeAgentPlan(input);
      if (!validation.ok) {
        return {
          success: false,
          error: `计划无效：${validation.errors.join('；')}`,
          data: { errors: validation.errors },
        };
      }
      return { success: true, data: { plan: validation.plan } };
    },
  } as AISdkTool;
}

export { TASK_PROPOSE_PLAN_TOOL_NAME };

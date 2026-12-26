import type { ISkillStore, Skill, SkillResource, ToolDefinition, ToolResult } from '@/shared/types';
import { buildResourceManifest, isBinaryResource } from '@/shared/skills/skill-parser';
import { resolveEffectiveSkills, skillSourceLabel } from '@/shared/skills/skill-catalog';

export type SkillToolStore = Pick<ISkillStore, 'getEnabled'> &
  Partial<Pick<ISkillStore, 'getContent'>>;

export interface SkillToolOptions {
  /** 当前生效且已启用的技能（用于 name 参数 enum）；缺省为空 */
  skills?: readonly Skill[];
  /** 本次运行已激活技能集合；缺省为该工具实例私有（每次运行新建工具） */
  activated?: Set<string>;
}

/** 资源路径统一相对技能根目录，使用 `/` 分隔，禁止 `..` 穿越与绝对路径。 */
export function isSafeSkillResourcePath(path: string): boolean {
  if (!path || path.includes('\0') || path.includes('\\')) return false;
  if (path.startsWith('/')) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function errorResult(error: string, reason?: string): ToolResult {
  return { success: false, error, ...(reason ? { reason } : {}) };
}

/**
 * Skill 工具：渐进式披露的指令层与资源层。
 *
 * - 不传 path：返回去掉 frontmatter 的正文 + 资源清单（不预读资源内容）；
 * - 传 path：按需读取对应文本资源内容；
 * - 同一 run 内重复激活同一技能去重，不重复注入正文；
 * - 技能列表在每次调用时从 SkillStore 读取最新启用列表，设置启停后立即生效。
 */
export function createSkillTool(
  skillStore: SkillToolStore,
  options: SkillToolOptions = {},
): ToolDefinition {
  const enumNames = resolveEffectiveSkills(options.skills ?? []).map((skill) => skill.name);
  const activated = options.activated ?? new Set<string>();

  return {
    name: 'skill',
    description:
      '激活一个已启用的技能（skill），加载该技能的指令与资源清单。不传 path 时返回去掉 frontmatter 的技能正文与资源清单；传入 path 时按需读取该技能内的文本资源内容。当你识别到用户意图匹配某个技能时调用；同一轮重复激活同一技能不会重复注入正文。',
    schema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          ...(enumNames.length > 0 ? { enum: enumNames } : {}),
          description: '要激活的技能名称（当前生效且已启用的技能）',
        },
        path: {
          type: 'string',
          description:
            '可选：技能内资源相对路径（如 references/guide.md），用于按需读取该文本资源内容',
        },
      },
      required: ['name'],
    },
    category: 'system',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    execute: async (params) => {
      const name = typeof params.name === 'string' ? params.name.trim() : '';
      if (!name) {
        return errorResult('缺少技能名称');
      }

      let resourcePath: string | undefined;
      if (params.path !== undefined && params.path !== null) {
        if (typeof params.path !== 'string') {
          return errorResult('资源路径必须为字符串', 'invalid-path');
        }
        const trimmed = params.path.trim();
        if (trimmed.length > 0) resourcePath = trimmed;
      }

      const skills = resolveEffectiveSkills(await skillStore.getEnabled());
      const skill = skills.find((item) => item.name === name);
      if (!skill) {
        return errorResult(
          `未知或未启用的技能: ${name}。请仅使用设置中已启用的技能名称。`,
          'skill-not-found',
        );
      }

      const source = skillSourceLabel(skill);

      if (resourcePath === undefined) {
        if (activated.has(skill.name)) {
          return {
            success: true,
            data: {
              activated: skill.name,
              source,
              alreadyActivated: true,
              message: `技能 ${skill.name} 已在本轮激活，无需重复加载正文`,
            },
          };
        }
        activated.add(skill.name);
        const content =
          typeof skillStore.getContent === 'function'
            ? await skillStore.getContent(skill.id)
            : null;
        const prompt = content?.prompt ?? skill.prompt ?? '';
        const resources: SkillResource[] = content?.resources ?? skill.resources ?? [];
        const manifest = skill.resourceManifest?.length
          ? skill.resourceManifest
          : buildResourceManifest(resources);
        return {
          success: true,
          data: {
            activated: skill.name,
            source,
            instructions: prompt,
            resources: manifest,
          },
        };
      }

      if (!isSafeSkillResourcePath(resourcePath)) {
        return errorResult(`非法资源路径: ${resourcePath}`, 'invalid-path');
      }

      const content =
        typeof skillStore.getContent === 'function' ? await skillStore.getContent(skill.id) : null;
      const resources: SkillResource[] = content?.resources ?? skill.resources ?? [];
      const manifest = skill.resourceManifest?.length
        ? skill.resourceManifest
        : buildResourceManifest(resources);

      const manifestEntry = manifest.find((entry) => entry.path === resourcePath);
      if (manifestEntry && (manifestEntry.type === 'binary' || !manifestEntry.readable)) {
        return errorResult(
          `资源不可读（二进制或未保存内容）: ${resourcePath}`,
          'resource-unreadable',
        );
      }

      const resource = resources.find((item) => item.path === resourcePath);
      if (resource) {
        if (isBinaryResource(resource)) {
          return errorResult(`资源不可读（二进制）: ${resourcePath}`, 'resource-unreadable');
        }
        return {
          success: true,
          data: {
            activated: skill.name,
            source,
            path: resourcePath,
            type: 'text',
            content: resource.content,
          },
        };
      }

      if (manifestEntry) {
        return errorResult(`资源内容不可用: ${resourcePath}`, 'resource-unreadable');
      }
      return errorResult(`资源不存在: ${resourcePath}`, 'resource-not-found');
    },
  };
}

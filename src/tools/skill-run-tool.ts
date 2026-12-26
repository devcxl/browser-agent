import type {
  Skill,
  SkillResource,
  ToolDefinition,
  ToolResult,
  ToolResultSource,
} from '@/shared/types';
import { resolveEffectiveSkills } from '@/shared/skills/skill-catalog';
import { computeSkillContentHash, isBinaryResource } from '@/shared/skills/skill-parser';
import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  MAX_SCRIPT_ARGS,
  MAX_SCRIPT_ARGS_BYTES,
  MAX_SCRIPT_STDIN_BYTES,
  MAX_SCRIPT_TIMEOUT_MS,
  getScriptExecutor,
  type ScriptErrorReason,
  type ScriptExecutionResult,
} from '@/shared/script-executor';
import { isSafeSkillResourcePath } from './skill-tool';
import type { SkillToolStore } from './skill-tool';

export type SkillRunToolStore = SkillToolStore;

export type SkillRunErrorReason = ScriptErrorReason | 'unauthorized';

export interface SkillRunResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: { reason: SkillRunErrorReason; message: string };
  truncated?: boolean;
  elapsedMs: number;
}

export interface SkillRunToolOptions {
  /** 可取消正在执行的脚本（例如运行中止）。 */
  getAbortSignal?: () => AbortSignal | undefined;
}

const SCRIPT_ROOT_PREFIX = 'scripts/';
const encoder = new TextEncoder();

function errorResult(error: string, reason: string): ToolResult {
  return { success: false, error, reason };
}

function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

function isBuiltinSkill(skill: Skill): boolean {
  const source = typeof skill.source === 'string' ? skill.source.trim() : '';
  return source === 'builtin' || source.startsWith('builtin:');
}

function isExecutableScriptPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.js') || lower.endsWith('.mjs');
}

interface ValidatedScriptPath {
  ok: true;
  path: string;
}

interface ScriptPathError {
  ok: false;
  reason: 'invalid-script' | 'unsupported';
  message: string;
}

/**
 * 校验脚本相对路径：必须位于 scripts/ 下、无穿越/绝对路径、扩展名为 .js/.mjs。
 * 其他语言脚本（如 .py/.sh）保持只读，返回 unsupported。
 */
function validateScriptPath(raw: string): ValidatedScriptPath | ScriptPathError {
  if (!raw) {
    return { ok: false, reason: 'invalid-script', message: '缺少脚本路径' };
  }
  if (!isSafeSkillResourcePath(raw)) {
    return { ok: false, reason: 'invalid-script', message: `非法脚本路径: ${raw}` };
  }
  if (!raw.startsWith(SCRIPT_ROOT_PREFIX)) {
    return {
      ok: false,
      reason: 'invalid-script',
      message: `脚本必须位于 scripts/ 目录下: ${raw}`,
    };
  }
  const relative = raw.slice(SCRIPT_ROOT_PREFIX.length);
  if (!relative) {
    return { ok: false, reason: 'invalid-script', message: `非法脚本路径: ${raw}` };
  }
  if (!isExecutableScriptPath(raw)) {
    return {
      ok: false,
      reason: 'unsupported',
      message: `仅支持执行 .js/.mjs 脚本，其他语言只读不执行: ${raw}`,
    };
  }
  return { ok: true, path: raw };
}

function buildSource(skillName: string, scriptPath: string): ToolResultSource {
  return {
    url: `skill://${skillName}/${scriptPath}`,
    title: `${skillName} / ${scriptPath}`,
    fetchedAt: Date.now(),
    markerNonce: crypto.randomUUID().replace(/-/g, '').slice(0, 10),
  };
}

function normalizeExecutionResult(result: ScriptExecutionResult): SkillRunResult {
  const normalized: SkillRunResult = {
    ok: result.ok === true,
    exitCode: typeof result.exitCode === 'number' ? result.exitCode : -1,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
    elapsedMs:
      typeof result.elapsedMs === 'number' && Number.isFinite(result.elapsedMs)
        ? result.elapsedMs
        : 0,
  };
  if (result.error) {
    normalized.error = {
      reason: result.error.reason,
      message: result.error.message,
    };
  }
  if (result.truncated === true) normalized.truncated = true;
  return normalized;
}

function loadSkillResources(
  skill: Skill,
  content: { prompt: string; resources: SkillResource[] } | null,
): { prompt: string; resources: SkillResource[] } {
  return {
    prompt: content?.prompt ?? skill.prompt ?? '',
    resources: content?.resources ?? skill.resources ?? [],
  };
}

/**
 * skill_run 工具：在受限 QuickJS 沙箱中执行技能 scripts/ 下的单文件 JS 脚本。
 *
 * - 仅生效且已启用的技能可执行；内置技能免确认，订阅/本地技能需技能级确认
 *   且当前内容与确认时的 contentHash 一致；
 * - 脚本路径必须位于 scripts/ 且为 .js/.mjs，禁止路径穿越/绝对路径；
 * - 执行结果按不可信外部内容包裹进入模型上下文（来源标注技能名/脚本路径）。
 */
export function createSkillRunTool(
  skillStore: SkillRunToolStore,
  options: SkillRunToolOptions = {},
): ToolDefinition {
  return {
    name: 'skill_run',
    description:
      '在受限 JS 沙箱（无网络/文件系统/扩展 API/模块解析）中执行技能 scripts/ 目录下的 .js 或 .mjs 单文件脚本。仅内置技能或经用户确认的技能可执行，其他语言脚本只读不执行。返回 { ok, exitCode, stdout, stderr, error?, truncated?, elapsedMs }。',
    schema: {
      type: 'object',
      properties: {
        skill: {
          type: 'string',
          description: '要执行脚本的技能名称（必须为当前生效且已启用的技能）',
        },
        script: {
          type: 'string',
          description: '相对技能根目录的 scripts/...js 或 scripts/...mjs 路径，禁止 .. 与绝对路径',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: `可选：脚本参数（最多 ${MAX_SCRIPT_ARGS} 个，总长不超过 ${MAX_SCRIPT_ARGS_BYTES} 字节）`,
        },
        stdin: {
          type: 'string',
          description: `可选：标准输入文本（不超过 ${MAX_SCRIPT_STDIN_BYTES} 字节）`,
        },
        timeoutMs: {
          type: 'number',
          description: `可选：超时毫秒数（默认 ${DEFAULT_SCRIPT_TIMEOUT_MS}，最大 ${MAX_SCRIPT_TIMEOUT_MS}）`,
        },
      },
      required: ['skill', 'script'],
    },
    category: 'system',
    riskLevel: 'high',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
    // stdout/stderr 各自最多 256KB，避免全局 8000 字符截断破坏结构化结果。
    maxResultChars: 600_000,
    preflight: async (params) => {
      const skill = typeof params.skill === 'string' ? params.skill.trim() : '';
      const script = typeof params.script === 'string' ? params.script.trim() : '';
      if (!skill && !script) return { affectedObjects: [], warnings: [] };
      return {
        affectedObjects: [
          {
            type: 'script',
            ...(skill ? { id: `${skill}/${script}` } : {}),
            title: `${skill || '（未知技能）'} · ${script || '（未知脚本）'}`,
            reason: '在受限 JS 沙箱中执行技能脚本',
          },
        ],
        warnings: [],
      };
    },
    execute: async (params) => {
      const skillName = typeof params.skill === 'string' ? params.skill.trim() : '';
      if (!skillName) {
        return errorResult('缺少技能名称', 'invalid-params');
      }

      const rawScript = typeof params.script === 'string' ? params.script.trim() : '';
      const scriptPathCheck = validateScriptPath(rawScript);
      if (!scriptPathCheck.ok) {
        return errorResult(scriptPathCheck.message, scriptPathCheck.reason);
      }
      const scriptPath = scriptPathCheck.path;

      // args 校验
      let args: string[] = [];
      if (params.args !== undefined && params.args !== null) {
        if (!Array.isArray(params.args)) {
          return errorResult('args 必须是字符串数组', 'invalid-params');
        }
        if (params.args.length > MAX_SCRIPT_ARGS) {
          return errorResult(`args 最多 ${MAX_SCRIPT_ARGS} 个`, 'invalid-params');
        }
        let argsBytes = 0;
        for (const arg of params.args) {
          if (typeof arg !== 'string') {
            return errorResult('args 必须是字符串数组', 'invalid-params');
          }
          argsBytes += utf8ByteLength(arg);
          if (argsBytes > MAX_SCRIPT_ARGS_BYTES) {
            return errorResult(
              `args 总长度不能超过 ${MAX_SCRIPT_ARGS_BYTES} 字节`,
              'invalid-params',
            );
          }
        }
        args = params.args as string[];
      }

      // stdin 校验
      let stdin = '';
      if (params.stdin !== undefined && params.stdin !== null) {
        if (typeof params.stdin !== 'string') {
          return errorResult('stdin 必须是字符串', 'invalid-params');
        }
        if (utf8ByteLength(params.stdin) > MAX_SCRIPT_STDIN_BYTES) {
          return errorResult(`stdin 不能超过 ${MAX_SCRIPT_STDIN_BYTES} 字节`, 'invalid-params');
        }
        stdin = params.stdin;
      }

      // timeoutMs 校验与归一化
      let timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS;
      if (params.timeoutMs !== undefined && params.timeoutMs !== null) {
        if (
          typeof params.timeoutMs !== 'number' ||
          !Number.isFinite(params.timeoutMs) ||
          params.timeoutMs <= 0
        ) {
          return errorResult('timeoutMs 必须是正数', 'invalid-params');
        }
        timeoutMs = Math.min(params.timeoutMs, MAX_SCRIPT_TIMEOUT_MS);
      }

      // 生效且已启用的技能（复用统一入口，不在此重写同名优先级）
      let effectiveSkills: Skill[];
      try {
        effectiveSkills = resolveEffectiveSkills(await skillStore.getEnabled());
      } catch {
        return errorResult('读取技能列表失败，无法执行脚本', 'unauthorized');
      }
      const skill = effectiveSkills.find((item) => item.name === skillName);
      if (!skill) {
        return errorResult(`未知、已禁用或未生效的技能: ${skillName}`, 'unauthorized');
      }

      let content: { prompt: string; resources: SkillResource[] } | null = null;
      if (typeof skillStore.getContent === 'function') {
        try {
          content = await skillStore.getContent(skill.id);
        } catch {
          content = null;
        }
      }
      const { prompt, resources } = loadSkillResources(skill, content);

      if (!isBuiltinSkill(skill)) {
        const storedHash = typeof skill.contentHash === 'string' ? skill.contentHash.trim() : '';
        if (!storedHash) {
          return errorResult(`技能 ${skill.name} 尚未经用户确认，无法执行脚本`, 'unauthorized');
        }
        const currentHash = computeSkillContentHash(prompt, resources);
        if (currentHash !== storedHash) {
          return errorResult(
            `技能 ${skill.name} 的内容已变化，需重新确认后才能执行脚本`,
            'unauthorized',
          );
        }
      }

      const manifestEntry = skill.resourceManifest?.find((entry) => entry.path === scriptPath);
      if (manifestEntry && (manifestEntry.type === 'binary' || !manifestEntry.readable)) {
        return errorResult(`脚本资源不可读: ${scriptPath}`, 'invalid-script');
      }

      const resource = resources.find((item) => item.path === scriptPath);
      if (!resource) {
        return errorResult(`脚本不存在: ${scriptPath}`, 'invalid-script');
      }
      if (isBinaryResource(resource)) {
        return errorResult(`脚本资源不是可读文本: ${scriptPath}`, 'invalid-script');
      }

      const source = buildSource(skill.name, scriptPath);
      const startedAt = Date.now();
      let result: ScriptExecutionResult;
      try {
        const signal = options.getAbortSignal?.();
        result = await getScriptExecutor().execute({
          source: resource.content,
          path: scriptPath,
          args,
          stdin,
          timeoutMs,
          ...(signal ? { signal } : {}),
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
        };
      }

      return {
        success: true,
        data: normalizeExecutionResult(result),
        source,
      };
    },
  };
}

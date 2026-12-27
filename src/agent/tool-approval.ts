import type { IGuardrail, GuardrailContext } from '@/shared/types/guardrail';
import type { IToolRegistry, ToolDefinition } from '@/registry/types';
import { resolveCookieSiteFromParams, type SiteContext } from '@/shared/site';
import { normalizeRiskLevel, requiresUserConfirmation } from '@/shared/policy';
import { ALWAYS_ON_META_TOOL_NAMES } from './tool-selection';
import type { PageTargetToolCheck } from './page-target-guard';
import type { OnRequestApproval, ToolApprovalRequest, ToolApprovalSite } from './tool-loop-types';
import type { CodePreview } from '@/shared/types/ui';
import {
  isCodeModeCallableTool,
  validateCodeModeInput,
  DEFAULT_CODE_MODE_TIMEOUT_MS,
} from '@/shared/code-mode';

export type ToolApprovalDecision =
  { type: 'approved' } | { type: 'denied'; reason: string } | { type: 'user-approval' };

interface Deps {
  guardrail: IGuardrail;
  registry: IToolRegistry;
  getGuardrailContext: () => GuardrailContext;
  onRequestApproval?: OnRequestApproval;
  /** 与执行层共用同一套站点解析，确认弹窗展示的站点必须就是实际目标 */
  resolveSite?: (tool: ToolDefinition, params: Record<string, unknown>) => SiteContext | undefined;
  /** 多目标工具的站点列表；与执行层共用，任一站点 ask 时合并为一次确认 */
  resolveSites?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ) => Array<SiteContext | undefined> | undefined;
  /** 审批前刷新运行上下文（站点策略撤销即时生效）；失败时返回 false 必须保守拒绝 */
  refreshContext?: () => Promise<boolean>;
  /** 变更动作因缺少计划被拦截时通知运行层（累计重试次数） */
  onPlanRequired?: () => void;
  /** 审批前核验页面工具真实目标；失效时不展示旧确认入口。 */
  verifyPageToolTargets?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
  ) => Promise<PageTargetToolCheck>;
  /** 当前运行可调用的 Code Mode 只读工具（用于确认弹窗预览） */
  listCodeModeTools?: () => ToolDefinition[];
}

const MAX_CODE_PREVIEW_CHARS = 4000;

function buildCodePreview(
  tool: ToolDefinition | undefined,
  params: Record<string, unknown>,
  listCodeModeTools: (() => ToolDefinition[]) | undefined,
  registry: IToolRegistry,
): CodePreview | undefined {
  if (tool?.name !== 'code_run' || typeof params.code !== 'string') return undefined;
  const source = params.code;
  const checked = validateCodeModeInput({ code: source, timeoutMs: params.timeoutMs });
  const tools = (
    listCodeModeTools?.() ?? registry.getAllTools().filter(isCodeModeCallableTool)
  ).map((item) => item.name);
  const truncated = source.length > MAX_CODE_PREVIEW_CHARS;
  return {
    code: truncated ? source.slice(0, MAX_CODE_PREVIEW_CHARS) : source,
    sizeBytes: new TextEncoder().encode(source).length,
    timeoutMs: checked.ok ? checked.timeoutMs : DEFAULT_CODE_MODE_TIMEOUT_MS,
    tools,
    truncated,
  };
}

/**
 * 统一审批：低/中风险直接执行；高风险与 critical 依据本地信任、Expert 与用户确认。
 * 站点策略 ask 与风险确认合并为同一次弹窗：用户选择站点级决定即视为批准本次操作。
 */
export function createToolApprovalHandler({
  guardrail,
  registry,
  getGuardrailContext,
  onRequestApproval,
  resolveSite,
  resolveSites,
  refreshContext,
  onPlanRequired,
  verifyPageToolTargets,
  listCodeModeTools,
}: Deps) {
  return async ({
    toolCall,
  }: {
    toolCall: { toolName: string; input: unknown };
  }): Promise<ToolApprovalDecision> => {
    const initialContext = getGuardrailContext();
    if (!initialContext.yoloMode && refreshContext) {
      let refreshed = false;
      try {
        refreshed = await refreshContext();
      } catch {
        refreshed = false;
      }
      if (!refreshed) {
        return { type: 'denied', reason: '无法读取当前站点策略，已暂停页面操作' };
      }
    }
    // 常驻元工具不执行浏览器动作，也没有注册表定义；直接放行，避免被
    // Guardrail 当作未知工具拒绝（否则计划提交与接管请求永远无法执行）。
    if (ALWAYS_ON_META_TOOL_NAMES.has(toolCall.toolName)) return { type: 'approved' };

    // 模型入参不可信：非对象按空对象处理，避免 resolveSite/preflight 读取属性时抛错。
    const params =
      toolCall.input && typeof toolCall.input === 'object' && !Array.isArray(toolCall.input)
        ? (toolCall.input as Record<string, unknown>)
        : {};
    const baseContext = getGuardrailContext();
    const tool = registry.getTool(toolCall.toolName);

    // 目标失效/窗口站点漂移时在弹出确认前拒绝，避免沿用旧审批与旧站点策略。
    if (tool?.category === 'page' && verifyPageToolTargets) {
      let check: PageTargetToolCheck;
      try {
        check = await verifyPageToolTargets(tool, params);
      } catch {
        return { type: 'denied', reason: '无法核验网页操作目标，已暂停页面操作' };
      }
      if (!check.valid) {
        return {
          type: 'denied',
          reason: `${check.reason ?? '网页操作目标未通过核验'}，已暂停页面操作。请重新选择本窗口的网页。`,
        };
      }
    }

    const sites = tool?.siteScoped ? resolveSites?.(tool, params) : undefined;
    const site =
      !sites && tool?.siteScoped
        ? (resolveSite?.(tool, params) ??
          (tool.category === 'cookies' ? resolveCookieSiteFromParams(params) : undefined))
        : undefined;
    // cookies 的批准范围必须等于实际读取范围：没有 url/domain 时不能回退到标签页。
    if (!sites && tool?.category === 'cookies' && tool.siteScoped && !site) {
      return {
        type: 'denied',
        reason: `${tool.name} 缺少可解析的 url/domain，无法确定目标站点`,
      };
    }
    const guardrailCtx: GuardrailContext = sites
      ? { ...baseContext, sites, site: undefined }
      : site
        ? { ...baseContext, site }
        : baseContext;

    const check = await guardrail.check(toolCall.toolName, params, guardrailCtx);

    if (!check.allowed) {
      if (check.requiresPlan || check.planDrift) onPlanRequired?.();
      return { type: 'denied', reason: check.reason };
    }

    // YOLO 模式：所有权限/风险/站点/可疑内容确认都默认同意，不再触发确认弹窗或票据。
    if (guardrailCtx.yoloMode === true) return { type: 'approved' };

    // 索引契约：per-site 判定必须与目标数量一一对应，否则会静默把站点 A 的决定贴到站点 B。
    // 多目标工具出现数量不一致时 fail closed，而不是继续拼装 request.sites。
    if (sites && (sites.length === 0 || check.sitePolicies?.length !== sites.length)) {
      return {
        type: 'denied',
        reason: '多站点判定与目标数量不一致，已拒绝本次操作（内部错误）',
      };
    }

    const riskLevel = normalizeRiskLevel(check.riskLevel);
    const siteVerdict = check.sitePolicy;
    const needsSiteApproval = siteVerdict?.decision === 'ask';
    const needsSuspiciousConfirmation = check.requiresConfirmation === true;
    const needsRiskApproval = requiresUserConfirmation(riskLevel);
    if (!needsRiskApproval && !needsSiteApproval && !needsSuspiciousConfirmation) {
      return { type: 'approved' };
    }

    if (riskLevel === 'critical' && !guardrailCtx.expertModeEnabled) {
      return { type: 'denied', reason: '需要 Expert Mode' };
    }

    if (!onRequestApproval) {
      return { type: 'user-approval' };
    }

    // 审批前 preflight 仅用于确认弹窗的「受影响对象」清单展示，失败不阻止确认流程。
    // 这不是最终安全校验：用户确认后，执行层会对绑定 tabId 后的最终入参
    // 再跑一次 guardrail.check 与 required preflight，因此这里与执行层各调用一次
    // 是刻意保留的时效边界（审批展示 vs 执行前最终校验），二者入参与时点不同。
    // 无需用户确认的路径（低/中风险、YOLO）不会在这里调用，preflight 只在执行层发生。
    let affectedObjects: ToolApprovalRequest['affectedObjects'];
    if (tool?.preflight) {
      try {
        const preflightResult = await tool.preflight(params);
        affectedObjects = preflightResult.affectedObjects;
      } catch {
        // preflight 失败不阻止确认流程
      }
    }

    // 多站点：只把本次真正需要用户决定的站点放进 `sites`（per-site ask）。
    // 已 allow 的目标仍参与 Guardrail 判定与 preflight 列表，但不出现在站点决定里，
    // 避免一次合并确认把用户此前的 allow 静默改写成 block。
    const siteApprovalList: ToolApprovalSite[] | undefined = sites
      ? sites
          .map((target, index) => {
            const verdict = check.sitePolicies?.[index];
            // 缺少逐站点判定时保守回退到合并决策：只有整体 ask 才展示目标。
            const decision = verdict?.decision ?? siteVerdict?.decision;
            if (decision !== 'ask') return undefined;
            return {
              key: verdict?.key ?? target?.key ?? null,
              ...((verdict?.host ?? target?.host) ? { host: verdict?.host ?? target?.host } : {}),
              axis: verdict?.axis ?? siteVerdict?.axis ?? 'read',
              ...(verdict?.sensitive === true ? { sensitive: true } : {}),
            };
          })
          .filter((site): site is ToolApprovalSite => site !== undefined)
      : undefined;
    const pendingSiteApprovals =
      siteApprovalList && siteApprovalList.length > 0 ? siteApprovalList : undefined;

    const codePreview = buildCodePreview(tool, params, listCodeModeTools, registry);
    const request: ToolApprovalRequest = {
      toolName: toolCall.toolName,
      params,
      reason: check.reason,
      riskLevel,
      affectedObjects,
      ...(codePreview ? { codePreview } : {}),
      ...(site ? { siteKey: site.key } : {}),
      ...(pendingSiteApprovals ? { sites: pendingSiteApprovals } : {}),
      ...(needsSuspiciousConfirmation ? { suspiciousContent: true } : {}),
      ...(needsSiteApproval && siteVerdict && !pendingSiteApprovals
        ? {
            site: {
              key: siteVerdict.key,
              host: siteVerdict.host,
              axis: siteVerdict.axis,
              ...(siteVerdict.sensitive === true ? { sensitive: true } : {}),
            },
          }
        : {}),
    };
    const decision = await onRequestApproval(request);
    if (decision === 'approve' || decision === 'allow-once' || decision === 'allow-always') {
      return { type: 'approved' };
    }
    if (decision === 'block') {
      return {
        type: 'denied',
        reason: siteVerdict?.key ? `站点 ${siteVerdict.key} 已被用户阻止` : '用户阻止了目标站点',
      };
    }
    return {
      type: 'denied',
      reason:
        needsSiteApproval && siteVerdict
          ? `用户拒绝了站点 ${siteVerdict.key ?? '（未知站点）'} 的本次操作`
          : '用户拒绝了本次操作',
    };
  };
}

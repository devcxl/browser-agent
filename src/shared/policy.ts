import type { RiskLevel, SensitivityLevel, ToolResult, ToolSideEffect } from './types/tool';
import type { EgressCategory, EgressPreview, EgressPreviewItem } from './types/egress';
import { DEFAULT_TOOL_SIDE_EFFECT, TOOL_SIDE_EFFECTS } from './types/tool';

const RISK_ORDER: Record<RiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

/** 取两个风险等级中更高者（用于参数级风险升级，不能降低默认等级）。 */
export function maxRiskLevel(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_ORDER[a] >= RISK_ORDER[b] ? a : b;
}

/** 无法识别的风险等级按 critical 处理（fail closed）。 */
export function normalizeRiskLevel(value: unknown): RiskLevel {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'critical'
    ? value
    : 'critical';
}

/** 无法识别的副作用级别按 destructive 处理（fail closed）。 */
export function normalizeToolSideEffect(value: unknown): ToolSideEffect {
  return TOOL_SIDE_EFFECTS.includes(value as ToolSideEffect)
    ? (value as ToolSideEffect)
    : DEFAULT_TOOL_SIDE_EFFECT;
}

/** 无法识别的敏感级别按 critical 处理（fail closed）。 */
export function normalizeSensitivity(value: unknown): SensitivityLevel {
  return value === 'low' || value === 'sensitive' || value === 'critical' ? value : 'critical';
}

/** high/critical 必须经过用户确认；low/medium 不要求。 */
export function requiresUserConfirmation(risk: RiskLevel): boolean {
  return risk === 'high' || risk === 'critical';
}

const SENSITIVITY_ORDER: Record<SensitivityLevel, number> = {
  low: 0,
  sensitive: 1,
  critical: 2,
};

/** 取两个敏感级的较高者。 */
export function maxSensitivity(a: SensitivityLevel, b: SensitivityLevel): SensitivityLevel {
  return SENSITIVITY_ORDER[a] >= SENSITIVITY_ORDER[b] ? a : b;
}

/** 工具级敏感级与字段级 sensitivityMap 合并后的结果敏感级。 */
export function computeResultSensitivity(
  toolLevel: unknown,
  result: Pick<ToolResult, 'sensitivityMap'>,
): SensitivityLevel {
  let level = normalizeSensitivity(toolLevel);
  for (const value of Object.values(result.sensitivityMap ?? {})) {
    level = maxSensitivity(level, normalizeSensitivity(value));
  }
  return level;
}

/** 数据外发的目的地：连接类型只参与数据规则，不参与操作审批。 */
export interface ConnectionContext {
  providerId: string;
  /** 端点是否为本机/私网 */
  isLocal: boolean;
}

/** 单个会话对单个 Provider 的敏感数据外发授权。 */
export interface SensitiveDataGrant {
  grantedAt: number;
}

export type SensitiveDataGrants = Record<string, SensitiveDataGrant>;

export interface DataEgressDecision {
  allowed: boolean;
  /** true 表示需要用户显式授权后才能发送 */
  requiresGrant: boolean;
  reason: string;
}

/**
 * 数据外发规则：
 * - low 始终允许；
 * - 本地连接允许 sensitive/critical（不产生网络外发）；
 * - 远程禁止 critical；
 * - 远程 sensitive 需要 (conversationId, providerId) 授权。
 */
export function evaluateDataEgress(input: {
  sensitivity: unknown;
  connection: ConnectionContext;
  grants: SensitiveDataGrants;
}): DataEgressDecision {
  const sensitivity = normalizeSensitivity(input.sensitivity);
  if (sensitivity === 'low') {
    return { allowed: true, requiresGrant: false, reason: '低敏感数据' };
  }
  if (input.connection.isLocal) {
    return { allowed: true, requiresGrant: false, reason: '本地连接' };
  }
  if (sensitivity === 'critical') {
    return { allowed: false, requiresGrant: false, reason: '关键数据禁止发送给远程 Provider' };
  }
  if (input.grants[input.connection.providerId]) {
    return { allowed: true, requiresGrant: false, reason: '已授权敏感数据外发' };
  }
  return {
    allowed: false,
    requiresGrant: true,
    reason: '敏感数据需会话授权才能发送给远程 Provider',
  };
}

/**
 * 已授权外发时仍剥离字段级 critical 数据；未标注的字段按 sensitive 处理。
 * 没有 sensitivityMap 时保持原样（工具级 resultSensitivity 已由调用方判断）。
 */
export function filterCriticalFields(result: ToolResult): ToolResult {
  if (!result.success || !result.data || !result.sensitivityMap) return result;

  const data = result.data as Record<string, unknown>;
  const filtered: Record<string, unknown> = { ...data };
  for (const key of Object.keys(data)) {
    if (normalizeSensitivity(result.sensitivityMap[key] ?? 'sensitive') === 'critical') {
      filtered[key] = '[critical data filtered]';
    }
  }
  return { ...result, data: filtered };
}

/** 统计将被剥离的 critical 字段数量；不返回字段名或值。 */
export function countCriticalFields(result: ToolResult): number {
  if (!result.success || !result.data || !result.sensitivityMap) return 0;
  const data = result.data as Record<string, unknown>;
  return Object.keys(data).filter(
    (key) => normalizeSensitivity(result.sensitivityMap![key] ?? 'sensitive') === 'critical',
  ).length;
}

/** 工具名 → 外发预览类别；未知工具归入 other。 */
export function categoryForToolName(toolName: string): EgressCategory {
  if (
    toolName === 'page_read_content' ||
    toolName === 'page_read_markdown' ||
    toolName === 'page_read_many' ||
    toolName === 'page_snapshot'
  ) {
    return 'page-content';
  }
  if (toolName === 'page_read_selection') return 'page-selection';
  if (toolName === 'page_read_metadata') return 'page-metadata';
  if (toolName.startsWith('webmcp_')) return 'webmcp';
  if (toolName.startsWith('tab_')) return 'tabs';
  if (toolName.startsWith('history_')) return 'history';
  if (toolName.startsWith('bookmark_')) return 'bookmarks';
  if (toolName.startsWith('cookies_')) return 'cookies';
  if (toolName.startsWith('download_')) return 'downloads';
  if (toolName.startsWith('clipboard_')) return 'clipboard';
  if (toolName.startsWith('storage_')) return 'storage';
  return 'other';
}

/** 聚合类别级预览；low 敏感项不进入外发提示。 */
export function buildEgressPreview(input: {
  providerId: string;
  providerName: string;
  isLocal: boolean;
  purpose: EgressPreview['purpose'];
  items: EgressPreviewItem[];
}): EgressPreview {
  const items = input.items.filter((item) => item.sensitivity !== 'low');
  return {
    providerId: input.providerId,
    providerName: input.providerName,
    isLocal: input.isLocal,
    purpose: input.purpose,
    items,
    totalSensitive: items.length,
    totalCriticalStripped: items.reduce((sum, item) => sum + (item.criticalStripped ?? 0), 0),
  };
}

/** 从单个工具结果构建预览；与 filterCriticalFields 共用同一套敏感级判断。 */
export function buildToolEgressPreview(input: {
  tool: { name: string; resultSensitivity: SensitivityLevel };
  result: ToolResult;
  sourceUrl?: string;
  providerId: string;
  providerName: string;
  isLocal: boolean;
}): EgressPreview {
  const sensitivity = computeResultSensitivity(input.tool.resultSensitivity, input.result);
  const dataLength =
    input.result.data === undefined ? undefined : JSON.stringify(input.result.data).length;

  return buildEgressPreview({
    providerId: input.providerId,
    providerName: input.providerName,
    isLocal: input.isLocal,
    purpose: 'tool',
    items: [
      {
        category: categoryForToolName(input.tool.name),
        toolName: input.tool.name,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
        sensitivity,
        ...(dataLength !== undefined ? { charCount: dataLength } : {}),
        criticalStripped: countCriticalFields(input.result),
      },
    ],
  });
}

/**
 * 判断 Provider 端点是否为本机/私网。
 * 只做字符串判断，不发起网络请求；无法解析的端点按远程处理。
 */
export function isLocalEndpoint(endpoint?: string): boolean {
  if (!endpoint) return false;

  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }

  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1') return true;
  if (host.startsWith('127.')) return true;
  if (host.startsWith('10.')) return true;
  if (host.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (host.startsWith('169.254.')) return true;
  if (/^fe[89ab]/.test(host)) return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true;
  return false;
}

import { TAB_GROUP_COLORS, type TabGroupColor } from './browser';

export const TAB_CLASSIFY_TOOL_NAME = 'tab_classify';

export const TAB_CLASSIFICATION_FAILURE_REASONS = [
  'configuration',
  'timeout',
  'cancelled',
  'http',
  'network',
  'invalid_response',
] as const;

export type TabClassificationFailureReason = (typeof TAB_CLASSIFICATION_FAILURE_REASONS)[number];

export function isTabClassificationFailureReason(
  value: unknown,
): value is TabClassificationFailureReason {
  return (
    typeof value === 'string' &&
    (TAB_CLASSIFICATION_FAILURE_REASONS as readonly string[]).includes(value)
  );
}

export interface TabClassificationTab {
  id: number;
  title: string;
  hostname: string;
}

export interface TabClassificationGroup {
  category: string;
  color: TabGroupColor;
  tabIds: number[];
  tabs: TabClassificationTab[];
}

export interface TabClassificationUnclassified extends TabClassificationTab {
  reason: 'low-confidence';
}

export interface TabClassificationFailed {
  id: number;
  title?: string;
  hostname?: string;
  reason: TabClassificationFailureReason;
}

export interface TabClassificationSkipped {
  pinned: number;
  grouped: number;
  /** 显式 tabIds 中不存在的 ID 数量（仅在存在时出现）。 */
  missing?: number;
}

export interface TabClassificationPlan {
  windowId: number;
  categories: string[];
  groups: TabClassificationGroup[];
  unclassified: TabClassificationUnclassified[];
  failed: TabClassificationFailed[];
  skipped: TabClassificationSkipped;
  sentFields: ['hostname', 'title'];
}

// ==================== 整理预览与批量应用（#548） ====================

/** 整理预览卡片状态：待确认 → 已应用 / 部分应用 / 已取消。 */
export type TabClassificationPreviewStatus =
  'proposed' | 'applied' | 'partially-applied' | 'dismissed';

/** 应用前重新核验后，单个标签页被跳过的原因。 */
export type TabClassificationApplySkipReason = 'missing' | 'pinned' | 'grouped' | 'other-window';

export interface TabClassificationApplyTabSkip {
  tabId: number;
  reason: TabClassificationApplySkipReason;
}

export interface TabClassificationApplyGroupResult {
  category: string;
  color: TabGroupColor;
  status: 'success' | 'skipped' | 'failed';
  /** 是否复用了目标窗口内已存在的同名标签组 */
  reused: boolean;
  /** 复用组或新建组的 ID；组未创建时缺省 */
  groupId?: number;
  /** 本次成功加入分组的标签页 ID */
  appliedTabIds: number[];
  /** 重新核验后被跳过的标签页 */
  skippedTabs: TabClassificationApplyTabSkip[];
  /** 组级失败原因（如目标窗口不存在或 RPC 失败） */
  error?: string;
}

export interface TabClassificationApplyResult {
  windowId: number;
  /** 目标窗口已不存在时，所有组记为失败且零变更 */
  windowMissing?: boolean;
  groups: TabClassificationApplyGroupResult[];
}

/** 随工具消息持久化的整理预览：分类方案 + 卡片状态 + 应用结果明细。 */
export interface TabClassificationPreview {
  id: string;
  plan: TabClassificationPlan;
  status: TabClassificationPreviewStatus;
  /** 应用结果明细；仅 applied / partially-applied 时存在 */
  result?: TabClassificationApplyResult;
  createdAt?: number;
  updatedAt?: number;
}

/** 运行宿主对整理预览命令（应用/取消）的结构化响应。 */
export interface TabClassificationCommandResult {
  reason?: 'read-only' | 'not-found' | 'already-settled' | 'no-rpc';
  preview?: TabClassificationPreview;
}

const TAB_GROUP_COLOR_SET: ReadonlySet<string> = new Set(TAB_GROUP_COLORS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function isTabClassificationTab(value: unknown): value is TabClassificationTab {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.title === 'string' &&
    typeof value.hostname === 'string'
  );
}

/** 判定工具结果中的 data 是否为合法分类方案（用于生成预览卡片）。 */
export function isTabClassificationPlan(value: unknown): value is TabClassificationPlan {
  if (!isRecord(value)) return false;
  const plan = value as Partial<TabClassificationPlan>;
  if (typeof plan.windowId !== 'number') return false;
  if (!Array.isArray(plan.categories) || !plan.categories.every((c) => typeof c === 'string')) {
    return false;
  }
  if (
    !Array.isArray(plan.groups) ||
    !plan.groups.every(
      (group) =>
        isRecord(group) &&
        typeof group.category === 'string' &&
        typeof group.color === 'string' &&
        TAB_GROUP_COLOR_SET.has(group.color) &&
        Array.isArray(group.tabIds) &&
        group.tabIds.every((id) => typeof id === 'number') &&
        Array.isArray(group.tabs) &&
        group.tabs.every(isTabClassificationTab),
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(plan.unclassified) ||
    !plan.unclassified.every(
      (item) => isTabClassificationTab(item) && item.reason === 'low-confidence',
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(plan.failed) ||
    !plan.failed.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === 'number' &&
        (item.title === undefined || typeof item.title === 'string') &&
        (item.hostname === undefined || typeof item.hostname === 'string') &&
        isTabClassificationFailureReason(item.reason),
    )
  ) {
    return false;
  }
  if (!isRecord(plan.skipped)) return false;
  const skipped = plan.skipped;
  return (
    typeof skipped.pinned === 'number' &&
    typeof skipped.grouped === 'number' &&
    (skipped.missing === undefined || typeof skipped.missing === 'number') &&
    Array.isArray(plan.sentFields) &&
    plan.sentFields.length === 2 &&
    plan.sentFields[0] === 'hostname' &&
    plan.sentFields[1] === 'title'
  );
}

/** 从成功工具结果中提取分类方案；其他工具/失败结果返回 undefined。 */
export function extractTabClassificationPlan(
  result: { success: boolean; data?: unknown } | undefined,
): TabClassificationPlan | undefined {
  if (!result?.success) return undefined;
  const data = result.data as { plan?: unknown } | undefined;
  return isTabClassificationPlan(data) ? data : undefined;
}

/**
 * 由工具调用 ID 派生稳定的预览/消息 ID：引擎实时消息与落库行用同一 ID，
 * 宿主更新预览状态时可按同一 ID 定位消息。
 */
export function tabClassificationPreviewId(toolCallId?: string): string {
  return toolCallId ? `tab-classify:${toolCallId}` : crypto.randomUUID();
}

export function createTabClassificationPreview(
  plan: TabClassificationPlan,
  toolCallId?: string,
  now: number = Date.now(),
): TabClassificationPreview {
  return {
    id: tabClassificationPreviewId(toolCallId),
    plan,
    status: 'proposed',
    createdAt: now,
    updatedAt: now,
  };
}

/** 从工具结果中提取分类方案并生成预览；失败/非法结果返回 undefined。 */
export function extractTabClassificationPreview(
  result: { success: boolean; data?: unknown } | undefined,
  toolCallId?: string,
): TabClassificationPreview | undefined {
  const plan = extractTabClassificationPlan(result);
  return plan ? createTabClassificationPreview(plan, toolCallId) : undefined;
}

import type { TabGroupColor } from './browser';

export type TabClassificationFailureReason =
  'configuration' | 'timeout' | 'cancelled' | 'http' | 'network' | 'invalid_response';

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
  appliedGroupCount: number;
  skippedGroupCount: number;
  failedGroupCount: number;
}

/** 随工具消息持久化的整理预览：分类方案 + 卡片状态 + 应用结果明细。 */
export interface TabClassificationPreview {
  id: string;
  plan: TabClassificationPlan;
  status: TabClassificationPreviewStatus;
  /** 应用结果明细；仅 applied / partially-applied 时存在 */
  result?: TabClassificationApplyResult;
  /** 应用被拒绝或失败时的原因（如只读模式禁止变更） */
  reason?: string;
  createdAt?: number;
  updatedAt?: number;
}

/** 运行宿主对整理预览命令（应用/取消）的结构化响应。 */
export interface TabClassificationCommandResult {
  applied: boolean;
  dismissed?: boolean;
  reason?: 'read-only' | 'not-found' | 'already-settled' | 'no-rpc' | 'failed';
  preview?: TabClassificationPreview;
}

/** 判定工具结果中的 data 是否为合法分类方案（用于生成预览卡片）。 */
export function isTabClassificationPlan(value: unknown): value is TabClassificationPlan {
  if (!value || typeof value !== 'object') return false;
  const plan = value as Partial<TabClassificationPlan>;
  return (
    typeof plan.windowId === 'number' &&
    Array.isArray(plan.categories) &&
    Array.isArray(plan.groups) &&
    Array.isArray(plan.unclassified) &&
    Array.isArray(plan.failed) &&
    !!plan.skipped &&
    typeof plan.skipped === 'object'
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

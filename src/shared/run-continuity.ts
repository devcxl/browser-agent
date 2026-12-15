/**
 * 跨站安全续跑与页面任务暂停的纯策略层（#449）。
 *
 * 这里只做判定，不执行任何浏览器动作，也不持有授权：
 * - 只有在任务身份、唯一执行者、原标签、预期导航、已完成进度与当前权限都能核实，
 *   且下一项尚未执行的步骤是只读（sideEffect=none）时，才允许自动续跑；
 * - 改道、异常重定向、受限页、目标/进度不明、权限变化或结果未知时一律暂停，
 *   返回可解释的暂停原因与最后已知进度；
 * - 续跑必须重新获取页面状态，旧快照及其 ref 永不视为可复用。
 */

import type { SitePolicy } from './types/site-policy';
import type { ToolSideEffect } from './types/tool';

/**
 * 运行起点/目标标签的身份（不包含标题、页面正文或凭据）。
 * 只保存脱敏的 origin+path，用于展示与身份核对。
 */
export interface RunTabIdentity {
  tabId: number;
  windowId: number;
  displayUrl: string;
}

/**
 * 由任务自身发起、带明确目标地址的预期导航。
 * 不保存原始 URL/query：完整归一化地址只保存不可逆摘要用于精确匹配，
 * 展示只保留脱敏的 origin+path。
 */
export interface ExpectedNavigation {
  tabId: number;
  windowId: number;
  /** 发起导航前的脱敏地址；可能为空（例如新建标签） */
  fromDisplayUrl: string;
  /** 期望到达地址的不可逆摘要（基于归一化 URL，含 query 但不可回推） */
  toDigest: string;
  /** 期望到达地址的脱敏展示（仅 origin+path） */
  toDisplayUrl: string;
  toolName: string;
  requestedAt: number;
}

/** 由任务发起导航时的运行时入参（可含原始 URL，仅用于生成摘要/脱敏展示）。 */
export interface ExpectedNavigationInput {
  tabId: number;
  windowId: number;
  fromUrl?: string;
  toUrl: string;
  toolName: string;
  requestedAt: number;
}

/** 最近完成的一步工具调用（仅低敏工具名与副作用分级）。 */
export interface RunProgressStep {
  toolName: string;
  sideEffect: ToolSideEffect;
}

/** 可持久化的运行续跑检查点；所有字段都是低敏标识/分级，不含参数、正文或凭据。 */
export interface RunContinuityCheckpoint {
  /** 已完整结束的工具调用数 */
  completedToolCalls: number;
  /** 最近完成的一步；缺失表示进度无法核实 */
  lastCompletedTool?: RunProgressStep;
  /** 任务自身发起的预期导航；缺失表示无法核实"预期跳转" */
  expectedNavigation?: ExpectedNavigation;
  /** 运行起点绑定的原标签 */
  originTab?: RunTabIdentity;
  /** 运行当时的权限指纹，用于续跑前核对权限是否被修改 */
  permissionFingerprint?: string;
  /** 恢复只读续跑所需的低敏 Provider 标识（凭据不持久化） */
  providerId?: string;
  model?: string;
  reasoningEffort?: string;
}

/** 页面任务暂停原因。UI 按原因映射双语文案。 */
export type PageTaskPauseReason =
  | 'task-mismatch'
  | 'executor-conflict'
  | 'handover-pending'
  | 'result-unknown'
  | 'target-missing'
  | 'target-moved'
  | 'restricted-page'
  | 'target-unverified'
  | 'unexpected-navigation'
  | 'progress-unknown'
  | 'side-effect-not-readonly'
  | 'stale-snapshot-ref'
  | 'permission-changed'
  | 'permission-required'
  | 'provider-unavailable';

export interface PageTaskLastProgress {
  completedToolCalls: number;
  lastTool?: RunProgressStep;
  expectedUrl?: string;
  tabId?: number;
  windowId?: number;
}

/** 暂停页面任务时展示给用户的最小信息：原因 + 最后已知进度。 */
export interface PageTaskPauseInfo {
  reason: PageTaskPauseReason;
  lastProgress: PageTaskLastProgress;
  /** 是否允许用户手动点「继续」重新核验（不表示已经授权） */
  canResume: boolean;
  pausedAt: number;
}

/** 下一项尚未执行的步骤摘要。 */
export interface ContinuationNextStep {
  index: number;
  toolName: string;
  sideEffect: ToolSideEffect;
  /** 是否依赖旧快照 ref（依赖旧 ref 的步骤不得自动复用） */
  usesSnapshotRef?: boolean;
}

/** 待核验的运行记录摘要。 */
export interface ContinuationRecordView {
  conversationId: string;
  runId: string;
  status:
    | 'idle'
    | 'running'
    | 'waitingConfirmation'
    | 'waitingHandover'
    | 'planReview'
    | 'aborted'
    | 'interrupted'
    | 'resultUnknown';
  continuity?: RunContinuityCheckpoint;
}

/** 当前活动执行者摘要；用于确认没有第二个执行者。 */
export interface ContinuationActiveExecutor {
  conversationId: string;
  runId: string;
}

/** 实时核验后的原标签状态。 */
export interface ContinuationLiveTab {
  exists: boolean;
  tabId: number;
  windowId?: number;
  url?: string;
  title?: string;
  status: 'valid' | 'missing' | 'moved' | 'restricted' | 'untrustedWindow' | 'navigated';
}

export interface ContinuationVerificationInput {
  /** 要续跑的任务身份（会话 + 原运行）。 */
  task: { conversationId: string; runId: string };
  /** 待核验的持久化运行记录。 */
  record: ContinuationRecordView;
  /** 当前是否还有活动执行者；有任意其他执行者都不能再启动第二份。 */
  activeExecutor: ContinuationActiveExecutor | null;
  /** 原标签的实时核验结果（每次都重新获取，不复用旧快照）。 */
  liveTab: ContinuationLiveTab;
  /** 下一项尚未执行的步骤；缺失表示进度不明（除非明确采用模型驱动只读约束）。 */
  nextStep: ContinuationNextStep | null;
  /**
   * 模型驱动循环没有预先确定的真实下一步：恢复运行将只暴露只读工具并由
   * Guardrail `runReadOnly` 硬拒绝所有非 none 工具。只有为 true 时才允许
   * 在 nextStep 缺失的情况下继续，且不得伪造具体工具名。
   */
  modelDrivenReadOnlyPolicy?: boolean;
  /** 已经执行过的步骤下标（用于防止重放）。 */
  executedStepIndexes?: readonly number[];
  /** 当前只读模式与站点策略判定（针对新目标站点 / read 轴）。 */
  readOnlyMode: boolean;
  sitePolicyDecision: 'allow' | 'ask' | 'block' | 'unknown';
  /** 当前权限指纹；缺失或变化时自动续跑暂停。 */
  permissionFingerprintNow: string | null;
  /** 是否存在待处理接管（登录/验证码等）；登录返回不等于接管完成。 */
  handoverPending?: boolean;
}

/** 续跑目标（运行时临时对象；完整 url/title 不写入持久化检查点）。 */
export interface ContinuationResumeTarget extends RunTabIdentity {
  url?: string;
  title?: string;
}

export type ContinuationDecision =
  | {
      action: 'resume';
      target: ContinuationResumeTarget;
      /** 已核实的下一步；模型驱动续跑为 null，由只读工具集 + Guardrail 约束 */
      nextStep: ContinuationNextStep | null;
      /** 续跑前必须重新拉取页面状态，禁止复用旧快照/ref */
      requireFreshPageState: true;
      /** 恢复后剩余步骤只允许只读工具（ToolSelector 过滤 + Guardrail 硬拒绝） */
      readOnlyOnly: true;
    }
  | {
      action: 'pause';
      pause: PageTaskPauseInfo;
    };

export interface PermissionFingerprintInput {
  readOnlyMode?: boolean;
  yoloMode?: boolean;
  sitePolicy?: SitePolicy;
  expertModeEnabled?: boolean;
  expertSwitches?: Record<string, boolean>;
  providerId?: string;
  providerIsLocal?: boolean;
  /** 实际 Provider endpoint（内部脱敏后参与摘要，去除凭据/query/hash） */
  providerEndpoint?: string;
  /** 当前模型是否仍存在于 Provider 的有效模型列表中 */
  modelAvailable?: boolean;
  /** 实际已授予的浏览器权限列表 */
  grantedPermissions?: readonly string[];
  model?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * 归一化导航地址用于比对：只保留 http(s) 的 origin + path + 稳定排序后的 query，
 * 忽略 hash、凭据与末尾斜杠，避免把路由/查询参数差异误判为同一目标。
 */
export function normalizeNavigationUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    url.username = '';
    url.password = '';
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const path = pathname === '/' ? '' : pathname;
    const params = [...url.searchParams.entries()].sort(([ka, va], [kb, vb]) =>
      ka === kb ? va.localeCompare(vb) : ka.localeCompare(kb),
    );
    const search =
      params.length > 0
        ? `?${params
            .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
            .join('&')}`
        : '';
    return `${url.origin}${path}${search}`;
  } catch {
    return null;
  }
}

/**
 * 脱敏展示地址：仅保留 origin + path，去掉凭据、query、hash 与末尾斜杠。
 * 用于检查点持久化与暂停 UI 展示，避免把 token/查询参数落盘。
 */
export function sanitizeDisplayUrl(raw: unknown): string | null {
  const normalized = normalizeNavigationUrl(raw);
  if (!normalized) return null;
  // normalizeNavigationUrl 已保证是合法 http(s) URL，这里不再需要会永不触发的异常分支。
  const url = new URL(normalized);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const path = pathname === '/' ? '' : pathname;
  return `${url.origin}${path}`;
}

function hashString(payload: string): string {
  let h1 = 2166136261;
  let h2 = 33554467;
  for (let index = 0; index < payload.length; index += 1) {
    const code = payload.charCodeAt(index);
    h1 ^= code;
    h1 = Math.imul(h1, 16777619);
    h2 ^= code + index;
    h2 = Math.imul(h2, 2246822519);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * 对完整归一化 URL 计算不可逆摘要，用于精确比对预期导航目标；
 * 摘要不可回推原始 query/token。
 */
export function hashNavigationUrl(raw: unknown): string | null {
  const normalized = normalizeNavigationUrl(raw);
  if (!normalized) return null;
  return hashString(`nav:${normalized}`);
}

/** 由运行时原始地址构造低敏预期导航记录（不保留原始 query/token）。 */
export function createExpectedNavigation(
  input: ExpectedNavigationInput,
): ExpectedNavigation | undefined {
  const toDigest = hashNavigationUrl(input.toUrl);
  const toDisplayUrl = sanitizeDisplayUrl(input.toUrl);
  if (!toDigest || !toDisplayUrl) return undefined;
  return {
    tabId: input.tabId,
    windowId: input.windowId,
    fromDisplayUrl: sanitizeDisplayUrl(input.fromUrl) ?? '',
    toDigest,
    toDisplayUrl,
    toolName: input.toolName,
    requestedAt: input.requestedAt,
  };
}

/** 实际页面地址是否仍等于预期导航目标；任一无法解析都按不匹配处理。 */
export function matchesExpectedNavigation(
  expected: Pick<ExpectedNavigation, 'toDigest'>,
  liveUrl: unknown,
): boolean {
  const actualDigest = hashNavigationUrl(liveUrl);
  return (
    typeof expected.toDigest === 'string' &&
    expected.toDigest.length > 0 &&
    actualDigest !== null &&
    actualDigest === expected.toDigest
  );
}

/** 脱敏 Provider endpoint：去除凭据、query、hash，仅保留协议/主机/端口/路径。 */
export function sanitizeProviderEndpoint(endpoint: unknown): string {
  if (typeof endpoint !== 'string') return '';
  const trimmed = endpoint.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${pathname}`.toLowerCase();
  } catch {
    // 非 URL 形式时只保留非凭据的稳定摘要，避免把原始字符串（可能含密钥）写入指纹输入。
    return hashString(`endpoint:${trimmed}`);
  }
}

/** Provider 中是否存在可用的指定模型；缺失/列表为空/模型被删除时视为无效。 */
export function isProviderModelValid(
  provider: { models?: Record<string, unknown> } | null | undefined,
  model: string | undefined,
): boolean {
  if (!provider || typeof model !== 'string' || !model) return false;
  const models = provider.models;
  if (!models || typeof models !== 'object') return false;
  if (!Object.prototype.hasOwnProperty.call(models, model)) return false;
  const entry = models[model];
  return typeof entry === 'object' && entry !== null;
}

/**
 * 计算权限指纹（FNV-1a 十六进制）。只覆盖决定工具边界的低敏配置，
 * 不包含任何密钥、消息正文或页面内容；包含脱敏 endpoint、模型有效性
 * 与实际已授予的浏览器权限。
 */
export function buildPermissionFingerprint(input: PermissionFingerprintInput): string {
  const sites = Object.entries(input.sitePolicy?.sites ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => [key, entry.read, entry.act]);
  const switches = Object.entries(input.expertSwitches ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const grantedPermissions = [...new Set(input.grantedPermissions ?? [])].sort();
  const payload = JSON.stringify({
    readOnlyMode: input.readOnlyMode === true,
    yoloMode: input.yoloMode === true,
    sitePolicy: sites,
    expertModeEnabled: input.expertModeEnabled === true,
    expertSwitches: switches,
    providerId: input.providerId ?? '',
    providerIsLocal: input.providerIsLocal === true,
    providerEndpoint: sanitizeProviderEndpoint(input.providerEndpoint),
    modelAvailable: input.modelAvailable === true,
    grantedPermissions,
    model: input.model ?? '',
  });
  return hashString(payload);
}

/** 从检查点生成「最后已知进度」展示摘要。 */
export function buildLastProgress(
  checkpoint:
    | Pick<
        RunContinuityCheckpoint,
        'completedToolCalls' | 'lastCompletedTool' | 'expectedNavigation' | 'originTab'
      >
    | null
    | undefined,
): PageTaskLastProgress {
  const progress: PageTaskLastProgress = {
    completedToolCalls: Math.max(0, checkpoint?.completedToolCalls ?? 0),
  };
  if (checkpoint?.lastCompletedTool) progress.lastTool = { ...checkpoint.lastCompletedTool };
  if (checkpoint?.expectedNavigation?.toDisplayUrl) {
    progress.expectedUrl = checkpoint.expectedNavigation.toDisplayUrl;
  }
  if (checkpoint?.originTab) {
    progress.tabId = checkpoint.originTab.tabId;
    progress.windowId = checkpoint.originTab.windowId;
  }
  return progress;
}

export function createPageTaskPauseInfo(
  reason: PageTaskPauseReason,
  checkpoint: RunContinuityCheckpoint | null | undefined,
  canResume: boolean,
  now: number = Date.now(),
): PageTaskPauseInfo {
  return {
    reason,
    lastProgress: buildLastProgress(checkpoint),
    canResume,
    pausedAt: now,
  };
}

function isTabIdentityMatch(origin: RunTabIdentity, live: ContinuationLiveTab): boolean {
  return (
    live.tabId === origin.tabId && live.windowId !== undefined && live.windowId === origin.windowId
  );
}

/**
 * 核对并决定能否继续页面任务。
 *
 * - auto：只有全部条件核实且下一步是 sideEffect=none、不依赖旧 ref 时自动继续；
 * - manual：用户点「继续」后同样重新核验当前页面与权限，但允许站点策略为 ask
 *   交由正常审批流程处理；非只读下一步与结果未知仍不会盲目重放。
 */
export function evaluateRunContinuation(
  input: ContinuationVerificationInput,
  options: { mode?: 'auto' | 'manual'; now?: number } = {},
): ContinuationDecision {
  const mode = options.mode ?? 'auto';
  const now = options.now ?? Date.now();
  const checkpoint = input.record.continuity;
  const pause = (reason: PageTaskPauseReason, canResume: boolean): ContinuationDecision => ({
    action: 'pause',
    pause: createPageTaskPauseInfo(reason, checkpoint, canResume, now),
  });

  if (input.handoverPending === true) return pause('handover-pending', false);
  if (
    input.record.conversationId !== input.task.conversationId ||
    input.record.runId !== input.task.runId
  ) {
    return pause('task-mismatch', false);
  }
  if (input.record.status === 'resultUnknown') return pause('result-unknown', false);
  if (input.activeExecutor) return pause('executor-conflict', false);
  if (input.record.status !== 'interrupted') return pause('progress-unknown', false);
  if (!checkpoint?.originTab) return pause('progress-unknown', false);
  if (!checkpoint.expectedNavigation) return pause('progress-unknown', false);
  if (!checkpoint.lastCompletedTool) return pause('progress-unknown', false);
  if (
    checkpoint.lastCompletedTool.sideEffect === 'write' ||
    checkpoint.lastCompletedTool.sideEffect === 'destructive'
  ) {
    return pause('result-unknown', false);
  }

  const origin = checkpoint.originTab;
  const expected = checkpoint.expectedNavigation;
  if (expected.tabId !== origin.tabId || expected.windowId !== origin.windowId) {
    return pause('target-unverified', false);
  }

  const live = input.liveTab;
  if (!live.exists || live.status === 'missing') return pause('target-missing', false);
  if (live.status === 'moved') return pause('target-moved', false);
  if (live.status === 'restricted') return pause('restricted-page', false);
  if (live.status === 'untrustedWindow') return pause('target-unverified', false);
  if (!isTabIdentityMatch(origin, live)) return pause('task-mismatch', false);
  if (live.status !== 'valid' || !live.url) return pause('target-unverified', false);
  if (!matchesExpectedNavigation(expected, live.url)) {
    // 改道/异常重定向/历史前进后退导致目标不明：保留会话，暂停并允许重新核验。
    return pause('unexpected-navigation', true);
  }

  const nextStep = input.nextStep;
  if (!nextStep) {
    // 模型驱动循环没有预先生成的下一步：只有在明确承诺恢复后只读工具集 +
    // Guardrail runReadOnly 硬拒绝所有非 none 工具时才允许继续。
    if (input.modelDrivenReadOnlyPolicy !== true) {
      return pause('progress-unknown', false);
    }
  } else {
    if (input.executedStepIndexes?.includes(nextStep.index)) {
      return pause('progress-unknown', false);
    }
    if (nextStep.index <= checkpoint.completedToolCalls) {
      return pause('progress-unknown', false);
    }
    if (nextStep.sideEffect !== 'none') return pause('side-effect-not-readonly', false);
    if (nextStep.usesSnapshotRef) return pause('stale-snapshot-ref', true);
  }

  if (input.sitePolicyDecision === 'block' || input.sitePolicyDecision === 'unknown') {
    return pause('permission-required', false);
  }
  if (input.sitePolicyDecision === 'ask' && mode === 'auto') {
    return pause('permission-required', true);
  }
  if (input.permissionFingerprintNow === null) {
    return pause('permission-changed', false);
  }
  if (
    mode === 'auto' &&
    (!checkpoint.permissionFingerprint ||
      input.permissionFingerprintNow !== checkpoint.permissionFingerprint)
  ) {
    return pause('permission-changed', true);
  }

  return {
    action: 'resume',
    target: {
      tabId: origin.tabId,
      windowId: origin.windowId,
      // matchesExpectedNavigation 已确认 live.url 可归一化为 http(s)，必有脱敏展示。
      displayUrl: sanitizeDisplayUrl(live.url)!,
      url: live.url,
      ...(live.title ? { title: live.title } : {}),
    },
    nextStep: nextStep ? { ...nextStep } : null,
    requireFreshPageState: true,
    readOnlyOnly: true,
  };
}

/** 校验并归一化持久化检查点；损坏字段按缺失处理，宁可不续跑。 */
export function normalizeRunContinuityCheckpoint(
  value: unknown,
): RunContinuityCheckpoint | undefined {
  if (!isRecord(value)) return undefined;
  const completed = value.completedToolCalls;
  if (typeof completed !== 'number' || !Number.isInteger(completed) || completed < 0) {
    return undefined;
  }
  const result: RunContinuityCheckpoint = { completedToolCalls: completed };
  if (isRecord(value.lastCompletedTool)) {
    const toolName = value.lastCompletedTool.toolName;
    const sideEffect = value.lastCompletedTool.sideEffect;
    if (
      typeof toolName === 'string' &&
      toolName.length > 0 &&
      typeof sideEffect === 'string' &&
      (sideEffect === 'none' ||
        sideEffect === 'navigation' ||
        sideEffect === 'write' ||
        sideEffect === 'destructive')
    ) {
      result.lastCompletedTool = { toolName, sideEffect };
    }
  }
  if (isRecord(value.expectedNavigation)) {
    const nav = normalizeExpectedNavigation(value.expectedNavigation);
    if (nav) result.expectedNavigation = nav;
  }
  if (isRecord(value.originTab)) {
    const tab = normalizeRunTabIdentity(value.originTab);
    if (tab) result.originTab = tab;
  }
  if (typeof value.permissionFingerprint === 'string' && value.permissionFingerprint.length <= 64) {
    result.permissionFingerprint = value.permissionFingerprint;
  }
  if (
    typeof value.providerId === 'string' &&
    value.providerId.length > 0 &&
    value.providerId.length <= 128
  ) {
    result.providerId = value.providerId;
  }
  if (typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 256) {
    result.model = value.model;
  }
  if (typeof value.reasoningEffort === 'string' && value.reasoningEffort.length <= 64) {
    result.reasoningEffort = value.reasoningEffort;
  }
  return result;
}

function normalizeRunTabIdentity(value: Record<string, unknown>): RunTabIdentity | undefined {
  if (
    typeof value.tabId !== 'number' ||
    !Number.isFinite(value.tabId) ||
    typeof value.windowId !== 'number' ||
    !Number.isFinite(value.windowId)
  ) {
    return undefined;
  }
  // 新记录只有脱敏 displayUrl；旧记录可能带 url/title：只取脱敏 origin+path，丢弃 title/query。
  const rawUrl =
    typeof value.displayUrl === 'string'
      ? value.displayUrl
      : typeof value.url === 'string'
        ? value.url
        : undefined;
  if (rawUrl === undefined) return undefined;
  return {
    tabId: value.tabId,
    windowId: value.windowId,
    displayUrl: sanitizeDisplayUrl(rawUrl) ?? '',
  };
}

function normalizeExpectedNavigation(
  value: Record<string, unknown>,
): ExpectedNavigation | undefined {
  if (
    typeof value.tabId !== 'number' ||
    !Number.isFinite(value.tabId) ||
    typeof value.windowId !== 'number' ||
    !Number.isFinite(value.windowId) ||
    typeof value.toolName !== 'string' ||
    value.toolName.length === 0
  ) {
    return undefined;
  }
  const requestedAt =
    typeof value.requestedAt === 'number' && Number.isFinite(value.requestedAt)
      ? value.requestedAt
      : 0;
  // 旧记录：从原始 toUrl 归一化后立即转成摘要 + 脱敏展示，不再保留原始 URL。
  if (typeof value.toUrl === 'string') {
    return createExpectedNavigation({
      tabId: value.tabId,
      windowId: value.windowId,
      ...(typeof value.fromUrl === 'string' ? { fromUrl: value.fromUrl } : {}),
      toUrl: value.toUrl,
      toolName: value.toolName,
      requestedAt,
    });
  }
  if (
    typeof value.toDigest !== 'string' ||
    value.toDigest.length === 0 ||
    value.toDigest.length > 64 ||
    typeof value.toDisplayUrl !== 'string'
  ) {
    return undefined;
  }
  const toDisplayUrl = sanitizeDisplayUrl(value.toDisplayUrl);
  if (!toDisplayUrl) return undefined;
  const fromDisplayUrl =
    typeof value.fromDisplayUrl === 'string'
      ? (sanitizeDisplayUrl(value.fromDisplayUrl) ?? '')
      : '';
  return {
    tabId: value.tabId,
    windowId: value.windowId,
    fromDisplayUrl,
    toDigest: value.toDigest,
    toDisplayUrl,
    toolName: value.toolName,
    requestedAt,
  };
}

const PAUSE_REASONS: readonly PageTaskPauseReason[] = [
  'task-mismatch',
  'executor-conflict',
  'handover-pending',
  'result-unknown',
  'target-missing',
  'target-moved',
  'restricted-page',
  'target-unverified',
  'unexpected-navigation',
  'progress-unknown',
  'side-effect-not-readonly',
  'stale-snapshot-ref',
  'permission-changed',
  'permission-required',
  'provider-unavailable',
];

export function normalizePageTaskPauseInfo(value: unknown): PageTaskPauseInfo | undefined {
  if (!isRecord(value)) return undefined;
  if (!PAUSE_REASONS.includes(value.reason as PageTaskPauseReason)) return undefined;
  if (typeof value.canResume !== 'boolean') return undefined;
  const pausedAt =
    typeof value.pausedAt === 'number' && Number.isFinite(value.pausedAt)
      ? value.pausedAt
      : Date.now();
  const rawProgress = isRecord(value.lastProgress) ? value.lastProgress : {};
  const completed = rawProgress.completedToolCalls;
  const progress: PageTaskLastProgress = {
    completedToolCalls:
      typeof completed === 'number' && Number.isFinite(completed) && completed >= 0
        ? Math.floor(completed)
        : 0,
  };
  if (isRecord(rawProgress.lastTool)) {
    const toolName = rawProgress.lastTool.toolName;
    const sideEffect = rawProgress.lastTool.sideEffect;
    if (
      typeof toolName === 'string' &&
      toolName.length > 0 &&
      typeof sideEffect === 'string' &&
      ['none', 'navigation', 'write', 'destructive'].includes(sideEffect)
    ) {
      progress.lastTool = { toolName, sideEffect: sideEffect as ToolSideEffect };
    }
  }
  if (typeof rawProgress.expectedUrl === 'string' && rawProgress.expectedUrl.length <= 2048) {
    // 展示地址再次脱敏：旧记录即使带 query/token 也不会进入暂停 UI/新记录。
    const display = sanitizeDisplayUrl(rawProgress.expectedUrl);
    if (display) progress.expectedUrl = display;
  }
  if (typeof rawProgress.tabId === 'number' && Number.isFinite(rawProgress.tabId)) {
    progress.tabId = rawProgress.tabId;
  }
  if (typeof rawProgress.windowId === 'number' && Number.isFinite(rawProgress.windowId)) {
    progress.windowId = rawProgress.windowId;
  }
  return {
    reason: value.reason as PageTaskPauseReason,
    lastProgress: progress,
    canResume: value.canResume,
    pausedAt,
  };
}

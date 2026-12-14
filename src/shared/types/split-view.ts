import type { PageTargetBinding } from './page-target';

/**
 * 浏览器原生分屏（Chrome `tabs.createSplit` / `tabs.unsplit` / `tabs.create`
 * 的 `splitWithTabId`）的能力与结果类型。
 *
 * 能力只代表运行时方法存在，不代表一定能在当前窗口成功创建；后台仍会在创建后
 * 核验同窗口、配对身份与两侧标签，再交给界面。
 */

/** 运行时能力探测结果；`supported` 为 false 时界面只能说明不可用，不能尝试。 */
export interface SplitViewCapability {
  supported: boolean;
  /** 不支持时的稳定原因码，界面据此给出不可用说明。 */
  reason?: 'unsupported';
}

/** 已创建或已核验的同窗口原生配对。 */
export interface SplitViewPair {
  splitViewId: number;
  windowId: number;
  /** 用户原网页标签，退出时绝不关闭。 */
  pageTabId: number;
  /** 本次扩展界面标签（已存在的工具栏标签或新建的分屏标签）。 */
  chatTabId: number;
}

/**
 * 打开结果：
 * - created：本次创建并核验通过；
 * - paired：复用/确认已有正确配对（只有本次扩展记录匹配时才允许退出）；
 * - occupied：原网页已与其他标签并排，保持用户布局；
 * - unsupported：当前浏览器没有可用的原生分屏运行时；
 * - 其余状态沿用网页目标核验结果，说明目标失效原因。
 */
export type SplitViewOpenStatus =
  | 'created'
  | 'paired'
  | 'occupied'
  | 'unsupported'
  | 'missing'
  | 'moved'
  | 'navigated'
  | 'restricted'
  | 'untrustedWindow'
  | 'failed';

export interface SplitViewOpenResult {
  status: SplitViewOpenStatus;
  capability: SplitViewCapability;
  pair?: SplitViewPair;
  /**
   * 只有可证明由本次扩展创建、且核验后仍匹配的配对才为 true。
   * 复用用户已有分屏或后台记录丢失时为 false，界面不提供自动退出。
   */
  canExit?: boolean;
  /** 低敏失败细节（不含页面 URL/内容），用于诊断与界面补充。 */
  detail?: string;
}

/**
 * 退出结果：
 * - released：已解除本次创建且仍匹配的配对；
 * - unproven：无法证明该配对由本次创建或已不匹配，未执行解除；
 * - unsupported：当前浏览器没有解除能力；
 * - failed：解除调用失败，配对记录保留以便重试。
 */
export type SplitViewExitStatus = 'released' | 'unproven' | 'unsupported' | 'failed';

export interface SplitViewExitResult {
  status: SplitViewExitStatus;
  capability: SplitViewCapability;
  detail?: string;
}

/** 浮窗主动展开到分屏主界面的结果：成功后原浮窗收起，主界面接续同一会话。 */
export type SplitWidgetExpandStatus =
  | 'handedOff'
  | 'occupied'
  | 'unsupported'
  | 'missing'
  | 'moved'
  | 'navigated'
  | 'restricted'
  | 'untrustedWindow'
  | 'failed';

export interface SplitWidgetExpandResult {
  status: SplitWidgetExpandStatus;
  capability: SplitViewCapability;
  pair?: SplitViewPair;
  canExit?: boolean;
  detail?: string;
}

/** 未创建会话时留在首页/浮窗里的草稿与排队消息，随交接一次性转移。 */
export interface SplitPendingQueueItem {
  id: string;
  conversationId: string;
  text: string;
  tabs?: Array<{ id: number; windowId?: number; title?: string; url?: string }>;
}

export interface SplitPendingInput {
  homeDraft?: { conversationId: string | null; text: string };
  queue?: SplitPendingQueueItem[];
}

/** 主界面认领分屏交接时获得的信息：会话、原网页目标与可证明的配对。 */
export interface SplitHandoffInfo {
  handoffId: string;
  /** 不可变的原交接会话：页面目标只属于它，展示会话切换不改写这里 */
  conversationId: string | null;
  /** 主界面当前选中的展示会话（syncSelection 仅更新此字段） */
  currentConversationId: string | null;
  pageTarget: PageTargetBinding;
  pair: SplitViewPair;
  canExit: boolean;
}

export type SplitHandoffClaimResult =
  | { status: 'ok'; handoff: SplitHandoffInfo }
  /** 交接已消费后的刷新恢复：只恢复展示/配对/返回能力，不重放目标采用或接管 */
  | { status: 'restored'; handoff: SplitHandoffInfo }
  | { status: 'untrusted' | 'missing' | 'expired' | 'mismatch'; detail?: string };

/** 主动返回悬浮聊天：只解除本次创建且仍匹配的配对，再在原网页打开浮窗。 */
export type SplitReturnStatus = 'returned' | 'unproven' | 'unsupported' | 'failed';

export interface SplitReturnResult {
  status: SplitReturnStatus;
  capability: SplitViewCapability;
  detail?: string;
}

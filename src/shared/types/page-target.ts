/**
 * 网页操作目标：用户固定的标签页，或运行起点跟随的当前页快照。
 *
 * 目标只描述「操作发到哪里」，不携带站点策略、审批或数据外发授权；
 * 选择/定位目标不会放宽任何权限。
 */
export interface PageTargetBinding {
  windowId: number;
  tabId: number;
  url: string;
  title?: string;
  boundAt: number;
}

/** 目标核验结果；失效时由 UI 暂停页面操作并允许重新选页。 */
export type PageTargetStatus =
  | 'valid'
  | 'missing'
  | 'moved'
  | 'restricted'
  /** 同一标签页已导航到另一个站点：旧审批/站点策略不得继续沿用。 */
  | 'navigated'
  /** 目标窗口未经后台核实的当前窗口上下文，拒绝跨窗口伪造。 */
  | 'untrustedWindow';

/** 当前窗口里的一个网页标签（扩展页/浏览器页也可能作为“当前展示页”出现）。 */
export interface PageTargetPageInfo {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  active: boolean;
  /** 是否可作为页面操作目标（当前仅 http/https）。 */
  operable: boolean;
}

export interface PageTargetVerification {
  status: PageTargetStatus;
  /** 核验后的绑定；valid 时可能更新为标签当前 URL/标题。 */
  binding: PageTargetBinding;
  tab?: PageTargetPageInfo;
}

export interface PageTargetCandidatesResult {
  /** 选页窗口；无法确定时为 null。 */
  windowId: number | null;
  /** 当前展示页（即使不可操作也返回，供跟随当前页与不可操作提示使用）。 */
  activePage: PageTargetPageInfo | null;
  /** 只包含当前窗口可操作的网页，排除扩展自身与受限页面。 */
  candidates: PageTargetPageInfo[];
}

export interface PageTargetFocusResult {
  success: boolean;
  status: PageTargetStatus;
}

/** 多个页面标签的实时核验（用于 page_read_many 的 tabIds 与显式 tabId）。 */
export interface PageTargetTabCheck {
  tabId: number;
  status: 'valid' | 'missing' | 'restricted' | 'untrustedWindow';
  page?: PageTargetPageInfo;
}

export interface PageTargetTabsResult {
  tabs: PageTargetTabCheck[];
}

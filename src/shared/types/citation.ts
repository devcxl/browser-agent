/** 运行内来源编号：`[n]` 只在一次运行内有效，不跨轮复用。 */
export interface CitationSource {
  /** 本次运行内的引用编号，从 1 开始 */
  ref: number;
  url: string;
  title?: string;
  /** 来源标签页；用户点击时优先切换该标签页 */
  tabId?: number;
}

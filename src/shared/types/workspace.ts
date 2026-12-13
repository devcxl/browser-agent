/**
 * Agent 工作区：一次运行内由 Agent 新建的标签页及其分组。
 *
 * 只记录 agent 自己打开的标签，绝不包含用户已有标签；记录按会话持久化，
 * 刷新后仍可按分组标题识别，并用于「关闭 agent 标签」「收起分组」。
 */
export interface AgentWorkspaceRecord {
  /** 分组标题，形如 `Agent · <会话标题> · #<conversation hash>`；重载后按标题识别分组 */
  groupTitle: string;
  /** 本次运行由 Agent 新建的标签页 ID；关闭操作只作用于这些 ID */
  tabIds: number[];
  /** 最近已知的分组 ID；浏览器会话内有效，失效时按标题重新解析 */
  groupId?: number;
  /** 最近已知的分组所在窗口；识别/收起分组时用于避免跨窗口同名命中 */
  windowId?: number;
  /** 首次记录时间（epoch ms） */
  createdAt: number;
}
